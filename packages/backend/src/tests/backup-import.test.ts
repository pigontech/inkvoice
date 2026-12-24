// Importing Crater and InvoiceShelf backups end to end, through the routes.
//
// The fixtures in fixtures/backup-import/ are real backups made by each app's
// own backup feature, on local Docker installs filled with fake sample data.
// Only the dump and the receipt are kept; the users and token rows are gone.
// Every install holds the same data: 3 customers, 5 invoices (one draft, one
// paid, one partly paid in EUR at 1.08), 3 payments, an estimate, a monthly
// recurring invoice, 2 expenses (one with a receipt) and two custom fields.
// The Crater MySQL install has a second company. Edge cases the fixtures do
// not cover are built below as small synthetic dumps.

import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import {
  backupImportLimits,
  setBackupImportCheck,
  setBackupImportLimits,
} from "../services/backup-import.service";
import { listCustomFields, updateCustomField } from "../services/custom-fields.service";
import { createWebhook } from "../services/outgoing-webhooks.service";
import * as paymentService from "../services/payment.service";
import { generateInvoice, resumeRecurring } from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { getTaxComponents } from "../services/tax.service";
import { resetEnvCache } from "../utils/env";
import { buildZip } from "../utils/zip";

const TEST_DB = "./data/test-backup-import.db";
const FIXTURES = join(import.meta.dir, "fixtures", "backup-import");
let app: Hono;
let token: string;
let viewerToken: string;

const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURES, `${name}.zip`)));

async function post(
  path: "/preview" | "",
  zip: Uint8Array,
  companyId?: string,
  auth = token,
): Promise<{ status: number; body: any }> {
  const form = new FormData();
  form.append("backup", new File([zip.slice()], "backup.zip", { type: "application/zip" }));
  if (companyId) form.append("company_id", companyId);
  const res = await app.request(`/api/v1/invoices/import/backup${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${auth}` },
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

const count = (sql: string, ...params: (string | number)[]) =>
  (
    getDb()
      .query(sql)
      .get(...params) as { n: number }
  ).n;

/** The custom fields a record has, by key. */
const fieldsOf = (row: { custom_values?: string | null }) =>
  Object.fromEntries(
    (JSON.parse(row.custom_values ?? "[]") as { key: string; value: unknown }[]).map((f) => [
      f.key,
      f.value,
    ]),
  );

const invoiceRow = (number: string) =>
  getDb().query("SELECT * FROM invoices WHERE invoice_number = ?").get(number) as Record<
    string,
    any
  > | null;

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
  const db = getDb();
  const adminId = (
    db.query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }
  ).id;
  token = createToken(adminId, "backup-import", []).token;
  db.run(
    "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES ('bk-viewer', 'bk-viewer', 'x', 0, 1, 'Viewer')",
  );
  viewerToken = createToken("bk-viewer", "viewer", []).token;
  // Imports must never notify anyone: a webhook for every event stays silent.
  createWebhook({
    name: "watch",
    url: "http://127.0.0.1:9/hook",
    events: [
      "invoice.paid",
      "invoice.sent",
      "invoice.overdue",
      "invoice.created",
      "invoice.voided",
      "invoice.viewed",
      "invoice.auto_bill_failed",
      "quote.accepted",
      "quote.rejected",
      "einvoice.transmitted",
      "einvoice.delivered",
      "einvoice.rejected",
      "einvoice.failed",
      "einvoice.received",
    ],
  });
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

// ---- Real backups -------------------------------------------------------------

const CRATER = [
  "crater-6.0.6-mysql-full",
  "crater-6.0.6-mysql-dbonly",
  "crater-6.0.6-sqlite-full-patchedcfg",
  "crater-6.0.6-sqlite-onlyfiles",
];
const INVOICESHELF = [
  "invoiceshelf-2.4.9-sqlite-full",
  "invoiceshelf-2.4.9-pgsql-full",
  "invoiceshelf-2.4.9-mariadb-full-skipssl",
  "invoiceshelf-3.0.0-alpha.18-sqlite-full",
];
const SAME_DATA = {
  customers: 3,
  products: 2,
  invoices: 5,
  payments: 3,
  quotes: 1,
  recurring: 1,
  expenses: 2,
  recurring_expenses: 0,
};

