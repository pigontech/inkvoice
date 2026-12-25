/**
 * Sessions end when they should (INK-004), the login limiter buckets on an
 * address the client cannot pick (INK-003), and the built-in fallbacks only
 * apply to development and tests (INK-001, INK-002).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetRateLimitsForTesting } from "../middleware/rate-limiter";
import { createToken } from "../services/api-token.service";
import { createDeviceSession } from "../services/device-session.service";
import { createUser } from "../services/user.service";
import { getEnv, resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-session-security.db";
const ADMIN_PASS = "session-security-admin-pass";
let app: Hono;

function removeDb(path: string) {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(path + suffix);
    } catch {}
  }
}

/** What Bun.serve passes as `env`, so clientIp sees a socket address. */
const fromAddress = (address: string) => ({ requestIP: () => ({ address }) });

function call(path: string, opts: { method?: string; bearer?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  return app.request(path, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

async function login(username: string, password: string): Promise<string> {
  const res = await call("/api/v1/auth/login", { method: "POST", body: { username, password } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { token: string } }).data.token;
}

async function addUser(username: string, role: "Owner" | "Accountant" | "Viewer") {
  const user = (await createUser({
    username,
    email: `${username}@example.com`,
    password: `${username}-password-123`,
    role,
    is_admin: role === "Owner" ? 1 : 0,
  })) as unknown as { id: string };
  return { id: user.id, password: `${username}-password-123` };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = ADMIN_PASS;
  process.env.JWT_SECRET = "session-security-secret-at-least-32-chars";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.DEMO_MODE = "false";
  delete process.env.TRUST_PROXY;
  resetEnvCache();
  removeDb(TEST_DB);
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
});

afterAll(() => {
  closeDatabase();
  removeDb(TEST_DB);
  delete process.env.TRUST_PROXY;
  resetEnvCache();
});

describe("session JWTs follow the user row", () => {
  test("clearing is_admin stops an existing session from passing adminOnly", async () => {
    const owner = await addUser("demoted-owner", "Owner");
    const token = await login("demoted-owner", owner.password);
    expect((await call("/api/v1/settings", { bearer: token })).status).toBe(200);

    getDb().run("UPDATE users SET is_admin = 0, role = 'Viewer' WHERE id = ?", [owner.id]);
    expect((await call("/api/v1/settings", { bearer: token })).status).toBe(403);
  });

  test("a password reset ends the old JWT, device sessions and API tokens", async () => {
    const user = await addUser("reset-target", "Accountant");
    const jwt = await login("reset-target", user.password);
    const apiToken = createToken(user.id, "integration", []).token;
    const device = createDeviceSession(
      user.id,
      { name: "Phone", platform: "ios", model: "x", os_version: "1", app_version: "1" },
      null,
    ).token;
    for (const bearer of [jwt, apiToken, device]) {
      expect((await call("/api/v1/invoices", { bearer })).status).toBe(200);
    }

    // No mail transport here, so plant a known token the way forgot-password
    // stores one: as its SHA-256.
    const raw = "a".repeat(64);
    getDb().run("INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)", [
      createHash("sha256").update(raw).digest("hex"),
      user.id,
      new Date(Date.now() + 60_000).toISOString(),
    ]);
    const reset = await call("/api/v1/auth/reset-password", {
      method: "POST",
      body: { token: raw, password: "replacement-password-12" },
    });
    expect(reset.status).toBe(200);

    for (const bearer of [jwt, apiToken, device]) {
      expect((await call("/api/v1/invoices", { bearer })).status).toBe(401);
    }
    expect((await call("/api/v1/auth/me", { bearer: jwt })).status).toBe(401);
  });

  test("an admin changing another user's password ends that user's sessions", async () => {
    const adminToken = await login("admin", ADMIN_PASS);
    const user = await addUser("changed-by-admin", "Viewer");
    const jwt = await login("changed-by-admin", user.password);
    const device = createDeviceSession(
      user.id,
      { name: "Phone", platform: "ios", model: "x", os_version: "1", app_version: "1" },
      null,
    ).token;

    const res = await call(`/api/v1/users/${user.id}`, {
      method: "PUT",
      bearer: adminToken,
      body: { password: "set-by-the-admin-123" },
    });
    expect(res.status).toBe(200);
    expect((await call("/api/v1/invoices", { bearer: jwt })).status).toBe(401);
    expect((await call("/api/v1/invoices", { bearer: device })).status).toBe(401);
    // The admin's own session is untouched.
    expect((await call("/api/v1/invoices", { bearer: adminToken })).status).toBe(200);
  });

  test("changing your own password hands this browser a replacement session", async () => {
    const owner = await addUser("self-changer", "Owner");
    const before = await login("self-changer", owner.password);
    const res = await call(`/api/v1/users/${owner.id}`, {
      method: "PUT",
      bearer: before,
      body: { password: "my-own-new-password-1" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { session_token?: string } };
    expect(body.data.session_token).toBeTruthy();
    expect(res.headers.get("set-cookie")).toContain("session=");
    expect((await call("/api/v1/invoices", { bearer: before })).status).toBe(401);
    expect(
      (await call("/api/v1/invoices", { bearer: body.data.session_token as string })).status,
    ).toBe(200);
  });

  test("an impersonation token that changes the account's password gets no session of its own", async () => {
    const owner = await addUser("impersonated", "Owner");
    const own = await login("impersonated", owner.password);
    const token = await signToken({
      sub: owner.id,
      username: "impersonated",
      is_admin: true,
      impersonator_id: "ops@example.com",
      impersonation_reason: "ticket 1234",
    });
    const res = await call(`/api/v1/users/${owner.id}`, {
      method: "PUT",
      bearer: token,
      body: { password: "set-while-impersonating-1" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { session_token?: string } };
    expect(body.data.session_token).toBeUndefined();
    expect(res.headers.get("set-cookie")).toBeNull();

    // The same token goes on, and still says who is behind it.
    const me = await call("/api/v1/auth/me", { bearer: token });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { data: { impersonation: unknown } }).data.impersonation).toEqual({
      impersonator_id: "ops@example.com",
      reason: "ticket 1234",
    });

    // The password did change, which ended the account's own session.
    expect((await call("/api/v1/auth/me", { bearer: own })).status).toBe(401);
    await login("impersonated", "set-while-impersonating-1");
  });

  test("logout ends a JWT copied out of the login response", async () => {
    const user = await addUser("logs-out", "Viewer");
    const copied = await login("logs-out", user.password);
    const res = await call("/api/v1/auth/logout", { method: "POST", bearer: copied });
    expect(res.status).toBe(200);
    expect((await call("/api/v1/auth/me", { bearer: copied })).status).toBe(401);
    // Signing in again works.
    const fresh = await login("logs-out", user.password);
    expect((await call("/api/v1/auth/me", { bearer: fresh })).status).toBe(200);
  });

  test("an ended token cannot be replayed at /logout to end newer sessions", async () => {
    const user = await addUser("replays-logout", "Viewer");
    const old = await login("replays-logout", user.password);
    await call("/api/v1/auth/logout", { method: "POST", bearer: old });
    const current = await login("replays-logout", user.password);
    await call("/api/v1/auth/logout", { method: "POST", bearer: old });
    expect((await call("/api/v1/auth/me", { bearer: current })).status).toBe(200);
  });

  test("a token signed without sv (an overlay's own sign-in) still works", async () => {
    const user = await addUser("overlay-minted", "Viewer");
    const token = await signToken({ sub: user.id, username: "overlay-minted", is_admin: false });
    expect((await call("/api/v1/auth/me", { bearer: token })).status).toBe(200);
  });

  test("the last active admin cannot be demoted or deactivated", async () => {
    const db = getDb();
    db.run("UPDATE users SET is_active = 0 WHERE is_admin = 1 AND username != 'admin'");
    const adminId = (
      db.query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }
    ).id;
    const token = await login("admin", ADMIN_PASS);
    for (const body of [{ is_admin: 0 }, { is_active: 0 }]) {
      const res = await call(`/api/v1/users/${adminId}`, { method: "PUT", bearer: token, body });
      expect(res.status).toBe(400);
    }
    const row = db.query("SELECT is_admin, is_active FROM users WHERE id = ?").get(adminId) as {
      is_admin: number;
      is_active: number;
    };
    expect(row).toEqual({ is_admin: 1, is_active: 1 });
  });
});

test("a SESSION_TTL of more than 400 days counts as 400 days", async () => {
  const before = process.env.SESSION_TTL;
  try {
    for (const ttl of ["34560000", "34560001", "315360000"]) {
      process.env.SESSION_TTL = ttl;
      resetEnvCache();
      const res = await call("/api/v1/auth/login", {
        method: "POST",
        body: { username: "admin", password: ADMIN_PASS },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Set-Cookie")).toContain("Max-Age=34560000;");
    }
  } finally {
    if (before === undefined) delete process.env.SESSION_TTL;
    else process.env.SESSION_TTL = before;
    resetEnvCache();
  }
});

describe("login limiter buckets", () => {
  const attempt = (address: string, headers: Record<string, string> = {}) =>
    app.request(
      "/api/v1/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ username: "admin", password: "not-the-password" }),
      },
      fromAddress(address),
    );

  async function exhaust(address: string, headers: Record<string, string> = {}) {
    for (let i = 0; i < 3; i++) expect((await attempt(address, headers)).status).toBe(401);
    expect((await attempt(address, headers)).status).toBe(429);
  }

  beforeEach(() => {
    process.env.RATE_LIMIT_ENABLED = "true";
    process.env.RATE_LIMIT_MAX_ATTEMPTS = "3";
    delete process.env.TRUST_PROXY;
    resetEnvCache();
    resetRateLimitsForTesting();
  });

  afterAll(() => {
    process.env.RATE_LIMIT_ENABLED = "false";
    delete process.env.RATE_LIMIT_MAX_ATTEMPTS;
    delete process.env.TRUST_PROXY;
    resetEnvCache();
  });

  test("a client on a public address cannot open new buckets with forwarding headers", async () => {
    await exhaust("198.51.100.8");
    const forged: Record<string, string>[] = [
      { "cf-connecting-ip": "192.0.2.1" },
      { "x-forwarded-for": "192.0.2.2" },
      { "x-real-ip": "192.0.2.3" },
    ];
    for (const headers of forged) {
      expect((await attempt("198.51.100.8", headers)).status).toBe(429);
    }
  });

  test("behind a local proxy, the hop it appended decides, not the client's", async () => {
    // The proxy at 172.18.0.2 appends the real client (203.0.113.7) to
    // whatever X-Forwarded-For the client sent.
    await exhaust("172.18.0.2", { "x-forwarded-for": "1.1.1.1, 203.0.113.7" });
    expect(
      (await attempt("172.18.0.2", { "x-forwarded-for": "9.9.9.9, 203.0.113.7" })).status,
    ).toBe(429);
    // A different client behind the same proxy has its own bucket.
    expect((await attempt("172.18.0.2", { "x-forwarded-for": "203.0.113.8" })).status).toBe(401);
  });

  test("TRUST_PROXY=false ignores X-Forwarded-For even from a local proxy", async () => {
    process.env.TRUST_PROXY = "false";
    resetEnvCache();
    await exhaust("10.0.0.2", { "x-forwarded-for": "203.0.113.7" });
    expect((await attempt("10.0.0.2", { "x-forwarded-for": "203.0.113.9" })).status).toBe(429);
  });

  test("TRUST_PROXY=cloudflare uses CF-Connecting-IP", async () => {
    process.env.TRUST_PROXY = "cloudflare";
    resetEnvCache();
    await exhaust("198.51.100.20", { "cf-connecting-ip": "203.0.113.30" });
    expect((await attempt("198.51.100.20", { "cf-connecting-ip": "203.0.113.31" })).status).toBe(
      401,
    );
  });

  test("TRUST_PROXY=x-real-ip tells visitors apart behind a host with a hop of its own", async () => {
    process.env.TRUST_PROXY = "x-real-ip";
    resetEnvCache();
    // As Railway sends it: the last hop is its own edge server, the same for everybody.
    const visitor = (ip: string) => ({
      "x-real-ip": ip,
      "x-forwarded-for": `${ip}, 198.51.100.178`,
    });
    await exhaust("100.64.0.3", visitor("203.0.113.7"));
    expect((await attempt("100.64.0.4", visitor("203.0.113.7"))).status).toBe(429);
    expect((await attempt("100.64.0.3", visitor("203.0.113.8"))).status).toBe(401);
  });

  test("TRUST_PROXY=x-real-ip does not believe a client on a public address", async () => {
    process.env.TRUST_PROXY = "x-real-ip";
    resetEnvCache();
    await exhaust("198.51.100.8", { "x-real-ip": "203.0.113.7" });
    expect((await attempt("198.51.100.8", { "x-real-ip": "203.0.113.8" })).status).toBe(429);
  });
});

describe("built-in fallbacks are for development and tests only", () => {
  const saved = { ...process.env };

  afterAll(() => {
    for (const key of ["NODE_ENV", "JWT_SECRET", "ADMIN_PASS", "DATABASE_PATH"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetEnvCache();
  });

  test("a missing JWT_SECRET is fatal unless NODE_ENV is development or test", () => {
    delete process.env.JWT_SECRET;
    for (const nodeEnv of [undefined, "production", "staging"]) {
      if (nodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = nodeEnv;
      resetEnvCache();
      expect(() => getEnv()).toThrow(/JWT_SECRET/);
    }
    for (const nodeEnv of ["development", "test"]) {
      process.env.NODE_ENV = nodeEnv;
      resetEnvCache();
      expect(getEnv().JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    }
  });

  test("the first boot refuses the default admin password outside development", async () => {
    // seed() reads the database it is given; point it at a fresh, empty one.
    closeDatabase();
    const firstBoot = "./data/test-session-security-first-boot.db";
    removeDb(firstBoot);
    process.env.DATABASE_PATH = firstBoot;
    process.env.JWT_SECRET = "session-security-secret-at-least-32-chars";
    delete process.env.ADMIN_PASS;
    process.env.NODE_ENV = "production";
    resetEnvCache();
    try {
      initDatabase();
      runMigrations();
      await expect(seed()).rejects.toThrow(/ADMIN_PASS/);
      const users = getDb().query("SELECT COUNT(*) AS n FROM users").get() as { n: number };
      expect(users.n).toBe(0);

      process.env.ADMIN_PASS = "a-real-first-password";
      resetEnvCache();
      await seed();
      const created = getDb().query("SELECT COUNT(*) AS n FROM users").get() as { n: number };
      expect(created.n).toBe(1);
    } finally {
      process.env.NODE_ENV = saved.NODE_ENV ?? "test";
      closeDatabase();
      removeDb(firstBoot);
      process.env.DATABASE_PATH = TEST_DB;
      resetEnvCache();
      initDatabase();
    }
  });
});
