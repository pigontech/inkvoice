import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createConsolidated,
  createCreditNote,
  createInvoice,
  getInvoice,
  listInvoices,
  markSent,
  updateInvoice,
} from "../services/invoice.service";
import { getAllSettings, updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

// VAT is rounded once per rate (EN 16931 BR-CO-17). Invoices from before that
// were rounded line by line: they keep their amounts, and one that is too far
// off gets no e-invoice, because its receiver would reject it (BR-S-09).

const TEST_DB = "./data/test-vat-rounding.db";
let app: Hono;
let token: string;
let customerId: string;

type InvoiceInput = Parameters<typeof createInvoice>[0];

const lines = (count: number, quantity: number, unit_price: number, tax_rate = 19) =>
  Array.from({ length: count }, (_, i) => ({
    description: `Position ${i + 1}`,
    quantity,
    unit_price,
    tax_rate,
  }));

function invoice(items: InvoiceInput["items"], over: Partial<InvoiceInput> = {}) {
  return createInvoice({
    customer_id: customerId,
    issue_date: "2026-12-01",
    service_date: "2026-12-01",
    currency: "EUR",
    items,
    ...over,
  });
}

/** An invoice as it was stored before tax was rounded per rate. */
const oldInvoice = (items: InvoiceInput["items"], over: Partial<InvoiceInput> = {}) =>
  invoice(items, { ...over, tax_rounding: "line" });

function authed(path: string, method = "GET") {
  return app.request(`/api/v1/invoices${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
}

async function check(id: string) {
  return ((await (await authed(`/${id}/einvoice/check`)).json()) as any).data;
}

async function vatGroups(id: string) {
  const xml = await (await authed(`/${id}/xml/facturx-zugferd`)).text();
  return [...xml.matchAll(/<ram:CalculatedAmount>([^<]+)</g)].map((m) => Number(m[1]));
}

function credit(...args: Parameters<typeof createCreditNote>) {
  const res = createCreditNote(...args);
  if (!res.success) throw new Error(res.error);
  return res.data;
}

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
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await res.json()) as any).data.token;
  updateSettings({
    company_name: "Muster GmbH",
    company_tax_id: "DE123456789",
    company_country: "DE",
    company_street: "Hauptstraße 1",
    company_city: "Berlin",
    company_postal_code: "10115",
    company_email: "rechnung@example.com",
  });
  customerId = createCustomer({
    name: "Kunde GmbH",
    country: "DE",
    address_line1: "Marktplatz 2",
    city: "Hamburg",
    postal_code: "20095",
    einvoice_format: "zugferd",
  }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("new invoices", () => {
  test("VAT is the rate times the net total, on the invoice and in the e-invoice", async () => {
    const inv = invoice(lines(40, 0.75, 95));
    expect([inv.subtotal, inv.tax_total, inv.total]).toEqual([2850, 541.5, 3391.5]);
    expect(inv.tax_rounding).toBe("rate");
    expect(await vatGroups(inv.id)).toEqual([541.5]);
    expect(inv.items.reduce((sum, item) => sum + item.tax_amount, 0)).toBeCloseTo(541.5, 6);
  });

  test("200 lines make an e-invoice", async () => {
    const inv = invoice(lines(200, 1, 2.5));
    expect([inv.tax_total, inv.total]).toEqual([95, 595]);
    const result = await check(inv.id);
    expect(result.file).not.toBeNull();
    expect(result.issues.map((i: any) => i.code)).not.toContain("vat_rounding");
  });

  test("mixed rates with a discount", async () => {
    const inv = invoice([...lines(5, 0.75, 95), ...lines(5, 1, 3.49, 7)], {
      discount_type: "percentage",
      discount_value: 10,
    });
    // 19 % on 320.63 and 7 % on 15.70.
    expect(await vatGroups(inv.id)).toEqual([60.92, 1.1]);
    expect(inv.tax_total).toBe(62.02);
  });

  test("tax-inclusive prices still add up to what was entered", () => {
    const inv = invoice(lines(200, 1, 2.5), { prices_include_tax: true });
    expect([inv.subtotal, inv.tax_total, inv.total]).toEqual([420.17, 79.83, 500]);
  });

  test("the API can't ask for the old rounding", async () => {
    const res = await app.request("/api/v1/invoices", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        customer_id: customerId,
        issue_date: "2026-12-01",
        tax_rounding: "line",
        items: lines(200, 1, 2.5),
      }),
    });
    expect(((await res.json()) as any).data.tax_total).toBe(95);
  });

  test("a credit note reverses it to the cent", async () => {
    const inv = invoice([...lines(40, 0.75, 95), ...lines(7, 1, 3.49, 7)], {
      discount_type: "amount",
      discount_value: 33.33,
    });
    markSent(inv.id);
    const note = credit(inv.id);
    expect([note.subtotal, note.discount_amount, note.tax_total, note.total]).toEqual([
      -inv.subtotal,
      -inv.discount_amount,
      -inv.tax_total,
      -inv.total,
    ]);
    expect(note.tax_rounding).toBe("rate");
    expect(await vatGroups(note.id)).toEqual(await vatGroups(inv.id));
  });
});

describe("invoices rounded line by line", () => {
  test("existing rows count as rounded per line", () => {
    const id = invoice(lines(1, 1, 10)).id;
    getDb().run(
      `INSERT INTO invoices (id, invoice_number, customer_id, issue_date)
       SELECT 'plain-row', 'PLAIN-1', customer_id, issue_date FROM invoices WHERE id = ?`,
      [id],
    );
    expect(getInvoice("plain-row")?.tax_rounding).toBe("line");
  });

  test("keep their amounts, on the invoice and in the e-invoice", async () => {
    const inv = oldInvoice(lines(40, 0.75, 95));
    markSent(inv.id);
    expect([inv.tax_total, inv.total]).toEqual([541.6, 3391.6]);
    expect(await vatGroups(inv.id)).toEqual([541.6]);
    expect((await check(inv.id)).file).not.toBeNull();
  });

  test("1.00 off is refused as an e-invoice, 0.99 is not", async () => {
    const off = oldInvoice(lines(200, 1, 2.5));
    markSent(off.id);
    expect(off.tax_total).toBe(96);
    const refused = await check(off.id);
    expect(refused.file).toBeNull();
    const issue = refused.issues.find((i: any) => i.code === "vat_rounding");
    expect(issue.severity).toBe("error");
    expect(issue.params).toEqual({ rate: "19", stated: "96.00", expected: "95.00" });

    const emit = await authed(`/${off.id}/einvoice/emit`, "POST");
    expect(emit.status).toBe(422);
    expect(((await emit.json()) as any).code).toBe("vat_rounding");
    for (const profile of ["xrechnung-ubl", "facturx-zugferd", "ubl-peppol", "fatturapa"]) {
      expect((await authed(`/${off.id}/xml/${profile}`)).status).toBe(422);
    }
    const published = await authed(`/${off.id}/publish`, "POST");
    const shareToken = ((await published.json()) as any).data.share_token;
    const shared = await app.request(`/api/v1/public/invoices/${shareToken}/xml/xrechnung-ubl`);
    expect(shared.status).toBe(422);

    const close = oldInvoice(lines(198, 1, 2.5));
    markSent(close.id);
    expect(close.tax_total).toBe(95.04);
    expect((await check(close.id)).file).not.toBeNull();
  });

  test("a draft changes over when it is saved", async () => {
    const draft = oldInvoice(lines(200, 1, 2.5));
    expect((await check(draft.id)).file).toBeNull();
    const saved = updateInvoice(draft.id, {
      customer_id: customerId,
      issue_date: draft.issue_date,
      currency: "EUR",
      items: draft.items,
    });
    expect([saved?.tax_total, saved?.total, saved?.tax_rounding]).toEqual([95, 595, "rate"]);
    expect((await check(draft.id)).file).not.toBeNull();
  });

  test("a credit note reverses what was charged", async () => {
    const inv = oldInvoice(lines(200, 1, 2.5));
    markSent(inv.id);
    const note = credit(inv.id);
    expect([note.tax_total, note.total, note.tax_rounding]).toEqual([-96, -596, "line"]);
    const refused = await check(note.id);
    expect(refused.file).toBeNull();
    expect(refused.issues.map((i: any) => i.code)).toContain("vat_rounding_credit_note");
  });

  test("a late fee leaves the VAT that was charged", () => {
    const inv = oldInvoice(lines(40, 0.75, 95), {
      issue_date: "2026-01-01",
      due_date: "2026-01-15",
    });
    markSent(inv.id);
    updateSettings({
      ...getAllSettings(),
      late_fee_enabled: "true",
      late_fee_type: "fixed",
      late_fee_value: "10",
      late_fee_grace_days: "0",
      late_fee_frequency: "once",
    });
    listInvoices({ page: 1, limit: 100 });
    updateSettings({ ...getAllSettings(), late_fee_enabled: "false" });
    const after = getInvoice(inv.id);
    expect([after?.subtotal, after?.tax_total, after?.total]).toEqual([2860, 541.6, 3401.6]);
  });
});

describe("consolidated invoices", () => {
  test("are taxed as one, with the discount taken off the VAT too", () => {
    const drafts = [invoice(lines(3, 0.75, 95)), invoice(lines(3, 0.75, 95))];
    const merged = createConsolidated({
      customer_id: customerId,
      invoice_ids: drafts.map((d) => d.id),
      discount_type: "percentage",
      discount_value: 10,
    });
    // 6 × 71.25 = 427.50, less 42.75: 19 % on 384.75.
    expect([merged.subtotal, merged.discount_amount, merged.tax_total, merged.total]).toEqual([
      427.5, 42.75, 73.1, 457.85,
    ]);
    expect(merged.tax_rounding).toBe("rate");
  });

  test("of drafts with tax-inclusive prices keep the gross total", () => {
    const drafts = [
      invoice(lines(30, 1, 2.5), { prices_include_tax: true }),
      invoice(lines(31, 1, 2.5), { prices_include_tax: true }),
    ];
    const merged = createConsolidated({
      customer_id: customerId,
      invoice_ids: drafts.map((d) => d.id),
    });
    expect(merged.total).toBe(152.5);
    expect(merged.prices_include_tax).toBe(1);
  });
});