describe("real backups: preview", () => {
  for (const name of [...CRATER, ...INVOICESHELF]) {
    test(name, async () => {
      const { status, body } = await post("/preview", fixture(name), "1");
      expect(status).toBe(200);
      const p = body.data;
      expect(p.source.app).toBe(name.startsWith("crater") ? "crater" : "invoiceshelf");
      expect(p.counts.source).toEqual(SAME_DATA);
      expect(p.counts.inkvoice).toEqual(SAME_DATA);
      expect(p.differences).toEqual([]);
      expect(p.can_import).toBe(true);
      // Revenue and open balance per currency, drafts left out, as the source
      // reports them. InvoiceShelf adds a 2.50 fixed "Eco fee" to INV-000005.
      const usd = name.startsWith("crater") ? [1456, 1095] : [1458.5, 1097.5];
      expect(p.totals).toEqual([
        {
          currency: "EUR",
          source_revenue: 540,
          inkvoice_revenue: 540,
          source_open: 190,
          inkvoice_open: 190,
        },
        {
          currency: "USD",
          source_revenue: usd[0],
          inkvoice_revenue: usd[0],
          source_open: usd[1],
          inkvoice_open: usd[1],
        },
      ]);
    });
  }

  test("each app and dump format is recognised", async () => {
    const seen: string[] = [];
    for (const name of [...CRATER, ...INVOICESHELF]) {
      const p = (await post("/preview", fixture(name), "1")).body.data;
      seen.push(
        `${p.source.app} ${p.source.version} ${p.source.dialect} ${p.source.payment_shape}`,
      );
    }
    expect(seen).toEqual([
      "crater 6.0.6 mysql invoice_column",
      "crater 6.0.6 mysql invoice_column",
      "crater 6.0.6 sqlite invoice_column",
      "crater 6.0.6 sqlite invoice_column",
      "invoiceshelf 2.4.9 sqlite invoice_column",
      "invoiceshelf 2.4.9 postgres invoice_column",
      "invoiceshelf 2.4.9 mysql invoice_column",
      "invoiceshelf 3.0.0-alpha.18 sqlite allocations",
    ]);
  });

  test("a fixed amount tax becomes an untaxed line, with a warning", async () => {
    const p = (await post("/preview", fixture("invoiceshelf-2.4.9-sqlite-full"))).body.data;
    expect(p.warnings).toContainEqual({ code: "fixed_tax_line", count: 1, detail: "Eco fee" });
  });

  test("a backup without the receipt files says so", async () => {
    const p = (await post("/preview", fixture("crater-6.0.6-mysql-dbonly"), "1")).body.data;
    expect(p.warnings).toContainEqual({ code: "missing_receipt", count: 1 });
  });

  test("a backup with two companies asks which one", async () => {
    const zip = fixture("crater-6.0.6-mysql-full");
    const p = (await post("/preview", zip)).body.data;
    expect(p.needs_company).toBe(true);
    expect(p.counts).toBeNull();
    expect(p.companies.map((c: any) => c.name)).toEqual(["Northwind Studio", "Harbor Lane Bakery"]);

    const second = (await post("/preview", zip, p.companies[1].id)).body.data;
    expect(second.company.name).toBe("Harbor Lane Bakery");
    expect(second.counts.source.invoices).toBe(1);
    expect(second.counts.source.customers).toBe(1);

    const run = await post("", zip);
    expect(run.status).toBe(409);
    expect(count("SELECT COUNT(*) AS n FROM invoices")).toBe(0);
  });

  test("the preview writes nothing", () => {
    expect(count("SELECT COUNT(*) AS n FROM invoices")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM customers")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM expenses")).toBe(0);
  });
});

describe("real backups: import", () => {
  test("imports the Crater company", async () => {
    const { status, body } = await post("", fixture("crater-6.0.6-mysql-full"), "1");
    expect(status).toBe(200);
    expect(body.data.imported).toBe(true);
    expect(body.data.will_create).toMatchObject({ ...SAME_DATA, taxes: 2, custom_fields: 2 });
  });

  test("amounts, statuses and payments carry over", () => {
    const inv1 = invoiceRow("INV-000001")!;
    // Past due when it came in.
    expect(inv1.status).toBe("overdue");
    expect(inv1.subtotal).toBe(875);
    expect(inv1.discount_type).toBe("percentage");
    expect(inv1.discount_value).toBe(10);
    expect(inv1.tax_total).toBe(157.5);
    expect(inv1.total).toBe(945);
    expect(inv1.late_fee_blocked).toBe(1);

    expect(invoiceRow("INV-000002")!.status).toBe("paid");
    expect(invoiceRow("INV-000004")!.status).toBe("draft");

    const eur = invoiceRow("INV-000003")!;
    expect(eur.currency).toBe("EUR");
    expect(eur.exchange_rate).toBe(1.08);
    expect(eur.status).toBe("overdue");
    expect(eur.amount_paid).toBe(350);
    expect(eur.total - eur.amount_paid).toBe(190);
    const payments = getDb()
      .query("SELECT amount, method, reference FROM payments WHERE invoice_id = ? ORDER BY amount")
      .all(eur.id);
    expect(payments).toEqual([
      { amount: 150, method: "bank_transfer", reference: "PAY-000003" },
      { amount: 200, method: "bank_transfer", reference: "PAY-000002" },
    ]);
  });

  test("taxes per item land on the lines", () => {
    const inv2 = invoiceRow("INV-000002")!;
    const lines = getDb()
      .query(
        "SELECT description, quantity, unit_price, tax_rate, tax_amount FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order",
      )
      .all(inv2.id) as any[];
    expect(lines.map((l) => [l.quantity, l.unit_price, l.tax_rate, l.tax_amount])).toEqual([
      [3, 85, 20, 51],
      [4, 12.5, 10, 5],
    ]);
    expect(inv2.total).toBe(361);
  });

  test("customers keep billing, shipping and custom fields", () => {
    const acme = getDb()
      .query("SELECT * FROM customers WHERE name = 'Acme Robotics GmbH'")
      .get() as Record<string, any>;
    expect(acme.email).toBe("billing@acme-robotics.example.com");
    expect(acme.address_line1).toBeTruthy();
    expect(acme.notes).not.toContain("Customer code");
    expect(fieldsOf(acme)).toEqual({ customer_code: "NW-001" });
    expect(acme.notes).toMatch(/Shipping address/i);
    expect(count("SELECT COUNT(*) AS n FROM customers WHERE name = ?", "Ömer's Café & Bar")).toBe(
      1,
    );
    const invoice = invoiceRow("INV-000005")!;
    expect(invoice.notes ?? "").not.toContain("PO number");
    expect(fieldsOf(invoice)).toEqual({ po_number: "PO-7781" });
    // The source's own documents don't show them, unless a template says so.
    expect(
      listCustomFields().map((f) => [f.place, f.label, f.type, f.required, f.show_on_documents]),
    ).toEqual([
      ["customer", "Customer code", "text", false, false],
      ["document", "PO number", "text", false, false],
    ]);
  });

  test("the estimate becomes a quote and the schedule is paused", () => {
    const quote = getDb()
      .query("SELECT status, total FROM quotes WHERE quote_number = 'EST-000001'")
      .get();
    expect(quote).toEqual({ status: "sent", total: 204 });
    const schedule = getDb()
      .query(
        "SELECT status, frequency, interval_value, auto_send, next_run_date FROM recurring_invoices",
      )
      .get();
    expect(schedule).toEqual({
      status: "paused",
      frequency: "monthly",
      interval_value: 1,
      auto_send: 0,
      next_run_date: "2027-01-01",
    });
  });

  test("expenses come with the receipt from the zip", () => {
    expect(count("SELECT COUNT(*) AS n FROM expenses")).toBe(2);
    const receipt = getDb().query("SELECT file_name, content_type FROM expense_receipts").get();
    expect(receipt).toEqual({ file_name: "receipt-software.png", content_type: "image/png" });
  });

  test("no user or login comes over and nothing is sent", async () => {
    expect(count("SELECT COUNT(*) AS n FROM users")).toBe(2);
    // Opening the list turns what is late to overdue, which is an event.
    const list = await app.request("/api/v1/invoices", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(list.status).toBe(200);
    await Bun.sleep(20);
    expect(count("SELECT COUNT(*) AS n FROM webhook_deliveries")).toBe(0);
  });

  test("importing the same backup again adds nothing", async () => {
    const before = count("SELECT COUNT(*) AS n FROM invoices");
    const p = (await post("/preview", fixture("crater-6.0.6-mysql-full"), "1")).body.data;
    expect(p.can_import).toBe(true);
    expect(p.will_create).toEqual({
      customers: 0,
      products: 0,
      invoices: 0,
      payments: 0,
      quotes: 0,
      recurring: 0,
      expenses: 0,
      recurring_expenses: 0,
      taxes: 0,
      custom_fields: 0,
    });
    expect(p.existing).toEqual({
      invoices: 5,
      quotes: 1,
      recurring: 1,
      expenses: 2,
      recurring_expenses: 0,
    });
    expect(p.counts.inkvoice).toEqual(SAME_DATA);

    const run = await post("", fixture("crater-6.0.6-mysql-full"), "1");
    expect(run.status).toBe(200);
    expect(count("SELECT COUNT(*) AS n FROM invoices")).toBe(before);
    expect(count("SELECT COUNT(*) AS n FROM payments")).toBe(3);
    expect(count("SELECT COUNT(*) AS n FROM expenses")).toBe(2);
  });

  test("a backup that would differ is shown row by row and not written", async () => {
    // InvoiceShelf's INV-000005 is 152.50; Crater's, already imported, is 150.
    const before = count("SELECT COUNT(*) AS n FROM invoices");
    const p = (await post("/preview", fixture("invoiceshelf-2.4.9-sqlite-full"))).body.data;
    expect(p.can_import).toBe(false);
    expect(p.differences).toContainEqual({
      kind: "invoice",
      currency: "USD",
      number: "INV-000005",
      field: "total",
      source: 152.5,
      inkvoice: 150,
      reason: null,
    });
    const run = await post("", fixture("invoiceshelf-2.4.9-sqlite-full"));
    expect(run.status).toBe(409);
    expect(run.body.code).toBe("IMPORT_DIFFERS");
    expect(count("SELECT COUNT(*) AS n FROM invoices")).toBe(before);
  });
});

// ---- Synthetic backups --------------------------------------------------------

type Value = string | number | null;
type Row = Record<string, Value>;

const lit = (v: Value | undefined) =>
  v === null || v === undefined
    ? "NULL"
    : typeof v === "number"
      ? String(v)
      : `'${v.replace(/'/g, "''")}'`;

/** A `sqlite3 .dump` style text of the given tables. */
function sqliteDump(tables: Record<string, Row[]>): string {
  let out = "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;\n";
  for (const [table, rows] of Object.entries(tables)) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    if (cols.length === 0) cols.push("id");
    out += `CREATE TABLE IF NOT EXISTS "${table}" (${cols.map((c) => `"${c}" varchar`).join(", ")});\n`;
    for (const r of rows)
      out += `INSERT INTO ${table} VALUES(${cols.map((c) => lit(r[c])).join(",")});\n`;
  }
  return `${out}COMMIT;\n`;
}

