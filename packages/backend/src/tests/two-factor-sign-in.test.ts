import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetRateLimitsForTesting } from "../middleware/rate-limiter";
import {
  disableTwoFactor,
  enableTwoFactor,
  startTwoFactorSetup,
} from "../services/two-factor.service";
import { createUser, updateUser } from "../services/user.service";
import { resetEnvCache } from "../utils/env";
import { verifyToken } from "../utils/jwt";
import { appCode } from "./fixtures/authenticator";

const TEST_DB = "./data/test-two-factor-sign-in.db";
const PASSWORD = "sign-in-test-password";
const DEVICE = { name: "Test phone", platform: "android" };
let app: Hono;
let userCount = 0;
let user: { id: string; username: string };

function post(
  path: string,
  body: unknown,
  opts: { address?: string; headers?: Record<string, string>; on?: Hono } = {},
) {
  return (opts.on ?? app).request(
    `/api/v1${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...opts.headers },
      body: JSON.stringify(body),
    },
    // What Bun.serve passes as `env`, so clientIp sees a socket address.
    { requestIP: () => ({ address: opts.address ?? "203.0.113.1" }) },
  );
}

// The two ways to sign in with a password, and the second step of each.
const WAYS = [
  { name: "a browser", path: "/auth/login", extra: {}, done: 200 },
  { name: "a device", path: "/auth/device-sessions", extra: { device: DEVICE }, done: 201 },
];

function setRateLimit(on: boolean): void {
  process.env.RATE_LIMIT_ENABLED = String(on);
  resetEnvCache();
  resetRateLimitsForTesting();
}

function turnOn(who = user) {
  const setup = startTwoFactorSetup(who)!;
  const result = enableTwoFactor(who.id, appCode(setup.secret));
  if (!result.ok) throw new Error(result.reason);
  setSystemTime(new Date(Date.now() + 60_000));
  return { key: setup.secret, recoveryCodes: result.recoveryCodes };
}

async function getChallenge(way = WAYS[0], who = user): Promise<string> {
  const res = await post(way.path, { username: who.username, password: PASSWORD, ...way.extra });
  expect(res.status).toBe(403);
  return ((await res.json()) as any).data.challenge;
}

function wrongCode(key: string): string {
  const near = new Set([-1, 0, 1].map((steps) => appCode(key, steps)));
  return ["000000", "111111", "222222", "333333"].find((code) => !near.has(code))!;
}

function lastLogin() {
  const rows = getDb()
    .query(
      "SELECT metadata FROM activity_log WHERE action = 'login' AND user_id = ? ORDER BY rowid DESC",
    )
    .all(user.id) as { metadata: string | null }[];
  return { count: rows.length, metadata: JSON.parse(rows[0]?.metadata ?? "null") };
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
  process.env.ADMIN_PASS = "two-factor-admin-pass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.DEMO_MODE = "false";
  setRateLimit(false);
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
});

beforeEach(async () => {
  setSystemTime();
  setRateLimit(false);
  user = (await createUser({
    username: `person-${++userCount}`,
    email: `person-${userCount}@example.com`,
    password: PASSWORD,
    role: "Viewer",
  })) as unknown as { id: string; username: string };
});

afterAll(() => {
  setSystemTime();
  setRateLimit(false);
  closeDatabase();
  removeDb();
});

test("the public config says that a sign-in can need a code", async () => {
  const config = (await (await app.request("/api/v1/public/config")).json()) as any;
  expect(config.data.auth.two_factor).toBe(true);
});

describe.each(WAYS)("signing in from $name", (way) => {
  const password = () => ({ username: user.username, password: PASSWORD, ...way.extra });
  const verify = (challenge: string, code: string) =>
    post(`${way.path}/verify`, { challenge, code, ...way.extra });

  test("needs no code while two-factor is off, half set up or off again", async () => {
    expect((await post(way.path, password())).status).toBe(way.done);
    startTwoFactorSetup(user);
    expect((await post(way.path, password())).status).toBe(way.done);
    turnOn();
    expect((await post(way.path, password())).status).toBe(403);
    disableTwoFactor(user.id);
    expect((await post(way.path, password())).status).toBe(way.done);
  });

  test("gives a right password a challenge and nothing else", async () => {
    turnOn();
    const res = await post(way.path, password());
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toEqual({
      success: false,
      error:
        "This account needs a code from your authenticator app. Update the Inkvoice app to enter it.",
      code: "TWO_FACTOR_REQUIRED",
      data: { challenge: expect.stringMatching(/^[\w-]{43}$/), expires_in: 300 },
    });
    expect(lastLogin().count).toBe(0);
    expect(
      getDb().query("SELECT COUNT(*) AS n FROM device_sessions WHERE user_id = ?").get(user.id),
    ).toEqual({ n: 0 });
  });

  test("answers a wrong password as before", async () => {
    turnOn();
    const res = await post(way.path, { ...password(), password: "not-the-password" });
    expect(res.status).toBe(401);
    expect(((await res.json()) as any).data).toBeUndefined();
  });

  test("the code finishes it, with the answer of a sign-in without one", async () => {
    const plain = (await (await post(way.path, password())).json()) as any;
    const { key } = turnOn();
    const code = appCode(key);
    const res = await verify(await getChallenge(way), `${code.slice(0, 3)} ${code.slice(3)}`);
    expect(res.status).toBe(way.done);
    const body = (await res.json()) as any;
    expect(Object.keys(body.data).sort()).toEqual(Object.keys(plain.data).sort());
    expect(body.data.user).toEqual(plain.data.user);
    expect(!!res.headers.get("set-cookie")).toBe(way.path === "/auth/login");
    const me = await app.request("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${body.data.token}` },
    });
    expect(me.status).toBe(200);
    expect(lastLogin()).toMatchObject({ count: 2, metadata: { two_factor: "app" } });
  });

  test("a recovery code does as well, and the answer says how many are left", async () => {
    const { recoveryCodes } = turnOn();
    const res = await verify(await getChallenge(way), recoveryCodes[3].toUpperCase());
    expect(res.status).toBe(way.done);
    expect(((await res.json()) as any).data.recovery_codes_left).toBe(9);
    expect(lastLogin()).toMatchObject({
      count: 1,
      metadata: { two_factor: "recovery_code", recovery_codes_left: 9 },
    });
  });

  test("a wrong code is refused, and the challenge goes with the fifth", async () => {
    const { key } = turnOn();
    const challenge = await getChallenge(way);
    for (let i = 0; i < 4; i++) {
      const res = await verify(challenge, wrongCode(key));
      expect(res.status).toBe(401);
      expect(((await res.json()) as any).code).toBe("INVALID_CODE");
    }
    for (const code of [wrongCode(key), appCode(key)]) {
      const res = await verify(challenge, code);
      expect(res.status).toBe(410);
      expect(((await res.json()) as any).code).toBe("CHALLENGE_EXPIRED");
      expect(res.headers.get("set-cookie")).toBeNull();
    }
    expect(lastLogin().count).toBe(0);
  });

  test("the lock says how long it lasts, and lets a recovery code in", async () => {
    const { key, recoveryCodes } = turnOn();
    for (let i = 0; i < 9; i++) await verify(await getChallenge(way), wrongCode(key));
    const challenge = await getChallenge(way);
    await verify(challenge, wrongCode(key));
    const res = await verify(challenge, appCode(key));
    expect(res.status).toBe(429);
    const wait = Number(res.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(890);
    expect(wait).toBeLessThanOrEqual(900);
    expect(await res.json()).toMatchObject({ code: "CODE_LOCKED", data: { retry_after: wait } });
    expect((await verify(challenge, recoveryCodes[0])).status).toBe(way.done);
  });

  test("of two requests with one code at the same moment, one gets in", async () => {
    const { key } = turnOn();
    const challenges = [await getChallenge(way), await getChallenge(way)];
    const code = appCode(key);
    const answers = await Promise.all(challenges.map((challenge) => verify(challenge, code)));
    expect(answers.map((res) => res.status).sort()).toEqual([way.done, 401]);
  });

  test("a challenge ends with a new password and with a deactivated account", async () => {
    const { key } = turnOn();
    const before = [await getChallenge(way)];
    await updateUser(user.id, { password: PASSWORD });
    before.push(await getChallenge(way));
    await updateUser(user.id, { is_active: 0 });
    for (const challenge of before) {
      expect((await verify(challenge, appCode(key))).status).toBe(410);
    }
  });

  test("the challenge opens nothing by itself", async () => {
    turnOn();
    const challenge = await getChallenge(way);
    const headers: Record<string, string>[] = [
      { Authorization: `Bearer ${challenge}` },
      { Cookie: `session=${challenge}` },
    ];
    for (const h of headers) {
      expect((await app.request("/api/v1/auth/me", { headers: h })).status).toBe(401);
      expect((await app.request("/api/v1/invoices", { headers: h })).status).toBe(401);
    }
  });

  test("refuses an answer without a challenge or a code", async () => {
    expect((await verify("", "123456")).status).toBe(400);
    expect((await verify("x", "")).status).toBe(400);
    expect((await post(`${way.path}/verify`, way.extra)).status).toBe(400);
  });
});

