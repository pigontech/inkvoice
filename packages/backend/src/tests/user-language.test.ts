// The interface language belongs to the user's account (#83): every role picks
// their own, and it comes back with the next sign-in on any device.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";
import { hashPassword } from "../utils/password";

const TEST_DB = "./data/test-user-language.db";
const PASSWORD = "testpass123456";
const ROLES = ["Owner", "Admin", "Accountant", "Viewer", "ExternalAccountant"];
let app: Hono;

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "root";
  process.env.ADMIN_PASS = PASSWORD;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.DEMO_MODE;
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const hash = await hashPassword(PASSWORD);
  for (const role of ROLES) {
    getDb().run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES (?, ?, ?, ?, 1, ?)",
      [`user-${role}`, role.toLowerCase(), hash, role === "Owner" ? 1 : 0, role],
    );
  }
});

beforeEach(() => {
  getDb().run("UPDATE users SET language = NULL");
});

afterAll(() => {
  delete process.env.DEMO_MODE;
  resetEnvCache();
  closeDatabase();
  removeDb();
});

const session = (role: string, extra: object = {}) =>
  signToken({
    sub: `user-${role}`,
    username: role.toLowerCase(),
    is_admin: role === "Owner",
    ...extra,
  });

const put = (token: string | null, body: unknown) =>
  app.request("/api/v1/auth/me", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

const stored = (role: string) =>
  (
    getDb().query("SELECT language FROM users WHERE id = ?").get(`user-${role}`) as {
      language: string | null;
    }
  ).language;

describe("PUT /auth/me", () => {
  test("every role picks its own language, and nobody else's changes", async () => {
    for (const role of ROLES) {
      const res = await put(await session(role), { language: "de" });
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).data.language).toBe("de");
    }
    await put(await session("Viewer"), { language: "fr" });
    expect(stored("Viewer")).toBe("fr");
    expect(stored("Accountant")).toBe("de");
  });

  test("the next sign-in and GET /auth/me bring it back", async () => {
    await put(await session("Accountant"), { language: "tr" });
    const login = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "accountant", password: PASSWORD }),
    });
    const { data } = (await login.json()) as any;
    expect(data.user.language).toBe("tr");
    const me = await app.request("/api/v1/auth/me", {
      headers: { Authorization: `Bearer ${data.token}` },
    });
    expect(((await me.json()) as any).data.language).toBe("tr");
  });

  test("an account has no language until one is picked, and null forgets it", async () => {
    expect(stored("Admin")).toBeNull();
    await put(await session("Admin"), { language: "es" });
    await put(await session("Admin"), { language: null });
    expect(stored("Admin")).toBeNull();
  });

  test("refuses a language the interface doesn't have, and touches nothing else", async () => {
    for (const body of [{ language: "xx" }, { language: "" }, {}]) {
      expect((await put(await session("Viewer"), body)).status).toBe(400);
    }
    await put(await session("Viewer"), { language: "de", is_admin: 1, role: "Owner" });
    const row = getDb()
      .query("SELECT role, is_admin FROM users WHERE id = 'user-Viewer'")
      .get() as { role: string; is_admin: number };
    expect(row).toEqual({ role: "Viewer", is_admin: 0 });
  });

  test("needs a sign-in, and an API token is not one", async () => {
    expect((await put(null, { language: "de" })).status).toBe(401);
    const { token } = createToken("user-Owner", "t", []);
    expect((await put(token, { language: "de" })).status).toBe(403);
    expect(stored("Owner")).toBeNull();
  });

  test("support looking into an account leaves its language as it is", async () => {
    const token = await session("Owner", { impersonator_id: "ops" });
    expect((await put(token, { language: "de" })).status).toBe(200);
    expect(stored("Owner")).toBeNull();
  });

  test("the shared account of a demo keeps none", async () => {
    process.env.DEMO_MODE = "true";
    resetEnvCache();
    expect((await put(await session("Owner"), { language: "tr" })).status).toBe(200);
    expect(stored("Owner")).toBeNull();
    delete process.env.DEMO_MODE;
    resetEnvCache();
  });
});
