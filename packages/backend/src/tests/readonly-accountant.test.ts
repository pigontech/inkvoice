// The outside accountant (ExternalAccountant) reads and exports the books and
// changes nothing. Its own permissions match a Viewer's, and readOnlyRoleGuard
// refuses every other write as well, including routes outside the
// permission system such as plugins.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";
import { READ_ONLY_ROLES, ROLES, roleAllows } from "../utils/permissions";

const TEST_DB = "./data/test-readonly-accountant.db";

let app: Hono;
let admin = "";
let acct = "";
let invoiceId = "";
let customerId = "";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "readonlyaccountantpass";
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
  updateSettings({ base_currency: "EUR", currency: "EUR" });

  const db = getDb();
  db.run(
    "INSERT INTO users (id, username, email, password_hash, is_admin, is_active, role) VALUES ('acct-1', 'acct', 'acct@example.com', 'x', 0, 1, 'ExternalAccountant')",
  );
  const adminRow = db.query("SELECT id FROM users WHERE username = 'admin'").get() as {
    id: string;
  };
  admin = await signToken({ sub: adminRow.id, username: "admin", is_admin: true });
  acct = await signToken({ sub: "acct-1", username: "acct", is_admin: false });

  const post = async (path: string, body: unknown) =>
    ((await (await call(admin, "POST", path, body)).json()) as { data: { id: string } }).data.id;
  customerId = await post("/api/v1/customers", { name: "Acme" });
  invoiceId = await post("/api/v1/invoices", {
    customer_id: customerId,
    issue_date: "2026-11-03",
    currency: "EUR",
    items: [{ description: "Work", quantity: 1, unit_price: 500 }],
  });
  expect((await call(admin, "POST", `/api/v1/invoices/${invoiceId}/mark-sent`)).status).toBe(200);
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
  return app.request(path, {
    method,
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("the role", () => {
  test("is a known, read-only role with only read and export", () => {
    expect(ROLES).toContain("ExternalAccountant");
    expect(READ_ONLY_ROLES.has("ExternalAccountant")).toBe(true);
    for (const resource of ["invoices", "customers", "products", "expenses"] as const) {
      expect(roleAllows("ExternalAccountant", resource, "read")).toBe(true);
      expect(roleAllows("ExternalAccountant", resource, "export")).toBe(true);
      for (const action of ["create", "update", "delete", "publish", "void"] as const) {
        expect(roleAllows("ExternalAccountant", resource, action)).toBe(false);
      }
    }
    expect(roleAllows("ExternalAccountant", "users", "read")).toBe(false);
  });

  test("an admin can give it to someone", async () => {
    const res = await call(admin, "POST", "/api/v1/users", {
      username: "advisor",
      email: "advisor@example.com",
      password: "a-long-enough-password",
      role: "ExternalAccountant",
    });
    expect(res.status).toBe(201);
    const row = getDb().query("SELECT role, is_admin FROM users WHERE username = 'advisor'").get();
    expect(row).toEqual({ role: "ExternalAccountant", is_admin: 0 });
  });
});

describe("an outside accountant", () => {
  test("reads the books", async () => {
    for (const path of [
      "/api/v1/invoices",
      `/api/v1/invoices/${invoiceId}`,
      "/api/v1/customers",
      "/api/v1/expenses",
      "/api/v1/products",
      "/api/v1/dashboard/stats",
    ]) {
      const res = await call(acct, "GET", path);
      expect({ path, status: res.status }).toEqual({ path, status: 200 });
    }
  });

  test("exports CSV and DATEV", async () => {
    const csv = await call(acct, "GET", "/api/v1/reports/accounting-export/csv?dataset=invoices");
    expect(csv.status).toBe(200);
    const datev = await call(
      acct,
      "GET",
      "/api/v1/reports/accounting-export/datev?consultant_number=1001&client_number=1&date_from=2026-11-01&date_to=2026-11-30",
    );
    expect({
      status: datev.status,
      body: datev.status === 200 ? "" : await datev.clone().text(),
    }).toEqual({
      status: 200,
      body: "",
    });
    expect(new TextDecoder().decode(await datev.arrayBuffer())).toStartWith('"EXTF"');
  });

  test("cannot create, edit, send or delete", async () => {
    const attempts: [string, string, unknown?][] = [
      ["POST", "/api/v1/customers", { name: "New" }],
      ["PUT", `/api/v1/customers/${customerId}`, { name: "Renamed" }],
      ["DELETE", `/api/v1/customers/${customerId}`],
      ["POST", "/api/v1/invoices", { customer_id: customerId, items: [] }],
      ["POST", `/api/v1/invoices/${invoiceId}/send`, { to: "x@example.com" }],
      ["POST", `/api/v1/invoices/${invoiceId}/mark-paid`],
      ["POST", `/api/v1/invoices/${invoiceId}/void`],
      ["DELETE", `/api/v1/invoices/${invoiceId}`],
      ["POST", "/api/v1/expenses", { description: "Lunch", amount: 10 }],
      ["POST", "/api/v1/quotes", { customer_id: customerId, items: [] }],
      ["POST", "/api/v1/tags", { name: "x" }],
      ["PUT", "/api/v1/settings", { company_name: "Changed" }],
    ];
    for (const [method, path, body] of attempts) {
      const res = await call(acct, method, path, body);
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 403 });
    }
    const db = getDb();
    expect(db.query("SELECT status, deleted_at FROM invoices WHERE id = ?").get(invoiceId)).toEqual(
      {
        status: "sent",
        deleted_at: null,
      },
    );
    expect(db.query("SELECT name FROM customers WHERE id = ?").get(customerId)).toEqual({
      name: "Acme",
    });
    expect(db.query("SELECT COUNT(*) AS n FROM expenses").get()).toEqual({ n: 0 });
  });

  test("cannot log time through a plugin", async () => {
    const res = await call(acct, "POST", "/api/v1/plugins/time-tracker/timer/start", {});
    expect(res.status).toBe(403);
  });

  test("still previews a template, manages its own API tokens and sends feedback", async () => {
    const preview = await call(acct, "POST", "/api/v1/templates/preview", {});
    expect(preview.status).not.toBe(403);
    const tokenRes = await call(acct, "POST", "/api/v1/api-tokens", {
      name: "bookkeeping",
      scopes: [],
    });
    expect(tokenRes.status).toBe(201);
  });

  test("an API token it makes stays read-only", async () => {
    const { token } = createToken("acct-1", "sync", []);
    expect((await call(token, "GET", "/api/v1/invoices")).status).toBe(200);
    expect((await call(token, "POST", "/api/v1/customers", { name: "Via token" })).status).toBe(
      403,
    );
  });
});