test("a challenge from the browser can be answered by a device, and the other way round", async () => {
  // It proves the password, whichever client asked for it.
  const { recoveryCodes } = turnOn();
  const [browser, device] = WAYS;
  const fromDevice = await getChallenge(device);
  const fromBrowser = await getChallenge(browser);
  const inBrowser = await post("/auth/login/verify", {
    challenge: fromDevice,
    code: recoveryCodes[0],
  });
  expect(inBrowser.status).toBe(200);
  const onDevice = await post("/auth/device-sessions/verify", {
    challenge: fromBrowser,
    code: recoveryCodes[1],
    device: DEVICE,
  });
  expect(onDevice.status).toBe(201);
});

test("the session is bound to the workspace that was asked", async () => {
  const { key } = turnOn();
  const tenantApp = createApp({
    preMiddleware: [
      async (c, next) => {
        c.set("tenant", { id: "tenant-1", slug: "acme", status: "active", plan: "pro" });
        await next();
      },
    ],
  });
  const first = await post(
    "/auth/login",
    { username: user.username, password: PASSWORD },
    { on: tenantApp },
  );
  const { challenge } = ((await first.json()) as any).data;
  const res = await post(
    "/auth/login/verify",
    { challenge, code: appCode(key) },
    { on: tenantApp },
  );
  const { token } = ((await res.json()) as any).data;
  expect((await verifyToken(token)).tenant_id).toBe("tenant-1");
});

