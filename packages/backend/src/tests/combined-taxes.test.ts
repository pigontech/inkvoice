import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import Mustache from "mustache";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { applyLateFees } from "../services/late-fee.service";
import { buildInvoiceContext, renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

// A tax definition can combine others, such as Quebec's GST (5 %) and QST
// (9.975 %): each is worked out on the line amount, side by side, and shows
// as its own row in the totals. Issue #51.

const TEST_DB = "./data/test-combined-taxes.db";
let app: Hono;
let token: string;
let customerId: string;
let gst: string;
let qst: string;
let gstQst: string;

async function authed(path: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${token}`,
  };
  if (opts.method && opts.method !== "GET") headers["Content-Type"] = "application/json";
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

async function send(method: string, path: string, body: unknown) {
  const res = await authed(path, { method, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

async function createTax(body: Record<string, unknown>) {
  const res = await send("POST", "/api/v1/tax-definitions", body);
  expect(res.status).toBe(201);
  return res.body.data;
}

async function createInvoice(
  items: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) {
  const res = await send("POST", "/api/v1/invoices", {
    customer_id: customerId,
    issue_date: "2026-12-01",
    items,
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.data;
}

async function getInvoice(id: string) {
  return ((await (await authed(`/api/v1/invoices/${id}`)).json()) as any).data;
}

const book = (taxId: string, unitPrice = 26.99) => ({
  description: "Book",
  quantity: 1,
  unit_price: unitPrice,
  tax_id: taxId,
});

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }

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

  const customer = await send("POST", "/api/v1/customers", {
    name: "Librairie Québec",
    email: "books@example.com",
  });
  customerId = customer.body.data.id;
  gst = (await createTax({ name: "GST", rate: 5 })).id;
  qst = (await createTax({ name: "QST", rate: 9.975 })).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("combined tax definitions", () => {
  test("a combined tax takes the sum of its taxes' rates", async () => {
    const def = await createTax({ name: "GST + QST", component_ids: [gst, qst] });
    gstQst = def.id;
    expect(def.rate).toBe(14.975);
    expect(def.components.map((c: any) => [c.name, c.rate])).toEqual([
      ["GST", 5],
      ["QST", 9.975],
    ]);

    const list = (await (await authed("/api/v1/tax-definitions")).json()) as any;
    const listed = list.data.find((d: any) => d.id === gstQst);
    expect(listed.components.map((c: any) => c.id)).toEqual([gst, qst]);
    expect(list.data.find((d: any) => d.id === gst).components).toEqual([]);
  });

  test("it needs two taxes that exist and don't combine others", async () => {
    const one = await send("POST", "/api/v1/tax-definitions", { name: "X", component_ids: [gst] });
    expect(one.status).toBe(400);
    expect(one.body.errors.component_ids).toBeDefined();

    const nested = await send("POST", "/api/v1/tax-definitions", {
      name: "Nested",
      component_ids: [gstQst, gst],
    });
    expect(nested.status).toBe(400);

    const missing = await send("POST", "/api/v1/tax-definitions", {
      name: "Missing",
      component_ids: [gst, "nope"],
    });
    expect(missing.status).toBe(400);

    const self = await send("PUT", `/api/v1/tax-definitions/${gstQst}`, {
      name: "GST + QST",
      component_ids: [gstQst, gst],
    });
    expect(self.status).toBe(400);

    // A tax that is part of a combined tax can't combine others itself.
    const part = await send("PUT", `/api/v1/tax-definitions/${gst}`, {
      name: "GST",
      component_ids: [qst, gstQst],
    });
    expect(part.status).toBe(400);

    // A single tax still needs its rate.
    const noRate = await send("POST", "/api/v1/tax-definitions", { name: "No rate" });
    expect(noRate.status).toBe(400);
  });

  test("an edit without component_ids keeps the parts, and a part's new rate updates it", async () => {
    // What a client that doesn't know combined taxes sends.
    const renamed = await send("PUT", `/api/v1/tax-definitions/${gstQst}`, {
      name: "TPS + TVQ",
      rate: 99,
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.rate).toBe(14.975);
    expect(renamed.body.data.components).toHaveLength(2);

    await send("PUT", `/api/v1/tax-definitions/${qst}`, { name: "QST", rate: 10 });
    const def = (await (await authed("/api/v1/tax-definitions")).json()) as any;
    expect(def.data.find((d: any) => d.id === gstQst).rate).toBe(15);

    await send("PUT", `/api/v1/tax-definitions/${qst}`, { name: "QST", rate: 9.975 });
    await send("PUT", `/api/v1/tax-definitions/${gstQst}`, { name: "GST + QST" });
  });

  test("component_ids [] turns a combined tax into a single one with its own rate", async () => {
    const group = await createTax({ name: "Temp", component_ids: [gst, qst] });
    const single = await send("PUT", `/api/v1/tax-definitions/${group.id}`, {
      name: "Temp",
      rate: 7,
      component_ids: [],
    });
    expect(single.status).toBe(200);
    expect(single.body.data.rate).toBe(7);
    expect(single.body.data.components).toEqual([]);
  });

  test("a part can't be deleted, and an unused combined tax can", async () => {
    const part = await authed(`/api/v1/tax-definitions/${gst}`, { method: "DELETE" });
    expect(part.status).toBe(409);

    const group = await createTax({ name: "Unused", component_ids: [gst, qst] });
    const removed = await authed(`/api/v1/tax-definitions/${group.id}`, { method: "DELETE" });
    expect(removed.status).toBe(200);
    const rows = getDb()
      .query("SELECT COUNT(*) AS n FROM tax_group_components WHERE group_id = ?")
      .get(group.id);
    expect(rows).toEqual({ n: 0 });
  });
});

describe("invoices with a combined tax", () => {
  let invoiceId: string;

  test("each tax is worked out on the line amount: $26.99 → GST 1.35 + QST 2.69", async () => {
    const invoice = await createInvoice([book(gstQst)]);
    invoiceId = invoice.id;
    expect(invoice.subtotal).toBe(26.99);
    expect(invoice.tax_total).toBe(4.04);
    expect(invoice.total).toBe(31.03);

    const line = invoice.items[0];
    expect(line.tax_id).toBe(gstQst);
    expect(line.tax_rate).toBe(14.975);
    expect(line.tax_amount).toBe(4.04);
    expect(line.taxes).toEqual([
      { tax_id: gst, tax_name: "GST", tax_rate: 5, tax_amount: 1.35 },
      { tax_id: qst, tax_name: "QST", tax_rate: 9.975, tax_amount: 2.69 },
    ]);
    expect(invoice.tax_summary).toEqual([
      { tax_id: gst, name: "GST", rate: 5, amount: 1.35 },
      { tax_id: qst, name: "QST", rate: 9.975, amount: 2.69 },
    ]);
  });

  test("an exact half cent rounds up: QST on 780.00 is 77.81", async () => {
    const invoice = await createInvoice([
      { description: "Photography", quantity: 1, unit_price: 1233, tax_id: gstQst },
      { description: "Content Writing", quantity: 6, unit_price: 130, tax_id: gstQst },
    ]);
    expect(invoice.items[1].taxes.map((t: any) => t.tax_amount)).toEqual([39, 77.81]);
    expect(invoice.tax_summary.map((r: any) => r.amount)).toEqual([100.65, 200.8]);
    expect(invoice.tax_total).toBe(301.45);
    expect(invoice.total).toBe(2314.45);
  });

  test("a line with one tax still has one tax", async () => {
    const invoice = await createInvoice([book(gst, 100)]);
    expect(invoice.items[0].taxes).toEqual([
      { tax_id: gst, tax_name: "GST", tax_rate: 5, tax_amount: 5 },
    ]);
    expect(invoice.tax_summary).toEqual([{ tax_id: gst, name: "GST", rate: 5, amount: 5 }]);
    const parts = getDb()
      .query("SELECT COUNT(*) AS n FROM invoice_item_taxes WHERE invoice_item_id = ?")
      .get(invoice.items[0].id);
    expect(parts).toEqual({ n: 0 });
  });

  test("the totals add up a tax over every line that carries it", async () => {
    const invoice = await createInvoice([book(gstQst), book(gst, 10)]);
    expect(invoice.tax_summary).toEqual([
      { tax_id: gst, name: "GST", rate: 5, amount: 1.85 },
      { tax_id: qst, name: "QST", rate: 9.975, amount: 2.69 },
    ]);
    expect(invoice.tax_total).toBe(4.54);
    expect(invoice.total).toBe(41.53);
  });

  test("the PDF lists each tax on its own row", () => {
    const html = renderInvoiceHtml(invoiceId) ?? "";
    expect(html).toContain("GST (5%)");
    expect(html).toContain("QST (9.975%)");
    expect(html).toContain("$1.35");
    expect(html).toContain("$2.69");
    expect(html).toContain("$31.03");
  });

  // Revenu Québec doesn't allow the summed rate (14.975%) on an invoice.
  test("the PDF names each tax of the line with its rate, never the sum", () => {
    const html = renderInvoiceHtml(invoiceId) ?? "";
    expect(html).toContain(">GST 5% + QST 9.975%<");
    expect(html).not.toContain("14.975");
  });

  test("a template that prints {{tax_rate}}% names the taxes too", () => {
    const context = buildInvoiceContext(invoiceId);
    expect(Mustache.render("{{#items}}[{{tax_rate}}%]{{/items}}", context)).toBe(
      "[GST 5% + QST 9.975%]",
    );
  });

  test("next to a combined tax, a line with one tax is named, and one without says 0%", async () => {
    const invoice = await createInvoice([
      book(gstQst),
      book(gst, 10),
      { description: "Gift card", quantity: 1, unit_price: 20 },
    ]);
    const html = renderInvoiceHtml(invoice.id) ?? "";
    expect(html).toContain(">GST 5% + QST 9.975%<");
    expect(html).toContain(">GST 5%<");
    expect(html).toContain(">0%<");
  });

  test("without a combined tax, lines show their rates as before", async () => {
    const invoice = await createInvoice([book(gst, 10), book(qst, 10)]);
    const html = renderInvoiceHtml(invoice.id) ?? "";
    expect(html).toContain(">5%<");
    expect(html).toContain(">9.975%<");
    expect(html).not.toContain(">GST 5%<");
  });

  test("an edit keeps the rates the line was priced with", async () => {
    const before = await getInvoice(invoiceId);
    await send("PUT", `/api/v1/tax-definitions/${qst}`, { name: "QST", rate: 10 });
    try {
      // The web app sends the line back as GET returned it, taxes included.
      const res = await send("PUT", `/api/v1/invoices/${invoiceId}`, {
        customer_id: customerId,
        issue_date: before.issue_date,
        items: before.items.map((item: any) => ({
          description: item.description,
          quantity: item.quantity,
          unit_price: item.unit_price,
          tax_id: item.tax_id,
          tax_rate: item.tax_rate,
          taxes: item.taxes,
        })),
      });
      expect(res.status).toBe(200);
      expect(res.body.data.items[0].taxes.map((t: any) => t.tax_rate)).toEqual([5, 9.975]);
      expect(res.body.data.total).toBe(31.03);

      // A client that sends only tax_id and tax_rate gets the definitions' rates.
      const old = await send("PUT", `/api/v1/invoices/${invoiceId}`, {
        customer_id: customerId,
        issue_date: before.issue_date,
        items: [{ ...book(gstQst), tax_rate: 14.975 }],
      });
      expect(old.status).toBe(200);
      expect(old.body.data.items[0].taxes.map((t: any) => t.tax_amount)).toEqual([1.35, 2.7]);
      expect(old.body.data.total).toBe(31.04);

      // Replaced lines leave none of their taxes behind, even on a connection
      // without foreign keys.
      getDb().exec("PRAGMA foreign_keys = OFF");
      try {
        const again = await send("PUT", `/api/v1/invoices/${invoiceId}`, {
          customer_id: customerId,
          issue_date: before.issue_date,
          items: [book(gstQst)],
        });
        expect(again.status).toBe(200);
      } finally {
        getDb().exec("PRAGMA foreign_keys = ON");
      }
      const stray = getDb()
        .query(
          "SELECT COUNT(*) AS n FROM invoice_item_taxes WHERE invoice_item_id NOT IN (SELECT id FROM invoice_items)",
        )
        .get() as { n: number };
      expect(stray.n).toBe(0);
    } finally {
      await send("PUT", `/api/v1/tax-definitions/${qst}`, { name: "QST", rate: 9.975 });
    }
  });

  test("a discount comes off each tax", async () => {
    const invoice = await createInvoice([book(gstQst, 100)], {
      discount_type: "percentage",
      discount_value: 10,
    });
    // 90 taxable: GST 4.50, QST 8.98.
    expect(invoice.tax_summary.map((r: any) => r.amount)).toEqual([4.5, 8.98]);
    expect(invoice.tax_total).toBe(13.48);
    expect(invoice.total).toBe(103.48);
  });

  test("tax-inclusive prices keep their gross amount", async () => {
    const invoice = await createInvoice([book(gstQst, 31.03)], { prices_include_tax: true });
    expect(invoice.subtotal).toBe(26.99);
    expect(invoice.tax_total).toBe(4.04);
    expect(invoice.total).toBe(31.03);
    expect(invoice.items[0].taxes.map((t: any) => t.tax_amount)).toEqual([1.35, 2.69]);
  });

  test("a duplicate and a credit note carry the taxes too", async () => {
    const dup = await authed(`/api/v1/invoices/${invoiceId}/duplicate`, { method: "POST" });
    const copy = ((await dup.json()) as any).data;
    expect(copy.items[0].taxes).toHaveLength(2);
    expect(copy.total).toBe(31.03);

    await authed(`/api/v1/invoices/${invoiceId}/mark-sent`, { method: "POST" });
    const cn = await authed(`/api/v1/invoices/${invoiceId}/credit-note`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    const credit = ((await cn.json()) as any).data;
    // The edit above left the invoice with QST at 10 %, and that is what comes off.
    expect(credit.items[0].taxes.map((t: any) => t.tax_amount)).toEqual([-1.35, -2.7]);
    expect(credit.total).toBe(-31.04);
  });

  test("a credit note keeps the invoice's rates after a tax was changed", async () => {
    const invoice = await createInvoice([book(gstQst)]);
    await send("POST", `/api/v1/invoices/${invoice.id}/mark-sent`, {});
    await send("PUT", `/api/v1/tax-definitions/${qst}`, { name: "QST", rate: 20 });
    try {
      const credit = await send("POST", `/api/v1/invoices/${invoice.id}/credit-note`, {});
      expect(credit.body.data.items[0].taxes.map((t: any) => t.tax_rate)).toEqual([5, 9.975]);
      expect(credit.body.data.total).toBe(-31.03);
    } finally {
      await send("PUT", `/api/v1/tax-definitions/${qst}`, { name: "QST", rate: 9.975 });
    }
  });

  test("merging drafts keeps each line's taxes", async () => {
    const a = await createInvoice([book(gstQst)]);
    const b = await createInvoice([book(gstQst, 10)]);
    const res = await send("POST", "/api/v1/invoices/consolidate", {
      customer_id: customerId,
      invoice_ids: [a.id, b.id],
    });
    expect(res.status).toBe(201);
    const merged = res.body.data;
    expect(merged.items.every((item: any) => item.taxes.length === 2)).toBe(true);
    expect(merged.tax_total).toBe(a.tax_total + b.tax_total);
    expect(merged.tax_summary.map((r: any) => r.name)).toEqual(["GST", "QST"]);
  });
});

describe("quotes with a combined tax", () => {
  test("a quote stores the taxes and its invoice gets them", async () => {
    const res = await send("POST", "/api/v1/quotes", {
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [book(gstQst)],
    });
    expect(res.status).toBe(201);
    const quote = res.body.data;
    expect(quote.total).toBe(31.03);
    expect(quote.items[0].taxes.map((t: any) => t.tax_amount)).toEqual([1.35, 2.69]);
    expect(quote.tax_summary.map((r: any) => [r.name, r.amount])).toEqual([
      ["GST", 1.35],
      ["QST", 2.69],
    ]);

    const html = renderQuoteHtml(quote.id) ?? "";
    expect(html).toContain("GST (5%)");
    expect(html).toContain("QST (9.975%)");
    expect(html).toContain(">GST 5% + QST 9.975%<");
    expect(html).not.toContain("14.975");

    const converted = await authed(`/api/v1/quotes/${quote.id}/convert`, { method: "POST" });
    expect(converted.status).toBe(201);
    const invoiceId = ((await converted.json()) as any).data.invoice_id;
    const invoice = await getInvoice(invoiceId);
    expect(invoice.items[0].taxes.map((t: any) => t.tax_amount)).toEqual([1.35, 2.69]);
    expect(invoice.total).toBe(31.03);
  });
});

describe("what a combined tax can't be", () => {
  let invoiceId: string;

  beforeAll(async () => {
    const invoice = await createInvoice([book(gst, 100), book(gstQst)]);
    invoiceId = invoice.id;
    await authed(`/api/v1/invoices/${invoiceId}/mark-sent`, { method: "POST" });
  });

  test("an e-invoice: the check names the lines and offers no file", async () => {
    const res = await authed(`/api/v1/invoices/${invoiceId}/einvoice/check`);
    const check = ((await res.json()) as any).data;
    expect(check.file).toBeNull();
    const issue = check.issues.find((i: any) => i.code === "multiple_taxes_per_line");
    expect(issue.severity).toBe("error");
    expect(issue.params).toEqual({ lines: "2" });
  });

  test("an e-invoice: emitting and the XML downloads are refused", async () => {
    const emit = await authed(`/api/v1/invoices/${invoiceId}/einvoice/emit`, { method: "POST" });
    expect(emit.status).toBe(422);
    expect(((await emit.json()) as any).code).toBe("multiple_taxes_per_line");
    expect(
      getDb()
        .query("SELECT COUNT(*) AS n FROM einvoice_documents WHERE invoice_id = ?")
        .get(invoiceId),
    ).toEqual({ n: 0 });

    for (const profile of ["xrechnung-ubl", "facturx-zugferd", "ubl-peppol", "fatturapa"]) {
      const xml = await authed(`/api/v1/invoices/${invoiceId}/xml/${profile}`);
      expect(xml.status).toBe(422);
    }

    const published = await authed(`/api/v1/invoices/${invoiceId}/publish`, { method: "POST" });
    const shareToken = ((await published.json()) as any).data.share_token;
    const pub = await app.request(`/api/v1/public/invoices/${shareToken}/xml/xrechnung-ubl`);
    expect(pub.status).toBe(422);
  });

  test("an invoice whose lines have one tax each still makes its e-invoice", async () => {
    const invoice = await createInvoice([book(gst, 100), book(qst, 50)]);
    await authed(`/api/v1/invoices/${invoice.id}/mark-sent`, { method: "POST" });
    const res = await authed(`/api/v1/invoices/${invoice.id}/einvoice/check`);
    const check = ((await res.json()) as any).data;
    expect(check.file).not.toBeNull();
    expect(check.issues.some((i: any) => i.code === "multiple_taxes_per_line")).toBe(false);
    const xml = await authed(`/api/v1/invoices/${invoice.id}/xml/xrechnung-ubl`);
    expect(xml.status).toBe(200);
  });

  test("deleted while invoices use it", async () => {
    const res = await authed(`/api/v1/tax-definitions/${gstQst}`, { method: "DELETE" });
    expect(res.status).toBe(409);
  });
});

describe("reports, backups and late fees", () => {
  test("the tax report shows each tax and counts the line's amount once", async () => {
    const invoice = await createInvoice([book(gstQst), book(gst, 10)], {
      issue_date: "2025-01-15",
    });
    await authed(`/api/v1/invoices/${invoice.id}/mark-sent`, { method: "POST" });
    const res = await authed("/api/v1/reports/tax-summary?date_from=2025-01-15&date_to=2025-01-15");
    const report = ((await res.json()) as any).data;
    expect(report.rows.map((r: any) => [r.tax_name, r.tax_rate])).toEqual([
      ["GST", 5],
      ["QST", 9.975],
    ]);
    expect(report.rows[0].taxable_amount).toBeCloseTo(36.99, 10);
    expect(report.rows[0].tax_collected).toBeCloseTo(1.85, 10);
    expect(report.rows[1].taxable_amount).toBeCloseTo(26.99, 10);
    expect(report.rows[1].tax_collected).toBeCloseTo(2.69, 10);
    expect(report.totals.taxable_amount).toBeCloseTo(36.99, 10);
    expect(report.totals.tax_collected).toBeCloseTo(4.54, 10);
  });

  test("the JSON backup has the combined taxes and their lines' parts", async () => {
    const res = await authed("/api/v1/export/backup");
    const backup = ((await res.json()) as any).data;
    expect(backup.tax_group_components.length).toBeGreaterThanOrEqual(2);
    expect(backup.invoice_item_taxes.length).toBeGreaterThan(0);
  });

  test("a late fee keeps the invoice's taxes", async () => {
    const invoice = await createInvoice([book(gstQst)], {
      issue_date: "2026-10-01",
      due_date: "2026-10-15",
    });
    await authed(`/api/v1/invoices/${invoice.id}/mark-sent`, { method: "POST" });
    // The scheduler marks it overdue past its due date.
    getDb().run("UPDATE invoices SET status = 'overdue' WHERE id = ?", [invoice.id]);
    updateSettings({
      late_fee_enabled: "true",
      late_fee_type: "fixed",
      late_fee_value: "10",
      late_fee_grace_days: "0",
      late_fee_frequency: "once",
    });
    applyLateFees();
    const after = await getInvoice(invoice.id);
    expect(after.items).toHaveLength(2);
    expect(after.tax_total).toBe(4.04);
    expect(after.total).toBe(41.03);
  });
});

// Revenu Québec wants both the GST and the QST number on an invoice from $100.
describe("registration numbers", () => {
  const setNumber = (id: string, name: string, rate: number, number: string) =>
    send("PUT", `/api/v1/tax-definitions/${id}`, { name, rate, vendor_tax_id: number });

  test("each tax the document charges prints its number", async () => {
    expect((await setNumber(gst, "GST", 5, "123456789 RT0001")).status).toBe(200);
    expect((await setNumber(qst, "QST", 9.975, "1234567890 TQ0001")).status).toBe(200);
    const invoice = await createInvoice([book(gstQst)]);
    const html = renderInvoiceHtml(invoice.id) ?? "";
    expect(html).toContain("GST No.: 123456789 RT0001");
    expect(html).toContain("QST No.: 1234567890 TQ0001");
    expect(buildInvoiceContext(invoice.id)?.tax_registrations).toEqual([
      { name: "GST", label: "GST No.", number: "123456789 RT0001" },
      { name: "QST", label: "QST No.", number: "1234567890 TQ0001" },
    ]);
  });

  test("a tax the document doesn't charge prints no number", async () => {
    const invoice = await createInvoice([book(gst, 10)]);
    const html = renderInvoiceHtml(invoice.id) ?? "";
    expect(html).toContain("GST No.: 123456789 RT0001");
    expect(html).not.toContain("1234567890 TQ0001");
  });

  test("quotes print them too", async () => {
    const res = await send("POST", "/api/v1/quotes", {
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [book(gstQst)],
    });
    const html = renderQuoteHtml(res.body.data.id) ?? "";
    expect(html).toContain("GST No.: 123456789 RT0001");
    expect(html).toContain("QST No.: 1234567890 TQ0001");
  });

  test("an edit that leaves the number out keeps it, and an empty one clears it", async () => {
    const kept = await send("PUT", `/api/v1/tax-definitions/${gst}`, { name: "GST", rate: 5 });
    expect(kept.body.data.vendor_tax_id).toBe("123456789 RT0001");
    const cleared = await setNumber(gst, "GST", 5, "");
    expect(cleared.body.data.vendor_tax_id).toBeNull();
    await setNumber(qst, "QST", 9.975, "");
    const invoice = await createInvoice([book(gstQst)]);
    expect(renderInvoiceHtml(invoice.id)).not.toContain("No.:");
  });
});
