// Owners and the Admin role run Settings and Users. Owners alone keep the
// backups and the owners' own accounts, so an Admin can't take over the
// workspace by promoting themselves or changing an owner's sign-in.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-workspace-admin.db";

let app: Hono;
let ownerId = "";
const token = { owner: "", admin: "", accountant: "" };

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "workspaceadminpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const db = getDb();
  const addUser = (id: string, role: string) =>
    db.run(
      "INSERT INTO users (id, username, email, password_hash, is_admin, is_active, role) VALUES (?, ?, ?, 'x', 0, 1, ?)",
      [id, id, `${id}@example.com`, role],
    );
  addUser("admin-1", "Admin");
  addUser("accountant-1", "Accountant");

  ownerId = (db.query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id;
  token.owner = await signToken({ sub: ownerId, username: "admin", is_admin: true });
  token.admin = await signToken({ sub: "admin-1", username: "admin-1", is_admin: false });
  token.accountant = await signToken({
    sub: "accountant-1",
    username: "accountant-1",
    is_admin: false,
  });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function call(bearer: string, method: string, path: string, body?: unknown) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function expectOwnerOnly(res: Response) {
  expect(res.status).toBe(403);
  expect(((await res.json()) as { code?: string }).code).toBe("OWNER_ONLY");
}

describe("an Admin runs Settings and Users", () => {
  test("reads and saves settings", async () => {
    expect((await call(token.admin, "GET", "/settings")).status).toBe(200);
    const saved = await call(token.admin, "PUT", "/settings", { company_name: "Admin Co" });
    expect(saved.status).toBe(200);
    const row = getDb().query("SELECT value FROM settings WHERE key = 'company_name'").get() as {
      value: string;
    };
    expect(row.value).toBe("Admin Co");
  });

  test("lists users and webhooks, and switches plugins", async () => {
    expect((await call(token.admin, "GET", "/users")).status).toBe(200);
    expect((await call(token.admin, "GET", "/outgoing-webhooks")).status).toBe(200);
    const off = await call(token.admin, "PUT", "/plugins/time-tracker", { enabled: false });
    expect(off.status).toBe(200);
    expect(
      (await call(token.admin, "PUT", "/plugins/time-tracker", { enabled: true })).status,
    ).toBe(200);
  });

  test("adds, changes and removes someone who isn't an owner", async () => {
    const created = await call(token.admin, "POST", "/users", {
      username: "helper",
      password: "helper-password-123",
      role: "Viewer",
    });
    expect(created.status).toBe(201);
    const { id } = ((await created.json()) as { data: { id: string } }).data;

    const updated = await call(token.admin, "PUT", `/users/${id}`, {
      display_name: "Helper",
      role: "Accountant",
      is_admin: 0,
    });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as { data: { role: string } }).data.role).toBe("Accountant");

    expect((await call(token.admin, "DELETE", `/users/${id}`)).status).toBe(200);
  });

  test("the app is told an Admin may remove users", async () => {
    const me = await call(token.admin, "GET", "/auth/me");
    const { access } = ((await me.json()) as { data: { access: Record<string, string[]> } }).data;
    expect(access.users).toEqual(["read", "create", "update", "delete"]);
    expect(access.settings).toEqual(["read", "update"]);
  });
});

describe("owners stay with owners", () => {
  test("an Admin can't make an owner", async () => {
    await expectOwnerOnly(
      await call(token.admin, "POST", "/users", {
        username: "boss",
        password: "boss-password-1234",
        role: "Owner",
      }),
    );
    await expectOwnerOnly(
      await call(token.admin, "POST", "/users", {
        username: "boss",
        password: "boss-password-1234",
        role: "Admin",
        is_admin: 1,
      }),
    );
    expect(getDb().query("SELECT id FROM users WHERE username = 'boss'").get()).toBeNull();
  });

  test("an Admin can't promote themselves", async () => {
    await expectOwnerOnly(
      await call(token.admin, "PUT", "/users/admin-1", { role: "Owner", is_admin: 1 }),
    );
    expect(getDb().query("SELECT role, is_admin FROM users WHERE id = 'admin-1'").get()).toEqual({
      role: "Admin",
      is_admin: 0,
    });
  });

  test("an Admin can't change, sign out or remove an owner", async () => {
    await expectOwnerOnly(
      await call(token.admin, "PUT", `/users/${ownerId}`, { display_name: "X" }),
    );
    await expectOwnerOnly(
      await call(token.admin, "PUT", `/users/${ownerId}`, { password: "taken-over-password" }),
    );
    await expectOwnerOnly(await call(token.admin, "POST", `/users/${ownerId}/invite`));
    await expectOwnerOnly(await call(token.admin, "DELETE", `/users/${ownerId}/device-sessions`));
    await expectOwnerOnly(await call(token.admin, "DELETE", `/users/${ownerId}`));
    expect(getDb().query("SELECT is_active FROM users WHERE id = ?").get(ownerId)).toEqual({
      is_active: 1,
    });
  });

  test("a batch from an Admin skips owners", async () => {
    const res = await call(token.admin, "POST", "/users/batch", {
      ids: [ownerId, "accountant-1"],
      action: "deactivate",
    });
    const { data } = (await res.json()) as {
      data: { succeeded: number; errors: { id: string; reason: string }[] };
    };
    expect(data.succeeded).toBe(1);
    expect(data.errors).toEqual([{ id: ownerId, reason: expect.stringContaining("owner") }]);
    expect(
      (
        await call(token.admin, "POST", "/users/batch", {
          ids: ["accountant-1"],
          action: "activate",
        })
      ).status,
    ).toBe(200);
  });

  test("legacy permission grants and backups are the owners'", async () => {
    await expectOwnerOnly(
      await call(token.admin, "PUT", "/users/accountant-1/permissions", { permissions: [] }),
    );
    expect((await call(token.admin, "GET", "/export/backup")).status).toBe(403);
    expect((await call(token.owner, "GET", "/export/backup")).status).toBe(200);
  });

  test("an owner still makes owners", async () => {
    const res = await call(token.owner, "POST", "/users", {
      username: "coowner",
      password: "co-owner-password-1",
      role: "Owner",
      is_admin: 1,
    });
    expect(res.status).toBe(201);
  });
});

describe("other roles", () => {
  test("an Accountant opens neither Settings nor Users", async () => {
    expect((await call(token.accountant, "GET", "/settings")).status).toBe(403);
    expect((await call(token.accountant, "GET", "/users")).status).toBe(403);
    expect(
      (await call(token.accountant, "PUT", "/plugins/time-tracker", { enabled: false })).status,
    ).toBe(403);
  });

  test("a demoted Admin loses Settings on the next request", async () => {
    const res = await call(token.owner, "PUT", "/users/admin-1", { role: "Accountant" });
    expect(res.status).toBe(200);
    expect((await call(token.admin, "GET", "/settings")).status).toBe(403);
  });
});