const CRATER_MIGRATIONS = ["2022_03_06_070829_update_crater_version_606"];
const IS3_MIGRATIONS = [
  "2026_01_01_000000_consolidate_base_schema",
  "2026_09_27_190911_rename_customer_payment_storage",
];

function backup(
  migrations: string[],
  tables: Record<string, Row[]>,
  companyName = "Synthetic Co",
): Uint8Array {
  const sql = sqliteDump({
    migrations: migrations.map((m, i) => ({ id: i + 1, migration: m, batch: 1 })),
    settings: [{ id: 1, option: "version", value: "synthetic" }],
    companies: [{ id: 1, name: companyName, unique_hash: "synthetic01" }],
    company_settings: [{ id: 1, option: "currency", value: "1", company_id: 1 }],
    currencies: [{ id: 1, name: "US Dollar", code: "USD" }],
    customers: [{ id: 1, name: "Synthetic Customer", email: "c@example.com", company_id: 1 }],
    payment_methods: [{ id: 1, name: "Cash", company_id: 1 }],
    ...tables,
  });
  return buildZip([{ name: "db-dumps/sqlite-database.sql", data: sql }]);
}

/** An invoice row; amounts in cents. */
function inv(
  id: number,
  number: string,
  a: { sub: number; tax?: number; total: number; due: number },
  extra: Row = {},
): Row {
  return {
    id,
    invoice_number: number,
    invoice_date: "2026-11-01",
    due_date: "2026-11-15",
    status: "SENT",
    paid_status: a.due === 0 ? "PAID" : a.due < a.total ? "PARTIALLY_PAID" : "UNPAID",
    tax_per_item: "NO",
    discount_per_item: "NO",
    discount_type: "fixed",
    discount: 0,
    discount_val: 0,
    sub_total: a.sub,
    tax: a.tax ?? 0,
    total: a.total,
    due_amount: a.due,
    exchange_rate: 1,
    currency_id: 1,
    customer_id: 1,
    company_id: 1,
    ...extra,
  };
}

const line = (id: number, invoiceId: number, qty: number, price: number, name = "Work"): Row => ({
  id,
  invoice_id: invoiceId,
  recurring_invoice_id: null,
  name,
  quantity: qty,
  price,
  discount_val: 0,
  total: Math.round(qty * price),
  unit_name: "hours",
  company_id: 1,
});