describe("limits per address", () => {
  const attempt = (password: string, address?: string) =>
    post("/auth/login", { username: user.username, password }, { address });

  test("a right password that needs a code neither counts nor clears", async () => {
    turnOn();
    setRateLimit(true);
    for (let i = 0; i < 6; i++) expect((await attempt(PASSWORD)).status).toBe(403);
    for (let i = 0; i < 4; i++) expect((await attempt("wrong")).status).toBe(401);
    expect((await attempt(PASSWORD)).status).toBe(403);
    expect((await attempt("wrong")).status).toBe(401);
    expect((await attempt(PASSWORD)).status).toBe(429);
  });

  test("codes have a limit of their own", async () => {
    const { key, recoveryCodes } = turnOn();
    setRateLimit(true);
    const challenge = await getChallenge();
    const verify = (body: object, address?: string) =>
      post("/auth/login/verify", body, { address });
    for (let i = 0; i < 20; i++) {
      expect((await verify({ challenge: "nonsense", code: "123456" })).status).toBe(410);
    }
    const refused = await verify({ challenge, code: appCode(key) });
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as any).code).toBe("RATE_LIMITED");
    expect((await attempt("wrong")).status).toBe(401);
    expect((await verify({ challenge, code: recoveryCodes[0] }, "203.0.113.2")).status).toBe(200);
  });
});

test("a password reset by email leaves two-factor on, and a lock too", async () => {
  const { key, recoveryCodes } = turnOn();
  for (let i = 0; i < 10; i++) {
    await post("/auth/login/verify", { challenge: await getChallenge(), code: wrongCode(key) });
  }
  // As forgot-password stores one: as its SHA-256.
  const raw = "b".repeat(64);
  getDb().run("INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)", [
    createHash("sha256").update(raw).digest("hex"),
    user.id,
    new Date(Date.now() + 60_000).toISOString(),
  ]);
  const reset = await post("/auth/reset-password", { token: raw, password: PASSWORD });
  expect(reset.status).toBe(200);
  expect(reset.headers.get("set-cookie")).toBeNull();

  // Else whoever reads the mailbox gets ten more tries with every reset.
  const challenge = await getChallenge();
  const locked = await post("/auth/login/verify", { challenge, code: appCode(key) });
  expect(locked.status).toBe(429);
  expect(((await locked.json()) as any).code).toBe("CODE_LOCKED");
  const res = await post("/auth/login/verify", { challenge, code: recoveryCodes[0] });
  expect(res.status).toBe(200);
});
