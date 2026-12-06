import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createInvoice, getInvoice } from "../services/invoice.service";
import { buildQuoteContext } from "../services/pdf.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  createQuoteFromInvoice,
  deleteQuote,
  duplicateQuote,
  getQuote,
  listQuotes,
  updateQuote,
} from "../services/quote.service";
import { resetEnvCache } from "../utils/env";

// Quotes take the options invoices have: tax-inclusive prices, their own
// number, tags and a service date, and pass them on when converted.

const TEST_DB = "./data/test-quote-options.db";
let customerId = "";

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
  customerId = createCustomer({ name: "Kunde GmbH" }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

function base() {
  return {
    customer_id: customerId,
    issue_date: "2026-11-07",
    items: [{ description: "Beratung", quantity: 1, unit_price: 119, tax_rate: 19 }],
  };
}

async function client() {
  const app = createApp();
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  const token = ((await login.json()) as any).data.token;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  return (method: string, path: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe("quote options", () => {
  test("tax-inclusive prices are stored net and the total is what was entered", () => {
    const q = createQuote({ ...base(), prices_include_tax: true });
    expect(q.prices_include_tax).toBe(1);
    expect(q.total).toBe(119);
    expect(q.subtotal).toBe(100);
    expect(q.tax_total).toBe(19);
    expect(q.items[0].unit_price).toBe(100);

    const net = createQuote(base());
    expect(net.prices_include_tax).toBe(0);
    expect(net.total).toBe(141.61);
  });

  test("service date: stored, kept by an update without it, replaced by one with it", () => {
    const q = createQuote({ ...base(), service_date: "2026-10-31" });
    expect(q.service_date).toBe("2026-10-31");

    const kept = updateQuote(q.id, { ...base(), notes: "edited" })!;
    expect(kept.service_date).toBe("2026-10-31");

    const period = updateQuote(q.id, {
      ...base(),
      service_period_start: "2026-10-01",
      service_period_end: "2026-10-31",
    })!;
    expect(period.service_date).toBeNull();
    expect(period.service_period_start).toBe("2026-10-01");
    expect(buildQuoteContext(q.id)!.service_period?.start).toBeTruthy();
  });

  test("tags on create, update, get and the list filter", () => {
    const q = createQuote({ ...base(), tags: ["Website", "urgent"] });
    expect(getQuote(q.id)!.tags).toEqual(["urgent", "Website"]);
    expect(updateQuote(q.id, { ...base(), tags: ["website"] })!.tags).toEqual(["Website"]);

    const listed = listQuotes({ page: 1, limit: 100, tags: "WEBSITE" });
    expect(listed.items.map((i) => i.id)).toContain(q.id);
    expect(listed.items.every((i) => i.tags.includes("Website"))).toBe(true);
  });

  test("a quote keeps the number it is given, and an edit can change it", () => {
    const q = createQuote({ ...base(), quote_number: "  ANG-100 " });
    expect(q.quote_number).toBe("ANG-100");
    expect(updateQuote(q.id, { ...base(), quote_number: "ANG-101" })!.quote_number).toBe("ANG-101");
    // A body without a number keeps the stored one.
    expect(updateQuote(q.id, base())!.quote_number).toBe("ANG-101");
  });

  test("converting carries the options to the invoice", () => {
    const q = createQuote({
      ...base(),
      prices_include_tax: true,
      service_date: "2026-10-31",
      tags: ["Website"],
    });
    const res = convertToInvoice(q.id);
    expect(res.success).toBe(true);
    if (!res.success) return;
    const inv = getInvoice(res.data.invoice_id)!;
    expect(inv.prices_include_tax).toBe(1);
    expect(inv.total).toBe(q.total);
    expect(inv.items[0].unit_price).toBe(100);
    expect(inv.service_date).toBe("2026-10-31");
    expect(inv.tags).toEqual(["Website"]);
  });

  test("instalments of a tax-inclusive quote stay tax-inclusive and sum to its total", () => {
    const q = createQuote({
      ...base(),
      prices_include_tax: true,
      service_period_start: "2026-10-01",
      service_period_end: "2026-10-31",
      items: [{ description: "Projekt", quantity: 1, unit_price: 1000, tax_rate: 19 }],
    });
    const res = convertQuoteToInvoices(q.id, [
      { value: 33, unit: "percent", due_offset_days: 0 },
      { value: 67, unit: "percent", due_offset_days: 30 },
    ]);
    expect(res.success).toBe(true);
    if (!res.success) return;
    const totals = res.data.invoices.map((i) => getInvoice(i.id)!);
    expect(totals.every((i) => i.prices_include_tax === 1)).toBe(true);
    expect(totals.every((i) => i.service_period_end === "2026-10-31")).toBe(true);
    expect(Math.round(totals.reduce((a, i) => a + i.total, 0) * 100) / 100).toBe(1000);
    expect(totals[0].total).toBe(330);
  });

  test("a duplicate keeps prices and tags but not the service date", () => {
    const q = createQuote({
      ...base(),
      prices_include_tax: true,
      service_date: "2026-10-31",
      tags: ["Website"],
    });
    const copy = duplicateQuote(q.id)!;
    expect(copy.prices_include_tax).toBe(1);
    expect(copy.total).toBe(119);
    expect(copy.tags).toEqual(["Website"]);
    expect(copy.service_date).toBeNull();
  });

  test("a quote made from a tax-inclusive invoice keeps its gross prices", () => {
    const inv = createInvoice({ ...base(), prices_include_tax: true, tags: ["Website"] });
    const res = createQuoteFromInvoice(inv.id);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data.prices_include_tax).toBe(1);
    expect(res.data.total).toBe(119);
    expect(res.data.tags).toEqual(["Website"]);
  });
});

describe("quote options API", () => {
  test("POST and PUT pass the fields through", async () => {
    const call = await client();
    const created = await call("POST", "/quotes", {
      ...base(),
      prices_include_tax: true,
      service_date: "2026-10-31",
      tags: ["Website"],
    });
    expect(created.status).toBe(201);
    const data = ((await created.json()) as any).data;
    expect(data.total).toBe(119);
    expect(data.service_date).toBe("2026-10-31");
    expect(data.tags).toEqual(["Website"]);

    const tags = await call("PUT", `/quotes/${data.id}/tags`, { tags: ["Retainer"] });
    expect(tags.status).toBe(200);
    expect(((await tags.json()) as any).data.tags).toEqual(["Retainer"]);

    const filtered = await call("GET", "/quotes?tags=retainer");
    const items = ((await filtered.json()) as any).data.items;
    expect(items.map((i: any) => i.id)).toEqual([data.id]);
  });

  test("a number in use returns 409 with the field, the trash included", async () => {
    const call = await client();
    createQuote({ ...base(), quote_number: "ANG-200" });
    const trashed = createQuote({ ...base(), quote_number: "ANG-201" });
    deleteQuote(trashed.id);

    for (const number of ["ANG-200", "ANG-201"]) {
      const res = await call("POST", "/quotes", { ...base(), quote_number: number });
      expect(res.status).toBe(409);
      const body = (await res.json()) as any;
      expect(body.code).toBe("CONFLICT");
      expect(body.errors.quote_number).toBeDefined();
    }

    const other = createQuote(base());
    const res = await call("PUT", `/quotes/${other.id}`, { ...base(), quote_number: "ANG-200" });
    expect(res.status).toBe(409);
    // Saving a quote with its own number is no clash.
    const same = await call("PUT", `/quotes/${other.id}`, {
      ...base(),
      quote_number: other.quote_number,
    });
    expect(same.status).toBe(200);
  });

  test("rejects a half service period", async () => {
    const call = await client();
    const res = await call("POST", "/quotes", { ...base(), service_period_start: "2026-10-01" });
    expect(res.status).toBe(400);
  });

  test("the public quote leaves the tags out", async () => {
    const call = await client();
    const created = await call("POST", "/quotes", { ...base(), tags: ["Internal"] });
    const id = ((await created.json()) as any).data.id;
    const pub = await call("POST", `/quotes/${id}/publish`);
    const shareToken = ((await pub.json()) as any).data.share_token;
    const res = await call("GET", `/public/quotes/${shareToken}`);
    expect(res.status).toBe(200);
    const quote = ((await res.json()) as any).data.quote;
    expect(quote.quote_number).toBeDefined();
    expect(quote.tags).toBeUndefined();
  });
});
