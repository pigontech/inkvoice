import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { setFallbackMailSender } from "../services/email.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-activity-logging.db";
let app: Hono;
let adminToken: string;

async function login(username: string, password: string): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return ((await res.json()) as { data: { token: string } }).data.token;
}

function authedJson(method: string, path: string, body?: unknown, token = adminToken) {
  return app.request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** The entries of one document, oldest first, as the API gives them. */
async function documentLog(type: string, id: string) {
  const res = await authedJson("GET", `/api/v1/activity/resource/${type}/${id}`);
  const { data } = (await res.json()) as {
    data: { action: string; user_name: string | null; metadata: string }[];
  };
  return data.reverse().map((e) => ({ ...e, metadata: JSON.parse(e.metadata) }));
}

async function newInvoice(extra: Record<string, unknown> = {}) {
  const customer = await authedJson("POST", "/api/v1/customers", { name: "Invoice Log Co" });
  const body = {
    customer_id: ((await customer.json()) as { data: { id: string } }).data.id,
    issue_date: "2026-06-07",
    items: [{ description: "Consulting", quantity: 1, unit_price: 100 }],
    ...extra,
  };
  const res = await authedJson("POST", "/api/v1/invoices", body);
  expect(res.status).toBe(201);
  const { id } = ((await res.json()) as { data: { id: string } }).data;
  return { id, body, path: `/api/v1/invoices/${id}` };
}

/** Makes every entry so far older, so that the order in the log is certain. */
const later = (minutes = 1) =>
  getDb().run("UPDATE activity_log SET created_at = datetime(created_at, ?)", [
    `-${minutes} minutes`,
  ]);

function activityRows(resourceType: string): Array<{ action: string; metadata: string | null }> {
  return getDb()
    .query("SELECT action, metadata FROM activity_log WHERE resource_type = ? ORDER BY rowid")
    .all(resourceType) as Array<{ action: string; metadata: string | null }>;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "activitylogtestpass";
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
  adminToken = await login("admin", "activitylogtestpass");
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

describe("activity logging for customers, products, quotes", () => {
  test("customer create/update/delete are logged with the customer name", async () => {
    const created = await authedJson("POST", "/api/v1/customers", { name: "Log Test Co" });
    expect(created.status).toBe(201);
    const customerId = ((await created.json()) as { data: { id: string } }).data.id;

    const updated = await authedJson("PUT", `/api/v1/customers/${customerId}`, {
      name: "Log Test Co (renamed)",
    });
    expect(updated.status).toBe(200);

    const deleted = await authedJson("DELETE", `/api/v1/customers/${customerId}`);
    expect(deleted.status).toBe(200);

    const rows = activityRows("customer");
    expect(rows.map((r) => r.action)).toEqual(["created", "updated", "deleted"]);
    expect(rows[0].metadata).toContain("Log Test Co");
    // The delete entry preserves the (renamed) customer name for the log.
    expect(rows[2].metadata).toContain("renamed");
  });

  test("product create/update/delete are logged with the product name", async () => {
    const created = await authedJson("POST", "/api/v1/products", {
      name: "Log Widget",
      unit_price: 10,
    });
    expect(created.status).toBe(201);
    const productId = ((await created.json()) as { data: { id: string } }).data.id;

    await authedJson("PUT", `/api/v1/products/${productId}`, {
      name: "Log Widget v2",
      unit_price: 12,
    });
    await authedJson("DELETE", `/api/v1/products/${productId}`);

    const rows = activityRows("product");
    expect(rows.map((r) => r.action)).toEqual(["created", "updated", "deleted"]);
    expect(rows[0].metadata).toContain("Log Widget");
  });

  test("quote create/publish/accept/convert/delete are logged with the quote number", async () => {
    const customer = await authedJson("POST", "/api/v1/customers", { name: "Quote Log Co" });
    const customerId = ((await customer.json()) as { data: { id: string } }).data.id;

    const created = await authedJson("POST", "/api/v1/quotes", {
      customer_id: customerId,
      issue_date: "2026-06-07",
      items: [{ description: "Consulting", quantity: 1, unit_price: 100 }],
    });
    expect(created.status).toBe(201);
    const quote = ((await created.json()) as { data: { id: string; quote_number: string } }).data;

    expect((await authedJson("POST", `/api/v1/quotes/${quote.id}/publish`)).status).toBe(200);
    expect((await authedJson("POST", `/api/v1/quotes/${quote.id}/accept`)).status).toBe(200);
    expect((await authedJson("POST", `/api/v1/quotes/${quote.id}/convert`)).status).toBe(201);

    const actions = activityRows("quote").map((r) => r.action);
    expect(actions).toEqual(["created", "published", "accepted", "converted"]);
    const rows = activityRows("quote");
    expect(rows[0].metadata).toContain(quote.quote_number);
  });
});

describe("activity logging for invoices, settings and e-invoices", () => {
  test("who edited an invoice, moved it to the trash, took it back and deleted it", async () => {
    const { id, body, path } = await newInvoice();
    later();
    expect((await authedJson("PUT", path, { ...body, notes: "Edited" })).status).toBe(200);
    later();
    expect((await authedJson("DELETE", path)).status).toBe(200);
    later();
    expect((await authedJson("POST", `${path}/restore`)).status).toBe(200);
    later();
    expect(
      (await authedJson("POST", "/api/v1/invoices/batch", { ids: [id], action: "delete" })).status,
    ).toBe(200);
    later();
    expect((await authedJson("DELETE", `${path}/permanent`)).status).toBe(200);

    const log = await documentLog("invoice", id);
    expect(log.map((e) => e.action)).toEqual([
      "created",
      "updated",
      "trashed",
      "restored",
      "trashed",
      "deleted",
    ]);
    for (const entry of log) {
      expect(entry.user_name).toBe("admin");
      expect(entry.metadata.invoice_number).toMatch(/^DRAFT-/);
    }
  });

  test("who marked an invoice as sent, voided or duplicated it, one or several", async () => {
    const [one, two] = [await newInvoice(), await newInvoice()];
    later();
    await authedJson("POST", `${one.path}/mark-sent`);
    await authedJson("POST", "/api/v1/invoices/batch", { action: "mark-sent", ids: [two.id] });
    later();
    await authedJson("POST", `${one.path}/void`);
    await authedJson("POST", "/api/v1/invoices/batch", { action: "void", ids: [two.id] });
    for (const { id, path } of [one, two]) {
      const { data } = (await (await authedJson("GET", path)).json()) as any;
      const log = (await documentLog("invoice", id)).slice(1);
      expect(log.map((e) => [e.action, e.user_name, e.metadata.invoice_number])).toEqual([
        ["sent", "admin", data.invoice_number],
        ["voided", "admin", data.invoice_number],
      ]);
    }

    const quote = await authedJson("POST", `${one.path}/duplicate-as-quote`);
    const { id: quoteId } = ((await quote.json()) as any).data;
    for (const [type, path, from] of [
      ["invoice", `${one.path}/duplicate`, one.id],
      ["quote", `/api/v1/quotes/${quoteId}/duplicate`, quoteId],
    ]) {
      const { id } = ((await (await authedJson("POST", path)).json()) as any).data;
      expect(await documentLog(type, id)).toMatchObject([
        { action: "created", user_name: "admin", metadata: { duplicated_from: from } },
      ]);
    }
    expect(await documentLog("quote", quoteId)).toMatchObject([
      { action: "created", user_name: "admin", metadata: { duplicated_from: one.id } },
    ]);
  });

  test("the trash emptied in one go names who did it for each invoice", async () => {
    const one = await newInvoice();
    const two = await newInvoice();
    const ids = [one.id, two.id];
    await authedJson("POST", "/api/v1/invoices/batch", { ids, action: "delete" });
    later();
    await authedJson("POST", "/api/v1/invoices/trash/batch", { ids, action: "permanent-delete" });
    for (const id of ids) {
      const last = (await documentLog("invoice", id)).at(-1);
      expect(last).toMatchObject({ action: "deleted", user_name: "admin" });
    }
  });

  test("a person's edits in a row are one entry, until an hour has passed", async () => {
    const { id, body, path } = await newInvoice();
    later();
    for (const notes of ["A", "AB", "ABC"]) await authedJson("PUT", path, { ...body, notes });
    const actions = async () => (await documentLog("invoice", id)).map((e) => e.action);
    expect(await actions()).toEqual(["created", "updated"]);
    later(61);
    await authedJson("PUT", path, { ...body, notes: "ABCD" });
    expect(await actions()).toEqual(["created", "updated", "updated"]);
  });

  test("a session with a name of its own is logged under that name, next to the account's own entries", async () => {
    const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    };
    const helper = await signToken({ sub: admin.id, username: "Helper", is_admin: true });
    const { id, body, path } = await newInvoice();
    for (const [notes, token] of [
      ["Mine", adminToken],
      ["Changed by the helper", helper],
      ["Changed again", helper],
      ["Mine again", adminToken],
    ]) {
      later();
      expect((await authedJson("PUT", path, { ...body, notes }, token)).status).toBe(200);
    }
    expect((await documentLog("invoice", id)).map((e) => [e.action, e.user_name])).toEqual([
      ["created", "admin"],
      ["updated", "admin"],
      ["updated", "Helper"],
      ["updated", "admin"],
    ]);

    const user = await authedJson("POST", "/api/v1/users", {
      username: "colleague",
      password: "colleaguepass123",
    });
    expect(user.status).toBe(201);
    const colleague = ((await user.json()) as { data: { id: string } }).data.id;
    const permissions = [{ resource: "invoices", action: "read" }];
    const saved = await authedJson(
      "PUT",
      `/api/v1/users/${colleague}/permissions`,
      { permissions },
      helper,
    );
    expect(saved.status).toBe(200);
    expect((await documentLog("user", colleague)).at(-1)).toMatchObject({
      action: "update_permissions",
      user_name: "Helper",
    });
  });

  test("an overdue invoice emailed again, which changes nothing else", async () => {
    const { id, path } = await newInvoice({ due_date: "2026-06-21" });
    await authedJson("POST", `${path}/mark-sent`);
    await authedJson("POST", `${path}/publish`);
    await authedJson("POST", `${path}/payments`, { amount: 40, method: "cash" });
    const db = getDb();
    db.run("UPDATE invoices SET status = 'overdue' WHERE id = ?", [id]);
    db.run(
      `INSERT INTO reminder_rules (id, name, days_offset, type, email_subject, email_body, is_active)
       VALUES ('two', 'Two days late', 2, 'after_due', 'Late', 'Please pay', 1)`,
    );
    db.run("INSERT INTO reminder_log (invoice_id, rule_id) VALUES (?, 'two')", [id]);
    later();
    const stored = () => [
      db.query("SELECT * FROM invoices WHERE id = ?").get(id),
      db.query("SELECT * FROM reminder_log WHERE invoice_id = ?").all(id),
      db.query("SELECT * FROM payments WHERE invoice_id = ?").all(id),
    ];
    const before = stored();
    const sent: string[] = [];
    setFallbackMailSender({
      isAvailable: async () => true,
      send: async ({ to }) => {
        sent.push(to);
        return { success: true };
      },
    });
    try {
      const res = await authedJson("POST", `${path}/send`, { to: "billing@log.test" });
      expect(res.status).toBe(200);
    } finally {
      setFallbackMailSender(null);
    }
    expect(sent).toEqual(["billing@log.test"]);
    expect(stored()).toEqual(before);
    expect((await documentLog("invoice", id)).at(-1)).toMatchObject({
      action: "sent",
      user_name: "admin",
    });
  });

  test("a new credit note", async () => {
    const { path } = await newInvoice();
    await authedJson("POST", `${path}/mark-sent`);
    const res = await authedJson("POST", `${path}/credit-note`);
    expect(res.status).toBe(201);
    const note = ((await res.json()) as { data: { id: string; invoice_number: string } }).data;
    const log = await documentLog("invoice", note.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      action: "create_credit_note",
      user_name: "admin",
      metadata: { invoice_number: note.invoice_number },
    });
  });

  test("changed settings, one entry per save, with their names and never their values", async () => {
    getDb().run("DELETE FROM activity_log WHERE resource_type = 'settings'");
    const read = await authedJson("GET", "/api/v1/settings");
    const settings = ((await read.json()) as { data: Record<string, string> }).data;
    // The Settings page sends back everything it has read.
    const save = (change: Record<string, string>) =>
      authedJson("PUT", "/api/v1/settings", { ...settings, ...change });

    expect((await save({})).status).toBe(200);
    expect(activityRows("settings")).toEqual([]);

    const iban = "DE89370400440532013000";
    const change = { company_iban: iban, company_name: "Secret Co", invoice_number_next: "77" };
    expect((await save(change)).status).toBe(200);
    const rows = activityRows("settings");
    expect(rows.map((r) => r.action)).toEqual(["changed"]);
    expect(JSON.parse(rows[0].metadata!).changed.sort()).toEqual([
      "company_iban",
      "company_name",
      "invoice_number_next",
    ]);
    for (const value of [iban, "Secret Co", "77"]) expect(rows[0].metadata).not.toContain(value);

    // The end of the first setup is nothing somebody changed.
    await authedJson("PUT", "/api/v1/settings", { onboarding_completed: "true" });
    // Nor is the question that a skipped setup leaves for the first invoice.
    await authedJson("PUT", "/api/v1/settings", { ask_company_country: "true" });
    expect(activityRows("settings")).toHaveLength(1);
    const saved = await authedJson("GET", "/api/v1/settings");
    expect((await saved.json()).data.ask_company_country).toBe("true");
  });

  test("an uploaded logo is a changed setting", async () => {
    getDb().run("DELETE FROM activity_log WHERE resource_type = 'settings'");
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const form = new FormData();
    form.append("logo", new File([png], "logo.png", { type: "image/png" }));
    const res = await app.request("/api/v1/settings/logo", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(res.status).toBe(200);
    expect(activityRows("settings")).toEqual([
      { action: "changed", metadata: '{"changed":["company_logo"]}' },
    ]);
  });

  test("an e-invoice names the person who made or received it", async () => {
    const { id, path } = await newInvoice();
    await authedJson("POST", `${path}/mark-sent`);
    const sent = (
      (await (await authedJson("GET", path)).json()) as { data: { invoice_number: string } }
    ).data;
    expect((await authedJson("POST", `${path}/einvoice/emit`)).status).toBe(200);
    expect(await documentLog("einvoice", id)).toMatchObject([
      { action: "create", user_name: "admin", metadata: { invoice_number: sent.invoice_number } },
    ]);

    const form = new FormData();
    form.append("file", new File(["<Invoice/>"], "in.xml", { type: "application/xml" }));
    const res = await app.request("/api/v1/einvoices/inbox/import", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    expect(res.status).toBe(201);
    const inboxId = ((await res.json()) as { data: { id: string } }).data.id;
    await authedJson("POST", `/api/v1/einvoices/inbox/${inboxId}/link`, { customer_id: null });
    const received = await documentLog("einvoice_inbox", inboxId);
    expect(received.map((e) => e.user_name)).toEqual(["admin", "admin"]);
  });
});
