// An overlay can refuse new invoices with setInvoiceGuard. Every way to make or
// issue one asks it, and everything else goes on.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { setInvoiceGuard } from "../services/invoice.service";
import { createRecurring, generateInvoice, getRecurring } from "../services/recurring.service";
import { resetEnvCache } from "../utils/env";
import { HttpError } from "../utils/http-error";

const TEST_DB = "./data/test-invoice-guard.db";
let app: Hono;
let token: string;
let customerId: string;

const texts = {
  en: "Refused",
  de: "Abgelehnt",
  fr: "Refusé",
  es: "Rechazado",
  tr: "Reddedildi",
};
const refuse = () =>
  setInvoiceGuard(() => {
    throw new HttpError(403, texts.en, undefined, undefined, undefined, texts);
  });

async function call(path: string, body?: unknown, language = "de") {
  const res = await app.request(`http://localhost/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Accept-Language": language,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json()) as any) };
}

const items = [{ description: "Service", quantity: 1, unit_price: 100 }];
const draft = async () =>
  (await call("/invoices", { customer_id: customerId, issue_date: "2026-06-01", items })).data;
const invoiceCount = () =>
  (getDb().query("SELECT COUNT(*) AS n FROM invoices").get() as { n: number }).n;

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
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await login.json()) as any).data.token;
  customerId = (await call("/customers", { name: "Guarded GmbH" })).data.id;
});

afterEach(() => setInvoiceGuard(null));

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("setInvoiceGuard", () => {
  test("refuses a new invoice, a copy, a credit note and a merged one", async () => {
    const sent = await draft();
    await call(`/invoices/${sent.id}/mark-sent`, {});
    const [a, b] = [await draft(), await draft()];
    const before = invoiceCount();
    refuse();

    for (const [path, body] of [
      ["/invoices", { customer_id: customerId, issue_date: "2026-06-01", items }],
      [`/invoices/${sent.id}/duplicate`, {}],
      [`/invoices/${sent.id}/credit-note`, {}],
      ["/invoices/consolidate", { customer_id: customerId, invoice_ids: [a.id, b.id] }],
    ] as const) {
      expect(await call(path, body)).toMatchObject({ status: 403, error: texts.de });
    }
    expect(invoiceCount()).toBe(before);
  });

  test("keeps a draft a draft, one by one and in a batch", async () => {
    const { id } = await draft();
    refuse();
    expect((await call(`/invoices/${id}/mark-sent`, {}, "es")).error).toBe(texts.es);
    const batch = await call("/invoices/batch", { ids: [id], action: "mark-sent" }, "fr");
    expect(batch.data).toMatchObject({ succeeded: 0, errors: [{ id, reason: texts.fr }] });
    expect((await call(`/invoices/${id}`)).data).toMatchObject({ status: "draft" });
  });

  test("leaves a quote open when its invoice is refused", async () => {
    const quote = (
      await call("/quotes", { customer_id: customerId, issue_date: "2026-06-01", items })
    ).data;
    refuse();
    expect((await call(`/quotes/${quote.id}/convert`, {})).status).toBe(403);
    expect((await call(`/quotes/${quote.id}`)).data).toMatchObject({
      status: "draft",
      converted_invoice_id: null,
    });
  });

  test("leaves a schedule where it was", async () => {
    const template = await draft();
    const { id } = createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: "2026-04-01",
    } as never);
    refuse();
    const before = invoiceCount();
    expect(generateInvoice(id)).rejects.toThrow(texts.en);
    expect(getRecurring(id)).toMatchObject({ next_run_date: "2026-04-01", total_generated: 0 });
    expect(invoiceCount()).toBe(before);
  });

  test("is told what is made, so it can let credit notes through", async () => {
    const sent = await draft();
    await call(`/invoices/${sent.id}/mark-sent`, {});
    const asked: string[] = [];
    setInvoiceGuard((type) => {
      asked.push(type);
      if (type === "invoice") throw new HttpError(403, texts.en);
    });
    const note = await call(`/invoices/${sent.id}/credit-note`, {});
    expect(note.data).toMatchObject({ type: "credit_note" });
    expect((await call(`/invoices/${note.data.id}/mark-sent`, {})).status).toBe(200);
    expect((await call(`/invoices/${sent.id}/duplicate`, {})).status).toBe(403);
    expect(asked).toEqual(["credit_note", "credit_note", "invoice"]);
  });

  test("lets everything else go on", async () => {
    const sent = await draft();
    await call(`/invoices/${sent.id}/mark-sent`, {});
    refuse();
    expect((await call(`/invoices/${sent.id}`)).status).toBe(200);
    const payment = { amount: 100, payment_date: "2026-06-02" };
    expect((await call(`/invoices/${sent.id}/payments`, payment)).status).toBe(201);
    const quote = { customer_id: customerId, issue_date: "2026-06-01", items };
    expect((await call("/quotes", quote)).status).toBe(201);
  });
});
