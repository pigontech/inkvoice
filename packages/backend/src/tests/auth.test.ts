import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetEnvCache } from "../utils/env";
import { signToken, verifyToken } from "../utils/jwt";
import { hashPassword } from "../utils/password";

const TEST_DB = "./data/test-auth.db";
let app: Hono;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
});

afterAll(() => {
  closeDatabase();
  try {
    unlinkSync(TEST_DB);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-wal`);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-shm`);
  } catch {}
});

describe("JWT", () => {
  test("sign and verify token", async () => {
    const token = await signToken({ sub: "test-id", username: "admin", is_admin: true });
    expect(token).toBeDefined();
    const payload = await verifyToken(token);
    expect(payload.sub).toBe("test-id");
    expect(payload.username).toBe("admin");
  });
});

describe("Auth", () => {
  test("POST /api/v1/auth/login with valid credentials", async () => {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "testpass123" }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.success).toBe(true);
    expect(data.data.token).toBeDefined();
    expect(data.data.user.username).toBe("admin");
    expect(data.data.user.is_admin).toBe(true);
  });

  test("POST /api/v1/auth/login with invalid credentials", async () => {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    expect(res.status).toBe(401);
  });

  test("POST /api/v1/auth/login with missing fields returns 400", async () => {
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "" }),
    });
    expect(res.status).toBe(400);
  });

  test("GET /api/v1/auth/me without token returns 401", async () => {
    const res = await app.request("/api/v1/auth/me");
    expect(res.status).toBe(401);
  });

  test("GET /api/v1/auth/me with valid token", async () => {
    // Login first
    const loginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "testpass123" }),
    });
    const loginData = (await loginRes.json()) as any;
    const token = loginData.data.token;

    // Try /me
    const req = new Request("http://localhost/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const res = await app.request(req);
    const data = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(data.success).toBe(true);
    expect(data.data.username).toBe("admin");
  });

  test("GET /api/v1/auth/me with invalid token returns 401", async () => {
    const req = new Request("http://localhost/api/v1/auth/me", {
      headers: { Authorization: "Bearer invalidtoken" },
    });
    const res = await app.request(req);
    expect(res.status).toBe(401);
  });

  test("GET /health returns ok", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data.status).toBe("ok");
  });

  test("Security headers present", async () => {
    const res = await app.request("/health");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("signing in with an email address", () => {
  const signIn = async (username: string, password: string, path = "/api/v1/auth/login") => {
    const res = await app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, device: { name: "Phone", platform: "ios" } }),
    });
    const body = (await res.json()) as { data?: { user: { username: string } } };
    return body.data?.user.username ?? res.status;
  };
  const addUser = async (username: string, email: string | null, active = 1) =>
    getDb().run(
      "INSERT INTO users (username, email, password_hash, is_active) VALUES (?, ?, ?, ?)",
      [username, email, await hashPassword(`${username}-password`), active],
    );

  test("works for one user with that address, in any case", async () => {
    await addUser("sam", "sam@example.com");
    expect(await signIn("sam", "sam-password")).toBe("sam");
    expect(await signIn("sam@example.com", "sam-password")).toBe("sam");
    expect(await signIn(" Sam@Example.com ", "sam-password")).toBe("sam");
    expect(await signIn("sam@example.com", "sam-password", "/api/v1/auth/device-sessions")).toBe(
      "sam",
    );
    expect(await signIn("sam@example.com", "wrong")).toBe(401);
  });

  test("a username that is an address comes before another user's address", async () => {
    await addUser("office@example.com", "someone@example.com");
    await addUser("kim", "office@example.com");
    expect(await signIn("office@example.com", "office@example.com-password")).toBe(
      "office@example.com",
    );
    expect(await signIn("office@example.com", "kim-password")).toBe(401);
  });

  test("an address of several users belongs to nobody, one of an inactive user doesn't count", async () => {
    await addUser("ali", "team@example.com");
    await addUser("old", "team@example.com", 0);
    expect(await signIn("team@example.com", "ali-password")).toBe("ali");
    expect(await signIn("team@example.com", "old-password")).toBe(401);
    await addUser("eda", "team@example.com");
    expect(await signIn("team@example.com", "ali-password")).toBe(401);
    expect(await signIn("team@example.com", "eda-password")).toBe(401);
    expect(await signIn("ali", "ali-password")).toBe("ali");
  });
});