const tax = (id: number, on: Row, name: string, percent: number, amount: number): Row => ({
  id,
  invoice_id: null,
  invoice_item_id: null,
  estimate_id: null,
  estimate_item_id: null,
  recurring_invoice_id: null,
  item_id: null,
  name,
  percent,
  amount,
  compound_tax: 0,
  ...on,
});

describe("synthetic backups", () => {
  test("cents, document and per item taxes, a discount after tax", async () => {
    const zip = backup(CRATER_MIGRATIONS, {
      invoices: [
        inv(1, "SYN1-1", { sub: 10000, tax: 2000, total: 12000, due: 12000 }),
        // Taxes per item, two on one line, and a fixed document discount that
        // the source takes off after tax.
        inv(
          2,
          "SYN1-2",
          { sub: 10999, tax: 2570, total: 12569, due: 12569 },
          { tax_per_item: "YES", discount_val: 1000 },
        ),
        inv(3, "SYN1-3", { sub: 12345, total: 12345, due: 12345 }),
      ],
      invoice_items: [
        line(1, 1, 2, 5000),
        line(2, 2, 1, 10000),
        line(3, 2, 3, 333, "Small parts"),
        line(4, 3, 1, 12345),
      ],
      taxes: [
        tax(1, { invoice_id: 1 }, "VAT", 20, 2000),
        tax(2, { invoice_item_id: 2 }, "VAT", 20, 2000),
        tax(3, { invoice_item_id: 2 }, "City", 5, 500),
        tax(4, { invoice_item_id: 3 }, "Reduced", 7, 70),
      ],
    });
    const p = (await post("/preview", zip)).body.data;
    expect(p.differences).toEqual([]);
    expect((await post("", zip)).status).toBe(200);

    expect(invoiceRow("SYN1-1")).toMatchObject({ subtotal: 100, tax_total: 20, total: 120 });
    expect(invoiceRow("SYN1-3")!.total).toBe(123.45);
    const two = invoiceRow("SYN1-2")!;
    expect(two.total).toBe(125.69);
    const lines = getDb()
      .query(
        "SELECT description, unit_price, unit, tax_id FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order",
      )
      .all(two.id) as any[];
    expect(lines.map((l) => [l.unit_price, l.unit])).toEqual([
      [100, "hours"],
      [3.33, "hours"],
      [-10, "piece"],
    ]);
    expect(lines[2].description).toBe("Discount");
    expect(lines[2].tax_id).toBeNull();
    const parts = getTaxComponents(lines[0].tax_id).map((t) => [t.name, t.rate]);
    expect(parts.sort()).toEqual([
      ["City", 5],
      ["VAT", 20],
    ]);
    expect(count("SELECT COUNT(*) AS n FROM product_units WHERE name = 'hours'")).toBe(1);
  });

  test("a compound tax cannot be matched, so nothing is imported", async () => {
    const zip = backup(CRATER_MIGRATIONS, {
      invoices: [inv(1, "SYN2-1", { sub: 10000, tax: 2600, total: 12600, due: 12600 })],
      invoice_items: [line(1, 1, 1, 10000)],
      taxes: [
        tax(1, { invoice_id: 1 }, "VAT", 20, 2000),
        { ...tax(2, { invoice_id: 1 }, "Surcharge", 5, 600), compound_tax: 1 },
      ],
    });
    const p = (await post("/preview", zip)).body.data;
    expect(p.can_import).toBe(false);
    expect(p.differences[0]).toMatchObject({
      number: "SYN2-1",
      field: "total",
      source: 126,
      reason: "compound_tax",
    });
    expect((await post("", zip)).status).toBe(409);
    expect(invoiceRow("SYN2-1")).toBeNull();
  });

  test("a date that does not exist is left out, and the day the row was made counts", async () => {
    const zip = backup(CRATER_MIGRATIONS, {
      invoices: [
        inv(
          1,
          "SYNDATE-1",
          { sub: 10000, total: 10000, due: 10000 },
          {
            invoice_date: "2026-02-30",
            due_date: "0000-00-00",
            created_at: "2026-03-02 08:15:00",
          },
        ),
      ],
      invoice_items: [line(1, 1, 1, 10000)],
    });
    expect((await post("", zip)).status).toBe(200);
    expect(invoiceRow("SYNDATE-1")).toMatchObject({ issue_date: "2026-03-02", due_date: null });
  });

  test("InvoiceShelf 3.x: one payment over two invoices, and a credit note", async () => {
    const zip = backup(IS3_MIGRATIONS, {
      invoices: [
        inv(1, "SYN3-1", { sub: 10000, total: 10000, due: 2500 }),
        inv(2, "SYN3-2", { sub: 5000, total: 5000, due: 0 }, { status: "COMPLETED" }),
        inv(3, "SYN3-3", { sub: 8000, total: 8000, due: 5000 }),
        // A draft credit note still lowers what the invoice owes in InvoiceShelf.
        inv(
          4,
          "SYN3-CN1",
          { sub: -3000, total: -3000, due: 0 },
          { type: "CREDIT_NOTE", related_invoice_id: 3, status: "DRAFT" },
        ),
      ],
      invoice_items: [
        line(1, 1, 1, 10000),
        line(2, 2, 1, 5000),
        line(3, 3, 1, 8000),
        line(4, 4, 1, -3000),
      ],
      customer_payments: [
        {
          id: 1,
          payment_number: "SYN3-PAY1",
          payment_date: "2026-11-10",
          amount: 12500,
          payment_method_id: 1,
          company_id: 1,
        },
      ],
      customer_payment_allocations: [
        { id: 1, payment_id: 1, invoice_id: 1, amount: 7500 },
        { id: 2, payment_id: 1, invoice_id: 2, amount: 5000 },
      ],
    });
    const p = (await post("/preview", zip)).body.data;
    expect(p.source.payment_shape).toBe("allocations");
    expect(p.differences).toEqual([]);
    expect((await post("", zip)).status).toBe(200);

    expect(invoiceRow("SYN3-1")).toMatchObject({ status: "overdue", amount_paid: 75 });
    expect(invoiceRow("SYN3-3")).toMatchObject({ status: "overdue", amount_paid: 0 });
    expect(invoiceRow("SYN3-2")).toMatchObject({ status: "paid", amount_paid: 50 });
    const note = invoiceRow("SYN3-CN1")!;
    expect(note).toMatchObject({ type: "credit_note", status: "sent", total: -30 });
    expect(note.reference_invoice_id).toBe(invoiceRow("SYN3-3")!.id);
    expect(
      getDb()
        .query("SELECT method, reference FROM payments WHERE invoice_id = ?")
        .get(invoiceRow("SYN3-1")!.id),
    ).toEqual({ method: "cash", reference: "SYN3-PAY1" });
  });

  test("a business in Germany, which can't record cash, keeps the cash payments of its old app", async () => {
    updateSettings({ company_country: "DE" });
    const zip = backup(CRATER_MIGRATIONS, {
      invoices: [inv(1, "SYN-DE-1", { sub: 7500, total: 7500, due: 0 })],
      invoice_items: [line(1, 1, 1, 7500)],
      payments: [
        {
          id: 1,
          payment_number: "SYN-DE-PAY1",
          payment_date: "2026-11-10",
          amount: 7500,
          invoice_id: 1,
          payment_method_id: 1,
          customer_id: 1,
          company_id: 1,
        },
      ],
    });
    expect((await post("", zip)).status).toBe(200);
    updateSettings({ company_country: "" });
    expect(
      getDb()
        .query("SELECT method FROM payments WHERE invoice_id = ?")
        .get(invoiceRow("SYN-DE-1")!.id),
    ).toEqual({ method: "cash" });
  });

  test("InvoiceShelf 3.x: a payment on a credit note is left out, with a warning", async () => {
    const zip = backup(IS3_MIGRATIONS, {
      invoices: [
        inv(1, "SYN3-7", { sub: 8000, total: 8000, due: 8000 }),
        inv(
          2,
          "SYN3-CN7",
          { sub: -3000, total: -3000, due: 0 },
          { type: "CREDIT_NOTE", status: "SENT" },
        ),
      ],
      invoice_items: [line(1, 1, 1, 8000), line(2, 2, 1, -3000)],
      customer_payments: [
        {
          id: 1,
          payment_number: "SYN3-PAY7",
          payment_date: "2026-11-10",
          amount: 3000,
          payment_method_id: 1,
          company_id: 1,
        },
      ],
      customer_payment_allocations: [{ id: 1, payment_id: 1, invoice_id: 2, amount: 3000 }],
    });
    const p = (await post("/preview", zip)).body.data;
    expect(p.warnings).toContainEqual({
      code: "credit_note_payments",
      count: 1,
      detail: "SYN3-CN7",
    });
    expect(p.counts).toMatchObject({ source: { payments: 1 }, inkvoice: { payments: 0 } });
    expect((await post("", zip)).status).toBe(200);
    expect(invoiceRow("SYN3-CN7")).toMatchObject({ status: "sent", amount_paid: 0 });
  });

  describe("custom fields", () => {
    const field = (id: number, on: string, label: string, type: string, extra: Row = {}): Row => ({
      id,
      label,
      name: label,
      model_type: on,
      type,
      options: "[]",
      order: id,
      company_id: 1,
      ...extra,
    });
    const answer = (fieldId: number, on: string, ownerId: number, type: string, own: Row): Row => ({
      id: fieldId * 100 + ownerId,
      custom_field_id: fieldId,
      type,
      custom_field_valuable_type: `Crater\\Models\\${on}`,
      custom_field_valuable_id: ownerId,
      company_id: 1,
      ...own,
    });
    const long = "x".repeat(501);
    const tables = {
      invoices: [inv(1, "SYN10-1", { sub: 4000, total: 4000, due: 4000 }, { notes: "Thanks" })],
      invoice_items: [line(1, 1, 1, 4000)],
      estimates: [
        {
          ...inv(1, "", { sub: 4000, total: 4000, due: 0 }),
          estimate_number: "SYN10-E1",
          estimate_date: "2026-11-01",
        },
      ],
      estimate_items: [{ ...line(2, 0, 1, 4000), estimate_id: 1 }],
      custom_fields: [
        field(11, "Invoice", "Region", "Dropdown", { options: '["North","South"]', order: 2 }),
        field(12, "Invoice", "Order no.", "Input", { order: 1 }),
        field(13, "Invoice", "Express", "Switch"),
        field(14, "Invoice", "Hours", "Number"),
        field(15, "Invoice", "Delivery", "Date"),
        field(16, "Invoice", "Project page", "Url"),
        field(17, "Invoice", "Pickup", "Time"),
        field(18, "Invoice", "Remarks", "TextArea"),
        // The same field on estimates is the same one here.
        field(19, "Estimate", "Order no.", "Input"),
        field(20, "Estimate", "Site", "Url"),
        field(21, "Expense", "Trip", "Input"),
        // In use by nothing, and there all the same.
        field(22, "Invoice", "Unused", "Input"),
      ],
      custom_field_values: [
        answer(11, "Invoice", 1, "Dropdown", { string_answer: "West" }),
        answer(12, "Invoice", 1, "Input", { string_answer: "PO-1" }),
        answer(13, "Invoice", 1, "Switch", { boolean_answer: 1 }),
        answer(14, "Invoice", 1, "Number", { number_answer: 12 }),
        answer(15, "Invoice", 1, "Date", { date_answer: "2026-12-01" }),
        answer(16, "Invoice", 1, "Url", { string_answer: "https://example.com/p" }),
        answer(17, "Invoice", 1, "Time", { time_answer: "09:30:00" }),
        answer(18, "Invoice", 1, "TextArea", { string_answer: long }),
        answer(12, "InvoiceItem", 1, "Input", { string_answer: "Line 7" }),
        answer(19, "Estimate", 1, "Input", { string_answer: "PO-2" }),
        answer(20, "Estimate", 1, "Url", { string_answer: "www.example.com" }),
      ],
    };

    test("become fields of ours, and what fits none stays in the notes", async () => {
      const zip = backup(CRATER_MIGRATIONS, tables);
      const p = (await post("/preview", zip)).body.data;
      expect(p.differences).toEqual([]);
      const before = listCustomFields("document").length;
      const { status, body } = await post("", zip);
      expect(status).toBe(200);
      // Region, Express, Hours, Delivery, Project page, Remarks, Order no., Site,
      // Unused, and one for the line.
      expect(p.will_create.custom_fields).toBe(10);
      expect(body.data.will_create.custom_fields).toBe(10);

      const invoice = invoiceRow("SYN10-1")!;
      expect(fieldsOf(invoice)).toEqual({
        region: "West",
        order_no: "PO-1",
        express: true,
        hours: 12,
        delivery: "2026-12-01",
        project_page: "https://example.com/p",
      });
      expect(invoice.notes).toBe(`Thanks\n\nPickup: 09:30:00\nRemarks: ${long}`);
      const quote = getDb()
        .query("SELECT * FROM quotes WHERE quote_number = 'SYN10-E1'")
        .get() as Row;
      expect(fieldsOf(quote as { custom_values: string })).toEqual({ order_no: "PO-2" });
      expect(quote.notes).toBe("Site: www.example.com");
      const item = getDb()
        .query("SELECT * FROM invoice_items WHERE invoice_id = ?")
        .get(invoice.id) as { custom_values: string; description: string };
      expect(fieldsOf(item)).toEqual({ order_no: "Line 7" });
      expect(item.description).toBe("Work");

      const made = listCustomFields("document").slice(before);
      expect(made.map((f) => f.label)).toEqual([
        "Order no.",
        "Region",
        "Express",
        "Hours",
        "Delivery",
        "Project page",
        "Remarks",
        "Site",
        "Unused",
      ]);
      // A choice that is gone there is not offered here either.
      expect(made[1].options).toEqual(["North", "South"]);
    });

    test("are found again by a second backup, under a new label too", async () => {
      const orderNo = listCustomFields("document").find((f) => f.key === "order_no")!;
      updateCustomField(orderNo.id, { label: "Purchase order", show_on_documents: true });
      const zip = backup(CRATER_MIGRATIONS, {
        ...tables,
        invoices: [inv(1, "SYN11-1", { sub: 4000, total: 4000, due: 4000 })],
        estimates: [],
        estimate_items: [],
      });
      const { status, body } = await post("", zip);
      expect(status).toBe(200);
      expect(body.data.will_create.custom_fields).toBe(0);
      const stored = JSON.parse(invoiceRow("SYN11-1")!.custom_values) as Row[];
      expect(stored.find((f) => f.key === "order_no")).toMatchObject({
        label: "Purchase order",
        value: "PO-1",
        show: true,
      });
    });

    test("over the limit go into the notes", async () => {
      const free = 20 - listCustomFields("document").filter((f) => !f.archived_at).length;
      const labels = Array.from({ length: free + 1 }, (_, i) => `Extra ${i + 1}`);
      const zip = backup(CRATER_MIGRATIONS, {
        invoices: [inv(1, "SYN12-1", { sub: 4000, total: 4000, due: 4000 })],
        invoice_items: [line(1, 1, 1, 4000)],
        custom_fields: labels.map((label, i) => field(i + 30, "Invoice", label, "Input")),
        custom_field_values: labels.map((_, i) =>
          answer(i + 30, "Invoice", 1, "Input", { string_answer: `v${i + 1}` }),
        ),
      });
      expect((await post("", zip)).status).toBe(200);
      const invoice = invoiceRow("SYN12-1")!;
      expect(Object.keys(fieldsOf(invoice))).toHaveLength(free);
      expect(invoice.notes).toBe(`Extra ${free + 1}: v${free + 1}`);
    });
  });

  test("custom fields on a payment go into its notes", async () => {
    const zip = backup(CRATER_MIGRATIONS, {
      invoices: [inv(1, "SYN5-1", { sub: 4000, total: 4000, due: 0 })],
      invoice_items: [line(1, 1, 1, 4000)],
      payments: [
        {
          id: 1,
          payment_number: "SYN5-PAY1",
          payment_date: "2026-11-04",
          amount: 4000,
          invoice_id: 1,
          notes: "<p>Paid at the counter</p>",
          company_id: 1,
        },
      ],
      custom_fields: [
        { id: 1, label: "Receipt no.", name: "receipt_no", type: "Input", company_id: 1 },
      ],
      custom_field_values: [
        {
          id: 1,
          custom_field_id: 1,
          type: "Input",
          string_answer: "R-77",
          custom_field_valuable_type: "Crater\\Models\\Payment",
          custom_field_valuable_id: 1,
          company_id: 1,
        },
      ],
    });
    expect((await post("", zip)).status).toBe(200);
    const note = getDb()
      .query("SELECT notes FROM payments WHERE reference = 'SYN5-PAY1'")
      .get() as { notes: string };
    expect(note.notes).toBe("Paid at the counter\n\nReceipt no.: R-77");
  });

  describe("schedules that stop", () => {
    const schedule = (id: number, extra: Row): Row => ({
      id,
      starts_at: "2026-01-31 00:00:00",
      next_invoice_at: "2099-01-31 00:00:00",
      frequency: "0 0 31 * *",
      status: "ACTIVE",
      send_automatically: 1,
      tax_per_item: "NO",
      discount_per_item: "NO",
      discount: 0,
      discount_val: 0,
      sub_total: 10000,
      tax: 0,
      total: 10000,
      exchange_rate: 1,
      currency_id: 1,
      customer_id: 1,
      company_id: 1,
      ...extra,
    });
    const tables = {
      invoices: [
        inv(1, "SYN9-1", { sub: 10000, total: 10000, due: 10000 }, { recurring_invoice_id: 1 }),
        inv(2, "SYN9-2", { sub: 10000, total: 10000, due: 10000 }, { recurring_invoice_id: 2 }),
      ],
      recurring_invoices: [
        // 4 in all and 1 made: 3 to come. 1 of 1: none. Then limits by date,
        // one ahead and two behind the next run, and no limit.
        schedule(1, { limit_by: "COUNT", limit_count: 4 }),
        schedule(2, { limit_by: "COUNT", limit_count: 1 }),
        schedule(3, { limit_by: "DATE", limit_date: "2099-06-30" }),
        schedule(4, { limit_by: "DATE", limit_date: "2099-01-30" }),
        schedule(5, {
          limit_by: "DATE",
          limit_date: "2026-03-31",
          next_invoice_at: "2026-03-31 00:00:00",
        }),
        schedule(6, { limit_by: "NONE", limit_count: 3 }),
        // Its next date has passed, so the count starts from today.
        schedule(7, {
          limit_by: "COUNT",
          limit_count: 2,
          next_invoice_at: "2026-01-31 00:00:00",
          frequency: "0 0 * * *",
        }),
      ],
      invoice_items: [
        line(1, 1, 1, 10000),
        line(2, 2, 1, 10000),
        ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({
          ...line(10 + n, 0, 1, 10000),
          invoice_id: null,
          recurring_invoice_id: n,
        })),
      ],
    };
    const zip = backup(CRATER_MIGRATIONS, tables, "Schedules Co");
    const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const imported = (n: number) =>
      getDb()
        .query(
          `SELECT r.id, r.status, r.next_run_date, r.end_date, r.total_generated
           FROM recurring_invoices r JOIN invoices i ON i.id = r.template_invoice_id
           WHERE i.invoice_number = ?`,
        )
        .get(`DRAFT-REC-synthetic01-${n}`) as Record<string, any>;

    test("a number of invoices becomes an end date, and the preview says which", async () => {
      const p = (await post("/preview", zip)).body.data;
      expect(p.can_import).toBe(true);
      expect(p.warnings).toContainEqual({
        code: "recurring_count_limit",
        count: 2,
        detail: `#1 (2099-03-31), #7 (${tomorrow()})`,
      });
      expect((await post("", zip)).status).toBe(200);
      expect(imported(1)).toMatchObject({
        status: "paused",
        next_run_date: "2099-01-31",
        end_date: "2099-03-31",
      });
      expect(imported(7)).toMatchObject({
        status: "paused",
        next_run_date: "2026-01-31",
        end_date: tomorrow(),
      });
    });

    test("a limit already used up leaves the schedule completed", () => {
      for (const n of [2, 4, 5]) expect(imported(n).status).toBe("completed");
    });

    test("an end date ahead and no limit stay as they are", () => {
      expect(imported(3)).toMatchObject({ status: "paused", end_date: "2099-06-30" });
      expect(imported(6)).toMatchObject({ status: "paused", end_date: null });
    });

    test("once resumed, as many invoices follow as the source had left", async () => {
      for (const [n, left] of [
        [1, 3],
        [7, 2],
      ]) {
        const { id } = imported(n);
        expect(resumeRecurring(id)).toBe(true);
        for (let i = 0; i < 6; i++) await generateInvoice(id);
        expect(imported(n)).toMatchObject({ status: "completed", total_generated: left });
      }
    });
  });

  test("an invoice its credit note settles in full is not overdue", async () => {
    const zip = backup(IS3_MIGRATIONS, {
      invoices: [
        inv(1, "SYN6-1", { sub: 9000, total: 9000, due: 0 }),
        inv(
          2,
          "SYN6-CN1",
          { sub: -9000, total: -9000, due: 0 },
          { type: "CREDIT_NOTE", related_invoice_id: 1 },
        ),
      ],
      invoice_items: [line(1, 1, 1, 9000), line(2, 2, 1, -9000)],
      customer_payments: [],
      customer_payment_allocations: [],
    });
    expect((await post("", zip)).status).toBe(200);
    expect(invoiceRow("SYN6-1")!.status).toBe("sent");
  });

  test("names match whatever their case, and two products of one name become one", async () => {
    getDb().run("INSERT INTO customers (id, name) VALUES ('oezil', 'ÖZIL GMBH')");
    const zip = backup(CRATER_MIGRATIONS, {
      customers: [{ id: 1, name: "Özil GmbH", company_id: 1 }],
      items: [
        { id: 1, name: "Käse", price: 500, company_id: 1 },
        { id: 2, name: "KÄSE", price: 700, company_id: 1 },
      ],
      invoices: [inv(1, "SYN7-1", { sub: 1000, total: 1000, due: 1000 })],
      invoice_items: [line(1, 1, 1, 1000)],
    });
    const { body } = await post("", zip);
    expect(body.data.will_create).toMatchObject({ customers: 0, products: 1, invoices: 1 });
    expect(invoiceRow("SYN7-1")!.customer_id).toBe("oezil");
  });

  test("a failure halfway rolls the whole import back", async () => {
    const zip = backup(
      CRATER_MIGRATIONS,
      {
        customers: [{ id: 1, name: "Rollback Customer", company_id: 1 }],
        invoices: [
          inv(1, "SYN4-1", { sub: 1000, total: 1000, due: 0 }),
          inv(2, "SYN4-2", { sub: 2000, total: 2000, due: 0 }),
        ],
        invoice_items: [line(1, 1, 1, 1000), line(2, 2, 1, 2000)],
        payments: [
          {
            id: 1,
            payment_number: "R1",
            payment_date: "2026-11-02",
            amount: 1000,
            invoice_id: 1,
            company_id: 1,
          },
          {
            id: 2,
            payment_number: "R2",
            payment_date: "2026-11-03",
            amount: 2000,
            invoice_id: 2,
            company_id: 1,
          },
        ],
      },
      "Rollback Co",
    );
    const real = paymentService.recordPayment;
    let calls = 0;
    const spy = spyOn(paymentService, "recordPayment").mockImplementation((id, data) => {
      calls++;
      return calls === 2 ? { success: false, error: "simulated failure" } : real(id, data);
    });
    try {
      const run = await post("", zip);
      expect(run.status).toBe(400);
      expect(run.body.error).toBe("A payment could not be imported");
      expect(run.body.errors).toEqual({ payments: ["SYN4-2: simulated failure"] });
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(2);
    expect(invoiceRow("SYN4-1")).toBeNull();
    expect(count("SELECT COUNT(*) AS n FROM customers WHERE name = 'Rollback Customer'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM payments WHERE reference = 'R1'")).toBe(0);
  });
});

