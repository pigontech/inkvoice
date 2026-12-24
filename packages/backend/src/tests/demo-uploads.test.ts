import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { setPluginEnabled } from "../plugins/settings";
import { getSetting } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

// Every visitor of a demo signs in with the same account, so what one of them
// uploads would be on the pages of all the others.

const TEST_DB = "./data/test-demo-uploads.db";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
let app: Hono;
let token: string;
let expenseId: string;
// Other test files leave a password of their own behind.
const ownAdmin = { ADMIN_USER: process.env.ADMIN_USER, ADMIN_PASS: process.env.ADMIN_PASS };

function removeDb(): void {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

function setDemoMode(on: boolean): void {
  if (on) process.env.DEMO_MODE = "true";
  else delete process.env.DEMO_MODE;
  resetEnvCache();
}

function upload(path: string, field: string, name = "picture.png"): Promise<Response> {
  const form = new FormData();
  form.set(field, new File([PNG], name));
  return Promise.resolve(
    app.request(`/api/v1${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }),
  );
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  delete process.env.ADMIN_USER;
  delete process.env.ADMIN_PASS;
  setDemoMode(true);
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "demo", password: "demo" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
  expenseId = (
    getDb()
      .query(
        "INSERT INTO expenses (description, amount, expense_date) VALUES ('Train', 40, '2026-12-01') RETURNING id",
      )
      .get() as { id: string }
  ).id;
});

afterAll(() => {
  for (const [name, value] of Object.entries(ownAdmin)) if (value) process.env[name] = value;
  setDemoMode(false);
  closeDatabase();
  removeDb();
});

const uploads = (): [string, string, string?][] => [
  [`/expenses/${expenseId}/receipt`, "file"],
  ["/settings/logo", "logo"],
  ["/settings/watermark", "watermark"],
  ["/einvoices/inbox/import", "file", "invoice.xml"],
  ["/invoices/import/backup", "file", "backup.zip"],
  ["/export/restore", "backup", "invoice.db"],
];

test("the demo takes no picture, document or database from a visitor", async () => {
  for (const [path, field, name] of uploads()) {
    const res = await upload(path, field, name);
    expect([path, res.status]).toEqual([path, 403]);
    expect((await res.json()) as object).toMatchObject({ code: "DEMO_UPLOADS_OFF" });
  }
});

test("nor anything else to import, on any route there is", async () => {
  const imports = app.routes.flatMap(({ method, path }) =>
    method === "POST" && /\/import(\/backup)?$/.test(path) ? [path] : [],
  );
  const paths = [...new Set(imports)].sort();
  expect(paths).toEqual([
    "/api/v1/customers/import",
    "/api/v1/einvoices/inbox/import",
    "/api/v1/expenses/import",
    "/api/v1/invoices/import",
    "/api/v1/invoices/import/backup",
    "/api/v1/plugins/camt-import/import",
    "/api/v1/plugins/time-tracker/import",
    "/api/v1/products/import",
  ]);
  setPluginEnabled("camt-import", true);
  setPluginEnabled("time-tracker", true);
  const rows = { csv: "name,email\nAnn,ann@example.com", mapping: { "0": "name", "1": "email" } };
  const post = (path: string, more = {}) =>
    app.request(path, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...rows, ...more }),
    });
  for (const path of paths) {
    const res = await post(path);
    expect([path, res.status]).toEqual([path, 403]);
    expect((await res.json()) as object).toMatchObject({ code: "DEMO_UPLOADS_OFF" });
  }
  // A dry run is what the import window shows before it saves anything.
  expect((await post("/api/v1/customers/import", { dry_run: true })).status).toBe(200);
  expect(getDb().query("SELECT 1 FROM customers WHERE email = 'ann@example.com'").get()).toBeNull();
  setDemoMode(false);
  try {
    expect((await post("/api/v1/customers/import")).status).toBe(200);
  } finally {
    setDemoMode(true);
  }
});

test("a logo can't come in with the other settings either", async () => {
  const put = (body: object) =>
    app.request("/api/v1/settings", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const logo = `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`;
  expect((await put({ company_logo: logo })).status).toBe(403);
  expect(getSetting("company_logo") || "").toBe("");
  expect((await put({ company_name: "Demo Ltd", company_logo: "" })).status).toBe(200);
});

test("an app of one's own takes them", async () => {
  setDemoMode(false);
  try {
    expect((await upload(`/expenses/${expenseId}/receipt`, "file")).status).toBe(201);
    expect((await upload("/settings/logo", "logo")).status).toBe(200);
  } finally {
    setDemoMode(true);
  }
});
