import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { currentSessionVersion } from "../middleware/auth";
import { resetRateLimitsForTesting } from "../middleware/rate-limiter";
import { runPluginMigrations } from "../plugins/runner";
import { createToken } from "../services/api-token.service";
import { createDeviceSession } from "../services/device-session.service";
import {
  disableTwoFactor,
  enableTwoFactor,
  startTwoFactorSetup,
  twoFactorStatus,
} from "../services/two-factor.service";
import { createUser } from "../services/user.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";
import { appCode } from "./fixtures/authenticator";

const TEST_DB = "./data/test-two-factor-routes.db";
const PASSWORD = "two-factor-routes-pass";
const BASE = "/api/v1/auth/two-factor";
let app: Hono;
let userCount = 0;

interface TestUser {
  id: string;
  username: string;
  bearer: string;
}
let owner: TestUser;

async function call(method: string, path: string, bearer?: string, body?: unknown) {
  const res = await app.request(path, {
    method,
    headers: {
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}

function session(user: { id: string; username: string }, extra: object = {}): Promise<string> {
  return signToken({
    sub: user.id,
    username: user.username,
    is_admin: false,
    sv: currentSessionVersion(user.id),
    ...extra,
  });
}

async function newUser(role = "Viewer"): Promise<TestUser> {
  const user = (await createUser({
    username: `member-${++userCount}`,
    password: PASSWORD,
    role,
  })) as unknown as { id: string; username: string };
  return { ...user, bearer: await session(user) };
}

/** On, with the clock a minute further, so the next code is a fresh one. */
async function turnOn(user: TestUser) {
  const setup = startTwoFactorSetup(user)!;
  const result = enableTwoFactor(user.id, appCode(setup.secret));
  if (!result.ok) throw new Error(result.reason);
  setSystemTime(new Date(Date.now() + 60_000));
  user.bearer = await session(user);
  return { key: setup.secret, recoveryCodes: result.recoveryCodes };
}

function lastActivity(resourceId: string) {
  const row = getDb()
    .query(
      "SELECT user_id, user_name, action, metadata FROM activity_log WHERE resource_id = ? ORDER BY rowid DESC",
    )
    .get(resourceId) as { metadata: string | null } | null;
  return row && { ...row, metadata: JSON.parse(row.metadata ?? "null") };
}

function setEnv(name: string, value: string): void {
  process.env[name] = value;
  resetEnvCache();
}

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = PASSWORD;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.DEMO_MODE = "false";
  setEnv("RATE_LIMIT_ENABLED", "false");
  removeDb();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
});

beforeEach(async () => {
  setSystemTime();
  resetRateLimitsForTesting();
  const row = getDb().query("SELECT id, username FROM users WHERE username = 'admin'").get() as {
    id: string;
    username: string;
  };
  owner = { ...row, bearer: await session(row, { is_admin: true }) };
});

afterAll(() => {
  setSystemTime();
  setEnv("DEMO_MODE", "false");
  setEnv("RATE_LIMIT_ENABLED", "false");
  closeDatabase();
  removeDb();
});

describe("turning it on", () => {
  test("takes the password, then a code, and gives the recovery codes once", async () => {
    const user = await newUser();
    expect((await call("GET", BASE, user.bearer)).body.data).toEqual({
      enabled: false,
      enabled_at: null,
      recovery_codes_left: 0,
    });

    const setup = await call("POST", `${BASE}/setup`, user.bearer, { password: PASSWORD });
    expect(setup.status).toBe(200);
    expect(setup.body.data).toEqual({
      secret: expect.stringMatching(/^[A-Z2-7]{32}$/),
      otpauth_url: `otpauth://totp/Inkvoice:${user.username}?secret=${setup.body.data.secret}&issuer=Inkvoice`,
      qr_code: expect.stringMatching(/^data:image\/svg\+xml/),
    });
    expect((await call("GET", BASE, user.bearer)).body.data.enabled).toBe(false);

    const enabled = await call("POST", `${BASE}/enable`, user.bearer, {
      code: appCode(setup.body.data.secret),
    });
    expect(enabled.status).toBe(200);
    expect(enabled.body.data.recovery_codes).toHaveLength(10);
    const status = await call("GET", BASE, enabled.body.data.session_token);
    expect(status.body.data).toMatchObject({ enabled: true, recovery_codes_left: 10 });
    expect(JSON.stringify(status.body)).not.toContain(setup.body.data.secret);
    expect(lastActivity(user.id)).toEqual({
      user_id: user.id,
      user_name: user.username,
      action: "two_factor_enabled",
      metadata: null,
    } as any);
  });

  test("ends every other session, and keeps this one and the API tokens", async () => {
    const user = await newUser();
    const device = createDeviceSession(user.id, { name: "Phone", platform: "ios" }, null).token;
    const apiToken = createToken(user.id, "integration", []).token;
    const setup = await call("POST", `${BASE}/setup`, user.bearer, { password: PASSWORD });
    const enabled = await call("POST", `${BASE}/enable`, user.bearer, {
      code: appCode(setup.body.data.secret),
    });

    const cookie = enabled.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`session=${enabled.body.data.session_token}`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    const me = async (bearer: string) => (await call("GET", "/api/v1/auth/me", bearer)).status;
    expect(await me(user.bearer)).toBe(401);
    expect(await me(device)).toBe(401);
    expect(await me(enabled.body.data.session_token)).toBe(200);
    expect(await me(apiToken)).toBe(200);
  });

  test("refuses a wrong password, a wrong code and a code without a setup", async () => {
    const user = await newUser();
    const wrongPassword = await call("POST", `${BASE}/setup`, user.bearer, { password: "no" });
    expect(wrongPassword.status).toBe(403);
    expect(wrongPassword.body.code).toBe("WRONG_PASSWORD");

    const notStarted = await call("POST", `${BASE}/enable`, user.bearer, { code: "123456" });
    expect(notStarted.status).toBe(409);
    expect(notStarted.body.code).toBe("SETUP_NOT_STARTED");

    await call("POST", `${BASE}/setup`, user.bearer, { password: PASSWORD });
    const wrongCode = await call("POST", `${BASE}/enable`, user.bearer, { code: "12345" });
    expect(wrongCode.status).toBe(403);
    expect(wrongCode.body.code).toBe("INVALID_CODE");
    expect(twoFactorStatus(user.id).enabled).toBe(false);
  });

  test("answers 409 while it is on", async () => {
    const user = await newUser();
    const { key } = await turnOn(user);
    for (const [path, body] of [
      ["setup", { password: PASSWORD }],
      ["enable", { code: appCode(key) }],
    ] as const) {
      const res = await call("POST", `${BASE}/${path}`, user.bearer, body);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("TWO_FACTOR_ON");
    }
  });

  test("a name too long for the QR code is cut, not refused", async () => {
    const user = (await createUser({
      username: "ğ".repeat(50),
      password: PASSWORD,
    })) as unknown as { id: string; username: string };
    const setup = await call("POST", `${BASE}/setup`, await session(user), { password: PASSWORD });
    expect(setup.status).toBe(200);
    expect(setup.body.data.otpauth_url.length).toBeLessThanOrEqual(213);
  });
});

describe("the name of the entry in the app", () => {
  async function entry(origin?: string, host = "billing.example.com:8443") {
    const user = await newUser();
    const res = await app.request(`http://${host}${BASE}/setup`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${user.bearer}`,
        "Content-Type": "application/json",
        Host: host,
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify({ password: PASSWORD }),
    });
    const { data } = (await res.json()) as { data: { otpauth_url: string } };
    const [link] = data.otpauth_url.split("?");
    return decodeURIComponent(link).replace(`otpauth://totp/Inkvoice:${user.username}`, "<user>");
  }

  test("has the address the browser is at, unless it could be somebody else's", async () => {
    expect(await entry("https://billing.example.com:8443")).toBe(
      "<user> (billing.example.com:8443)",
    );
    expect(await entry("https://evil.example")).toBe("<user>");
    expect(await entry()).toBe("<user>");
  });

  test("has the configured address when there is one", async () => {
    setEnv("PUBLIC_BASE_URL", "https://invoices.example.org/app");
    try {
      expect(await entry("https://billing.example.com:8443")).toBe("<user> (invoices.example.org)");
    } finally {
      delete process.env.PUBLIC_BASE_URL;
      resetEnvCache();
    }
  });
});

describe.each(["recovery-codes", "disable"])("POST /%s", (path) => {
  test("takes the password and a code", async () => {
    const user = await newUser();
    const { key } = await turnOn(user);
    const post = (body: object) => call("POST", `${BASE}/${path}`, user.bearer, body);

    expect((await post({ password: "no", code: appCode(key) })).body.code).toBe("WRONG_PASSWORD");
    expect((await post({ password: PASSWORD, code: "12345" })).body.code).toBe("INVALID_CODE");
    expect((await post({ password: PASSWORD })).status).toBe(400);
    expect((await post({ code: appCode(key) })).status).toBe(400);
    expect(twoFactorStatus(user.id)).toMatchObject({ enabled: true, recovery_codes_left: 10 });
    // The refused password did not use the code up.
    expect((await post({ password: PASSWORD, code: appCode(key) })).status).toBe(200);
  });

  test("answers 409 while it is off", async () => {
    const user = await newUser();
    const res = await call("POST", `${BASE}/${path}`, user.bearer, {
      password: PASSWORD,
      code: "123456",
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("TWO_FACTOR_OFF");
  });

  test("says how long a lock lasts", async () => {
    const user = await newUser();
    const { key } = await turnOn(user);
    for (let i = 0; i < 10; i++) {
      await call("POST", `${BASE}/${path}`, user.bearer, { password: PASSWORD, code: "12345" });
    }
    const res = await call("POST", `${BASE}/${path}`, user.bearer, {
      password: PASSWORD,
      code: appCode(key),
    });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe("CODE_LOCKED");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(890);
  });
});

test("new recovery codes replace the old ones", async () => {
  const user = await newUser();
  const { recoveryCodes } = await turnOn(user);
  const renew = (code: string) =>
    call("POST", `${BASE}/recovery-codes`, user.bearer, { password: PASSWORD, code });
  const res = await renew(recoveryCodes[0]);
  expect(res.body.data.recovery_codes).toHaveLength(10);
  expect(twoFactorStatus(user.id).recovery_codes_left).toBe(10);
  expect((await renew(recoveryCodes[1])).status).toBe(403);
  expect((await renew(res.body.data.recovery_codes[0])).status).toBe(200);
  expect(lastActivity(user.id)).toMatchObject({
    action: "two_factor_recovery_codes",
    metadata: { two_factor: "recovery_code" },
  } as any);
});

test("turning it off leaves the session and nothing else", async () => {
  const user = await newUser();
  const { recoveryCodes } = await turnOn(user);
  const res = await call("POST", `${BASE}/disable`, user.bearer, {
    password: PASSWORD,
    code: recoveryCodes[0],
  });
  expect(res.status).toBe(200);
  expect((await call("GET", BASE, user.bearer)).body.data).toEqual({
    enabled: false,
    enabled_at: null,
    recovery_codes_left: 0,
  });
  expect(lastActivity(user.id)).toMatchObject({ action: "two_factor_disabled" } as any);
});

describe("who may use the routes", () => {
  const ROUTES = [
    ["GET", ""],
    ["POST", "/setup"],
    ["POST", "/enable"],
    ["POST", "/recovery-codes"],
    ["POST", "/disable"],
  ] as const;
  const BODY = { password: PASSWORD, code: "123456" };
  const refusals = async (bearer: string | undefined, routes: readonly (readonly string[])[]) =>
    Promise.all(
      routes.map(async ([method, path]) => {
        const res = await call(method, BASE + path, bearer, method === "GET" ? undefined : BODY);
        return [res.status, res.body.code];
      }),
    );

  test.each([
    "Owner",
    "Admin",
    "Accountant",
    "Viewer",
    "ExternalAccountant",
  ])("everyone, here with the role %s", async (role) => {
    const user = await newUser(role);
    expect((await call("GET", BASE, user.bearer)).status).toBe(200);
    const setup = await call("POST", `${BASE}/setup`, user.bearer, { password: PASSWORD });
    expect(setup.status).toBe(200);
  });

  test("nobody without signing in", async () => {
    expect(await refusals(undefined, ROUTES)).toEqual(ROUTES.map(() => [401, undefined]));
  });

  test("no API token, device session or support session", async () => {
    const user = await newUser("Owner");
    const bearers = [
      createToken(user.id, "integration", []).token,
      createDeviceSession(user.id, { name: "Phone", platform: "ios" }, null).token,
      await session(user, { impersonator_id: "ops@example.com" }),
    ];
    for (const bearer of bearers) {
      expect(await refusals(bearer, ROUTES)).toEqual(
        ROUTES.map(() => [403, "BROWSER_SESSION_ONLY"]),
      );
    }
    expect(
      getDb().query("SELECT 1 FROM user_two_factor WHERE user_id = ?").get(user.id),
    ).toBeNull();
  });

  test("in the demo only the GET", async () => {
    const user = await newUser("Owner");
    setEnv("DEMO_MODE", "true");
    try {
      expect(await refusals(user.bearer, ROUTES)).toEqual([
        [200, undefined],
        ...ROUTES.slice(1).map(() => [403, "DEMO_TWO_FACTOR_OFF"]),
      ]);
    } finally {
      setEnv("DEMO_MODE", "false");
    }
  });

  test("a wrong password is limited per address, apart from signing in", async () => {
    const user = await newUser();
    setEnv("RATE_LIMIT_ENABLED", "true");
    try {
      const setup = (password: string) => call("POST", `${BASE}/setup`, user.bearer, { password });
      for (let i = 0; i < 5; i++) expect((await setup("no")).status).toBe(403);
      expect((await setup(PASSWORD)).status).toBe(429);
      const login = await call("POST", "/api/v1/auth/login", undefined, {
        username: user.username,
        password: PASSWORD,
      });
      expect(login.status).toBe(200);
    } finally {
      setEnv("RATE_LIMIT_ENABLED", "false");
    }
  });
});

describe("DELETE /users/:id/two-factor", () => {
  const turnOff = (by: TestUser, of: { id: string }) =>
    call("DELETE", `/api/v1/users/${of.id}/two-factor`, by.bearer);

  test("an owner and an Admin turn it off for a member, who signs in with the password", async () => {
    for (const by of [owner, await newUser("Admin")]) {
      const user = await newUser();
      await turnOn(user);
      by.bearer = await session(by, { is_admin: by === owner });
      expect((await turnOff(by, user)).status).toBe(200);
      expect(twoFactorStatus(user.id).enabled).toBe(false);
      expect(lastActivity(user.id)).toEqual({
        user_id: by.id,
        user_name: by.username,
        action: "two_factor_disabled_by_admin",
        metadata: { target_username: user.username },
      } as any);
      const login = await call("POST", "/api/v1/auth/login", undefined, {
        username: user.username,
        password: PASSWORD,
      });
      expect(login.status).toBe(200);
    }
  });

  test("only an owner does it for an owner", async () => {
    const other = await newUser("Owner");
    await turnOn(other);
    const admin = await newUser("Admin");
    const refused = await turnOff(admin, other);
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("OWNER_ONLY");
    expect(twoFactorStatus(other.id).enabled).toBe(true);
    owner.bearer = await session(owner, { is_admin: true });
    expect((await turnOff(owner, other)).status).toBe(200);
  });

  test("nobody does it for themselves", async () => {
    const other = await newUser("Owner");
    await turnOn(other);
    const res = await turnOff(other, other);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("OWN_ACCOUNT");
    expect(twoFactorStatus(other.id).enabled).toBe(true);
  });

  test("no API token, device session or support session does it", async () => {
    const user = await newUser();
    await turnOn(user);
    const bearers = [
      createToken(owner.id, "integration", []).token,
      createDeviceSession(owner.id, { name: "Phone", platform: "ios" }, null).token,
      await session(owner, { is_admin: true, impersonator_id: "ops@example.com" }),
    ];
    for (const bearer of bearers) {
      const res = await turnOff({ ...owner, bearer }, user);
      expect([res.status, res.body.code]).toEqual([403, "BROWSER_SESSION_ONLY"]);
    }
    expect(twoFactorStatus(user.id).enabled).toBe(true);
  });

  test("other roles don't, and an unknown user is a 404", async () => {
    const user = await newUser();
    await turnOn(user);
    for (const role of ["Accountant", "Viewer", "ExternalAccountant"]) {
      expect((await turnOff(await newUser(role), user)).status).toBe(403);
    }
    expect(twoFactorStatus(user.id).enabled).toBe(true);
    owner.bearer = await session(owner, { is_admin: true });
    expect((await turnOff(owner, { id: "nobody" })).status).toBe(404);
  });

  test("writes nothing when it was not on", async () => {
    const user = await newUser();
    expect((await turnOff(owner, user)).status).toBe(200);
    expect(lastActivity(user.id)).toBeNull();
  });
});

test("the user list says who has it on", async () => {
  const on = await newUser();
  const half = await newUser();
  await turnOn(on);
  startTwoFactorSetup(half);
  owner.bearer = await session(owner, { is_admin: true });
  const { body } = await call("GET", "/api/v1/users", owner.bearer);
  const mark = (id: string) => body.data.find((u: { id: string }) => u.id === id).two_factor;
  expect([mark(on.id), mark(half.id)]).toEqual([1, 0]);
  expect((await call("GET", `/api/v1/users/${on.id}`, owner.bearer)).body.data.two_factor).toBe(1);
  expect(JSON.stringify(body)).not.toContain("secret");
});

describe("the command", () => {
  function command(...args: string[]) {
    const run = Bun.spawnSync(
      [process.execPath, "run", join(import.meta.dir, "../scripts/disable-two-factor.ts"), ...args],
      // Nothing else of the app's configuration: no secret, no password.
      { env: { PATH: process.env.PATH ?? "", DATABASE_PATH: resolve(TEST_DB) } },
    );
    return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
  }

  test("turns it off while the app runs, and says so", async () => {
    const user = await newUser("Owner");
    await turnOn(user);
    const first = command(user.username);
    expect(first).toMatchObject({ code: 0, err: "" });
    expect(first.out).toContain(`Two-factor sign-in is off for ${user.username}.`);
    expect(twoFactorStatus(user.id).enabled).toBe(false);
    expect(lastActivity(user.id)).toMatchObject({
      user_id: null,
      action: "two_factor_disabled",
      metadata: { target_username: user.username, via: "command" },
    } as any);
    expect(command(user.username).out).toContain("was not on");
  });

  test("names the users when there is none with this name", () => {
    const run = command("nobody");
    expect(run.code).toBe(1);
    expect(run.err).toContain('There is no user "nobody". Users: admin, ');
  });

  test("says how to use it", () => {
    expect(command()).toMatchObject({ code: 1, err: expect.stringContaining("Usage:") });
  });
});

// Last: it empties the database.
test("a wipe keeps it on, so it is no way around the code", async () => {
  await turnOn(owner);
  owner.bearer = await session(owner, { is_admin: true });
  const res = await call("POST", "/api/v1/export/wipe", owner.bearer, { confirm: "DELETE" });
  expect(res.status).toBe(200);
  expect(twoFactorStatus(owner.id)).toMatchObject({ enabled: true, recovery_codes_left: 10 });
  disableTwoFactor(owner.id);
});