describe("limits", () => {
  const defaults = backupImportLimits();
  afterEach(() => {
    setBackupImportLimits(defaults);
    setBackupImportCheck(null);
  });
  const zip = backup(CRATER_MIGRATIONS, {
    customers: [{ id: 1, name: "Limited Customer", company_id: 1 }],
    invoices: [inv(1, "LIM-1", { sub: 2000, total: 2000, due: 0 })],
    invoice_items: [line(1, 1, 1, 1500), line(2, 1, 1, 500)],
    payments: [
      {
        id: 1,
        payment_number: "L1",
        payment_date: "2026-11-02",
        amount: 2000,
        invoice_id: 1,
        company_id: 1,
      },
    ],
  });
  const nothingLeft = () => {
    expect(invoiceRow("LIM-1")).toBeNull();
    expect(count("SELECT COUNT(*) AS n FROM customers WHERE name = 'Limited Customer'")).toBe(0);
  };

  test("the app is told how large a backup can be", async () => {
    const sizes = async () =>
      ((await (await app.request("/api/v1/public/config")).json()) as any).data.limits;
    expect(await sizes()).toEqual({
      backup_import_bytes: 100 * 1024 * 1024,
      backup_import_database_bytes: 512 * 1024 * 1024,
    });
    setBackupImportLimits({ zipBytes: 5 * 1024 * 1024 });
    expect((await sizes()).backup_import_bytes).toBe(5 * 1024 * 1024);
  });

  test("a zip over the limit", async () => {
    setBackupImportLimits({ zipBytes: zip.length - 1 });
    for (const step of ["/preview", ""] as const) {
      const { status, body } = await post(step, zip);
      expect(status).toBe(413);
      expect(body.code).toBe("BACKUP_TOO_LARGE");
    }
    setBackupImportLimits({ zipBytes: zip.length });
    expect((await post("/preview", zip)).status).toBe(200);
  });

  test("a database over the limit once unpacked", async () => {
    setBackupImportLimits({ databaseBytes: 1000 });
    const { status, body } = await post("/preview", zip);
    expect(status).toBe(413);
    expect(body.code).toBe("BACKUP_DATABASE_TOO_LARGE");
  });

  test("more records than the limit: the preview says how many, the import writes none", async () => {
    // The customer, the invoice with two lines and its payment.
    setBackupImportLimits({ records: 4 });
    const refusal = { code: "BACKUP_TOO_MANY_RECORDS", records: 5, limit: 4 };
    const preview = await post("/preview", zip);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({ can_import: false, counts: null, refusal });
    const run = await post("", zip);
    expect(run.status).toBe(413);
    expect(run.body).toMatchObject({ success: false, ...refusal });
    nothingLeft();
    setBackupImportLimits({ records: 5 });
    expect((await post("/preview", zip)).body.data).toMatchObject({
      can_import: true,
      refusal: null,
    });
  });

  test("more documents than the limit", async () => {
    setBackupImportLimits({ documents: 0 });
    const refusal = { code: "BACKUP_TOO_MANY_DOCUMENTS", documents: 1, limit: 0 };
    const { body } = await post("/preview", zip);
    expect(body.data).toMatchObject({ can_import: false, counts: null, refusal });
    expect((await post("", zip)).status).toBe(413);
    nothingLeft();
    setBackupImportLimits({ documents: 1 });
    expect((await post("/preview", zip)).body.data.refusal).toBeNull();
  });

  test("a check sees the result and can refuse it, and nothing stays", async () => {
    const seen: unknown[] = [];
    setBackupImportCheck((created) => {
      seen.push([created.invoices, created.customers, invoiceRow("LIM-1")?.status]);
      return {
        status: 402,
        body: { error: "One customer too many", code: "PLAN_LIMIT", limit: 0 },
      };
    });
    const preview = await post("/preview", zip);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({
      can_import: false,
      refusal: { code: "PLAN_LIMIT", limit: 0 },
      will_create: { invoices: 1, customers: 1 },
      differences: [],
    });
    const run = await post("", zip);
    expect(run.status).toBe(402);
    expect(run.body).toEqual({
      success: false,
      error: "One customer too many",
      code: "PLAN_LIMIT",
      limit: 0,
    });
    expect(seen).toEqual([
      [1, 1, "paid"],
      [1, 1, "paid"],
    ]);
    nothingLeft();
  });
});

describe("guards", () => {
  test("needs the right to create invoices", async () => {
    const res = await post("/preview", fixture("crater-6.0.6-mysql-dbonly"), "1", viewerToken);
    expect(res.status).toBe(403);
  });

  test("needs a file", async () => {
    const res = await app.request("/api/v1/invoices/import/backup/preview", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: new FormData(),
    });
    expect(res.status).toBe(400);
  });

  test("a zip with a path out of its folder is refused before anything is read", async () => {
    const zip = buildZip([
      { name: "db-dumps/x.sql", data: "SELECT 1;" },
      { name: "../../etc/cron.d/x", data: "* * * * * root id" },
    ]);
    const res = await post("/preview", zip);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BACKUP_UNREADABLE");
  });

  test("something that is not a backup", async () => {
    const res = await post("/preview", new TextEncoder().encode("not a zip"));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("BACKUP_UNREADABLE");
  });
});
