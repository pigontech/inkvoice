import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-user-delete.db";
let app: Hono;
let token: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass1234";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = (await login("admin", "testpass1234")).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const ext of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${ext}`);
    } catch {}
  }
});

async function login(username: string, password: string) {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return (await res.json()) as { data: { token: string } };
}

test("a user who signed in can be deleted, and the activity log keeps their name", async () => {
  const created = await app.request("/api/v1/users", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ username: "leaver", password: "leaverpassword1", role: "Viewer" }),
  });
  const { data } = (await created.json()) as { data: { id: string } };
  // Signing in writes to the activity log.
  await login("leaver", "leaverpassword1");

  const res = await app.request(`/api/v1/users/${data.id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  expect(getDb().query("SELECT id FROM users WHERE id = ?").get(data.id)).toBeNull();
  const rows = getDb()
    .query("SELECT user_id, user_name FROM activity_log WHERE action = 'login' AND user_name = ?")
    .all("leaver") as { user_id: string | null }[];
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((r) => r.user_id === null)).toBe(true);
});
