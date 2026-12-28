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

  test("is_admin and is_active are 0 or 1, and nothing in between", async () => {
    const accounts = () =>
      getDb().query("SELECT id, role, is_admin, is_active FROM users ORDER BY id").all();
    const before = accounts();

    for (const is_admin of [0.5, 0.0001, 1]) {
      const refused = is_admin === 1 ? 403 : 400;
      for (const id of ["admin-1", "accountant-1"]) {
        expect((await call(token.admin, "PUT", `/users/${id}`, { is_admin })).status).toBe(refused);
      }
      const added = await call(token.admin, "POST", "/users", {
        username: "boss",
        password: "boss-password-1234",
        role: "Viewer",
        is_admin,
      });
      expect(added.status).toBe(refused);
    }
    // Not from an owner either: the number would mean something else to every reader.
    for (const body of [{ is_admin: 0.5 }, { is_active: 0.5 }]) {
      expect((await call(token.owner, "PUT", "/users/accountant-1", body)).status).toBe(400);
      expect((await call(token.admin, "PUT", "/users/accountant-1", body)).status).toBe(400);
    }

    expect(accounts()).toEqual(before);
    // The owner's account and the backup stay out of reach.
    await expectOwnerOnly(
      await call(token.admin, "PUT", `/users/${ownerId}`, { password: "taken-over-password" }),
    );
    expect((await call(token.admin, "GET", "/export/backup")).status).toBe(403);
  });

  test("an account with a number in between counts as an owner's", async () => {
    getDb().run("UPDATE users SET is_admin = 0.5 WHERE id = 'accountant-1'");
    try {
      await expectOwnerOnly(
        await call(token.admin, "PUT", "/users/accountant-1", { display_name: "X" }),
      );
    } finally {
      getDb().run("UPDATE users SET is_admin = 0 WHERE id = 'accountant-1'");
    }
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

  test("a role on its own takes the owner's rights along", async () => {
    const created = await call(token.owner, "POST", "/users", {
      username: "second",
      password: "second-owner-password",
      role: "Owner",
    });
    const { id } = ((await created.json()) as { data: { id: string } }).data;
    const second = await signToken({ sub: id, username: "second", is_admin: true });
    expect((await call(second, "GET", "/export/backup")).status).toBe(200);

    expect((await call(token.owner, "PUT", `/users/${id}`, { role: "Viewer" })).status).toBe(200);
    expect(getDb().query("SELECT role, is_admin FROM users WHERE id = ?").get(id)).toEqual({
      role: "Viewer",
      is_admin: 0,
    });
    expect((await call(second, "GET", "/export/backup")).status).toBe(403);
    expect((await call(second, "GET", "/users")).status).toBe(403);

    // And back, as adding somebody with the role does.
    expect((await call(token.owner, "PUT", `/users/${id}`, { role: "Owner" })).status).toBe(200);
    expect((await call(second, "GET", "/export/backup")).status).toBe(200);
    // Without a role in the body the account stays what it is.
    await call(token.owner, "PUT", `/users/${id}`, { display_name: "Second" });
    expect((await call(second, "GET", "/export/backup")).status).toBe(200);
    expect((await call(token.owner, "DELETE", `/users/${id}`)).status).toBe(200);
  });

  test("a role on its own can't demote the last owner", async () => {
    getDb().run("UPDATE users SET is_active = 0 WHERE is_admin = 1 AND id != ?", [ownerId]);
    const res = await call(token.owner, "PUT", `/users/${ownerId}`, { role: "Viewer" });
    expect(res.status).toBe(400);
    expect(getDb().query("SELECT role, is_admin FROM users WHERE id = ?").get(ownerId)).toEqual({
      role: "Owner",
      is_admin: 1,
    });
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
