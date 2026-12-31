// Importing Invoice Ninja backups end to end, through the routes.
//
// The two backups in fixtures/backup-import/ are from the backup feature of
// Invoice Ninja 5.14.1 and 5.10.55, on local Docker installs filled over its API
// with the same invented data. Every key and login in them says NOT-A-KEY. The
// .expected.json next to each lists the total and the open amount Invoice Ninja
// showed. The older version works out some amounts differently, so the two are
// not the same. What they do not cover is built below, from a small backup.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { JsonError, parseMembers } from "../services/backup-import/json-members";
import { ninjaCountry, ninjaCurrency } from "../services/backup-import/readers/invoiceninja-ids";
import { freeCredit } from "../services/customer-account";
import { openAmount } from "../services/open-amount";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";
import { logger } from "../utils/logger";
import { buildZip } from "../utils/zip";

const TEST_DB = "./data/test-invoice-ninja-import.db";
const FIXTURES = join(import.meta.dir, "fixtures", "backup-import");
const LOCALES = join(import.meta.dir, "../../../frontend/src/i18n/locales");
const VERSIONS = ["5.14.1", "5.10.55"];

let app: Hono;
let token = "";
/** Everything that was logged since the last test began. */
let logged: string[] = [];
let spies: { mockRestore(): void }[] = [];

const zipOf = (version: string) =>
  new Uint8Array(readFileSync(join(FIXTURES, `invoice-ninja-${version}.zip`)));

interface Expected {
  invoices: { number: string; currency: string; status_id: number; total: string; open: string }[];
  customers: { name: string; total: string; open: string }[];
  credits: { number: string; total: string; left: string }[];
  quotes: { number: string; status_id: number; total: string; due: string }[];
  skipped: [string, string][];
}
const expectedOf = (version: string) =>
  JSON.parse(
    readFileSync(join(FIXTURES, `invoice-ninja-${version}.expected.json`), "utf8"),
  ) as Expected;

async function post(
  path: "/preview" | "",
  zip: Uint8Array,
): Promise<{ status: number; body: any }> {
  const form = new FormData();
  form.append("backup", new File([zip.slice()], "backup.zip", { type: "application/zip" }));
  const res = await app.request(`/api/v1/invoices/import/backup${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

const all = (sql: string, ...params: (string | number)[]) =>
  getDb()
    .query(sql)
    .all(...params) as Record<string, any>[];
const one = (sql: string, ...params: (string | number)[]) => all(sql, ...params)[0];
const invoice = (number: string) => one("SELECT * FROM invoices WHERE invoice_number = ?", number);
const linesOf = (number: string) =>
  all(
    `SELECT l.* FROM invoice_items l JOIN invoices i ON i.id = l.invoice_id
      WHERE i.invoice_number = ? ORDER BY l.sort_order`,
    number,
  );
const customer = (name: string) => one("SELECT * FROM customers WHERE name = ?", name);
const cents = (n: number) => Math.round(n * 100) / 100;

async function freshDatabase() {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ base_currency: "EUR", default_currency: "EUR" });
  token = createToken(one("SELECT id FROM users WHERE username = 'admin'").id, "ninja", []).token;
}

beforeAll(async () => {
  // The quotes in the backups run out on 2026-12-31.
  setSystemTime(new Date("2026-12-24T10:00:00Z"));
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  spies = (["debug", "info", "warn", "error"] as const).map((level) =>
    spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(" "));
    }),
  );
  await freshDatabase();
  app = createApp();
});

beforeEach(() => {
  logged = [];
});

afterAll(() => {
  setSystemTime();
  for (const spy of spies) spy.mockRestore();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe.each(VERSIONS)("a backup of Invoice Ninja %s", (version) => {
  const isNew = version === "5.14.1";
  const expected = expectedOf(version);
  const COUNTS = {
    customers: 9,
    products: 5,
    invoices: 43,
    payments: 11,
    quotes: isNew ? 7 : 8,
    recurring: 7,
    expenses: 7,
    recurring_expenses: 1,
  };

  beforeAll(freshDatabase);

  test("the preview matches the backup and says what does not come over", async () => {
    const { status, body } = await post("/preview", zipOf(version));
    expect(status).toBe(200);
    const p = body.data;
    expect(p.source).toMatchObject({ app: "invoiceninja", version, dialect: "json" });
    expect(p.company).toMatchObject({ name: "Nordlicht Design GmbH", currency: "EUR" });
    expect(p.counts.source).toEqual(COUNTS);
    expect(p.counts.inkvoice).toEqual(COUNTS);
    expect(p.differences).toEqual([]);
    expect(p.can_import).toBe(true);
    const warnings = Object.fromEntries(
      p.warnings.map((w: any) => [w.code, w.detail ? `${w.count}: ${w.detail}` : `${w.count}`]),
    );
    expect(warnings).toEqual({
      skipped_deleted: "5",
      skipped_carts: "1",
      void_with_payments: "1: RE-2026-0022 (50.00 EUR)",
      deposit_requests: "1: RE-2026-0025",
      internal_notes: "1: RE-2026-0001",
      recurring_placeholders: "2: 0001, 0003",
      expense_tax_amount: "1: 0004",
      files_not_imported: "1",
      time_not_imported: "7",
      purchase_orders_not_imported: "1",
      on_account: "2: Blue Ocean Inc. 20.00 USD, Blue Ocean Inc. 55.00 USD",
      rate_unknown: "15: CAD, USD, JPY, KWD",
      recurring_count_limit: expect.stringMatching(/^1: #0003 \(\d{4}-01-15\)$/),
      // The older version took both taxes of a price out one after the other.
      ...(!isNew && { tax_differs: "1: RE-2026-0008" }),
    });
    for (const language of ["en", "de", "fr", "es", "tr"]) {
      const texts = JSON.parse(readFileSync(join(LOCALES, `${language}.json`), "utf8")).import;
      for (const code of Object.keys(warnings)) expect(texts).toHaveProperty(`backup_warn_${code}`);
    }
    expect(all("SELECT id FROM invoices")).toEqual([]);
  });

  test("every invoice, credit and quote has the total and the open amount of the backup", async () => {
    const run = await post("", zipOf(version));
    expect(run.status).toBe(200);
    expect(run.body.data.imported).toBe(true);

    const ours = (number: string) => {
      const row = invoice(number);
      const counts = row.status !== "draft" && row.status !== "voided";
      return { total: row.total, open: counts ? cents(openAmount(row as any)) : 0 };
    };
    for (const e of expected.invoices) {
      expect({ number: e.number, ...ours(e.number) }).toEqual({
        number: e.number,
        total: cents(Number(e.total)),
        open: cents(Number(e.open)),
      });
      expect(invoice(e.number).currency).toBe(e.currency);
    }
    for (const e of expected.credits) {
      expect(invoice(e.number)).toMatchObject({ type: "credit_note", total: -Number(e.total) });
    }
    for (const e of expected.quotes) {
      const row = one("SELECT * FROM quotes WHERE quote_number = ?", e.number);
      expect({ number: e.number, total: row.total, until: row.valid_until }).toEqual({
        number: e.number,
        total: Number(e.total),
        until: e.due,
      });
    }
    for (const [number] of expected.skipped) expect(invoice(number)).toBeUndefined();
    expect(customer("Gelöschter Kunde AG")).toBeUndefined();

    for (const e of expected.customers) {
      const rows = all(
        `SELECT i.* FROM invoices i JOIN customers c ON c.id = i.customer_id
          WHERE c.name = ? AND i.type = 'invoice' AND i.status != 'draft'`,
        e.name,
      );
      expect({
        name: e.name,
        total: cents(rows.reduce((sum, r) => sum + r.total, 0)),
        open: cents(rows.reduce((sum, r) => sum + ours(r.invoice_number).open, 0)),
      }).toEqual({ name: e.name, total: cents(+e.total), open: cents(+e.open) });
    }
  });

  test("invoices keep their state, and what was cancelled its payments", () => {
    const status = (number: string) => invoice(number).status;
    expect(status("RE-2026-0024")).toBe("draft");
    expect(status("RE-2026-0002")).toBe("paid");
    expect(status("RE-2026-0021")).toBe("voided");
    expect(invoice("RE-2026-0022")).toMatchObject({ status: "voided", amount_paid: 50 });
    // Archived there, with a customer who is.
    expect(status("RE-2026-0028")).toBe("paid");
    // Refunds: 200 of 904.40, and all of 107.
    expect(invoice("RE-2026-0018").amount_paid).toBe(704.4);
    expect(invoice("RE-2026-0019").amount_paid).toBe(0);
    // Reversed: its credit note names it, and what was paid is free again.
    expect(invoice("GS-2026-0004").reference_invoice_id).toBe(invoice("RE-2026-0023").id);
    expect(invoice("RE-2026-0023")).toMatchObject({ status: "paid", amount_paid: 226.1 });
  });

  test("each customer has the credit left that they had", () => {
    const credit = (name: string) => cents(freeCredit(customer(name).id, "2026-12-31"));
    expect(credit("Müller & Söhne GmbH")).toBe(339.15);
    expect(credit("Café Größe")).toBe(43.99);
    const payment = one("SELECT * FROM payments WHERE invoice_id = ?", invoice("RE-2026-0038").id);
    expect(payment).toMatchObject({ amount: 226.1, method: "credit", payment_date: "2026-11-05" });
  });

  test("payments keep their method, reference and notes", () => {
    const payment = (number: string) =>
      one("SELECT * FROM payments WHERE invoice_id = ?", invoice(number).id);
    expect(payment("RE-2026-0002")).toMatchObject({
      method: "bank_transfer",
      reference: "SEPA 4711",
    });
    expect(payment("RE-2026-0015")).toMatchObject({
      amount: 100,
      method: "cash",
      reference: "0002",
      notes: "bar bezahlt\n\nBeleg: Quittung 5",
    });
    // One payment for two invoices.
    expect(payment("RE-2026-0016").reference).toBe("Sammelzahlung");
    expect(payment("RE-2026-0017").reference).toBe("Sammelzahlung");
  });

  test("a surcharge becomes a line with the tax the total has in it", () => {
    const surcharges = (number: string) =>
      linesOf(number)
        .slice(-2)
        .map((l) => [l.description, l.line_total, l.tax_rate]);
    expect(surcharges("RE-2026-0013")).toEqual([
      ["Versand", 15, 19],
      // Marked as not taxed. The older version taxed it nevertheless.
      ["Rabattgebühr", 4.5, isNew ? 0 : 19],
    ]);
    expect(surcharges("RE-2026-0014")).toEqual([
      ["Versand", 15, 19],
      ["Rabattgebühr", 4.5, 0],
    ]);
  });

  test("lines, discounts and texts", () => {
    expect(linesOf("RE-2026-0032").map((l) => [l.kind, l.description, l.line_total])).toEqual([
      ["item", "DESIGN\nDesign", 500],
      ["item", "Gutschein", -50],
      ["item", "Rückgabe", -20],
      ["text", "Nur ein Text ohne Preis", 0],
    ]);
    expect(invoice("RE-2026-0003")).toMatchObject({ discount_type: "amount", discount_value: 50 });
    // HTML becomes text, Markdown stays as it is.
    expect(linesOf("RE-2026-0033").map((l) => l.description)).toEqual([
      "FREI\nZeile fett\n- eins\n- zwei",
      "# Titel\n**Markdown** `code`",
    ]);
    expect(linesOf("RE-2026-0034")[1].description).toBe("Late fee added");
    expect(invoice("RE-2026-0001")).toMatchObject({
      notes: "Öffentliche Notiz\n\nFußzeile",
      payment_terms: "Zahlbar in 14 Tagen",
    });
    // What was only for the seller's eyes is on no document.
    const texts = JSON.stringify(all("SELECT * FROM invoices"));
    expect(texts).toContain("Öffentliche Notiz");
    expect(texts).not.toContain("Private Notiz");
  });

  test("a tax of 0 % keeps its reason", () => {
    const [line] = linesOf("RE-2026-0035");
    expect(one("SELECT * FROM tax_definitions WHERE id = ?", line.tax_id)).toMatchObject({
      name: "Reverse Charge",
      rate: 0,
      category_code: "AE",
    });
  });

  test("quotes keep their state, and the invoice they became", () => {
    const quote = (n: number) =>
      one("SELECT * FROM quotes WHERE quote_number = ?", `AN-2026-000${n}`);
    expect([1, 2, 3, 4, 5].map((n) => quote(n).status)).toEqual([
      "draft",
      "sent",
      "accepted",
      "converted",
      "rejected",
    ]);
    expect(quote(4).converted_invoice_id).toBe(invoice("RE-2026-0040").id);
    expect(quote(isNew ? 8 : 6).status).toBe("expired");
    const options = all(
      "SELECT is_optional, line_total FROM quote_items WHERE quote_id = ? ORDER BY sort_order",
      quote(2).id,
    );
    // The older version charged an option like any other line.
    expect(options).toEqual([
      { is_optional: 0, line_total: 760 },
      { is_optional: isNew ? 1 : 0, line_total: 300 },
    ]);
    // 10 off prices with tax.
    expect(quote(isNew ? 6 : 7)).toMatchObject({ total: 109, tax_total: 17.4 });
  });

  test("schedules come in paused, and nothing is sent", () => {
    const rows = all("SELECT * FROM recurring_invoices ORDER BY frequency, interval_value");
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.auto_send === 0 && r.status !== "active")).toBe(true);
    expect(new Set(rows.map((r) => `${r.interval_value} ${r.frequency}`))).toEqual(
      new Set([
        "1 daily",
        "1 weekly",
        "4 weekly",
        "1 monthly",
        "3 monthly",
        "1 yearly",
        "2 yearly",
      ]),
    );
    expect(one("SELECT * FROM recurring_expenses")).toMatchObject({
      status: "paused",
      frequency: "monthly",
      interval_value: 1,
      next_run_date: "2027-01-05",
      category: "Software & Abos",
      // 29.90 with 19 % in it.
      amount: 25.13,
    });
  });

  test("customers have their contacts, numbers and own fields", () => {
    const mueller = customer("Müller & Söhne GmbH");
    expect(mueller).toMatchObject({
      contact_person: "Jürgen Müller",
      email: "juergen@example.org",
      extra_emails: "buchhaltung@example.org",
      country: "DE",
      currency: "EUR",
      tax_id: "DE987654321",
    });
    expect(mueller.notes).toContain("ID number: K-1001");
    expect(mueller.notes).toContain("Buch Haltung, buchhaltung@example.org");
    expect(JSON.parse(mueller.custom_values).map((f: any) => [f.label, f.value])).toContainEqual([
      "Premium",
      true,
    ]);
    // No company name: the contact is the customer.
    expect(customer("Çağrı Yılmaz")).toMatchObject({ country: "TR", contact_person: null });
    expect(customer("京都 Trading 株式会社").currency).toBe("JPY");
    expect(customer("Blue Ocean Inc.").notes).toContain(
      "Paid on account: 20.00 USD (0006, 2026-10-12); 55.00 USD (0007, 2026-10-12)",
    );
    const [line] = linesOf("RE-2026-0037");
    expect(JSON.parse(line.custom_values).map((f: any) => f.label)).toContain("Farbe");
  });

  test("expenses have their vendor, tax, currency and invoice", () => {
    const expense = (number: string) =>
      one("SELECT * FROM expenses WHERE notes LIKE ?", `%Expense number: ${number}%`);
    expect(expense("0001")).toMatchObject({
      vendor: "Bahn AG",
      category: "Reisekosten",
      description: "Fahrt nach München",
      total: 120.5,
    });
    expect(expense("0001").notes).toContain("Paid: 2026-10-09, Card");
    // 19 % on top of 100, and 19 % in 119.
    expect(expense("0002")).toMatchObject({ amount: 100, total: 119 });
    expect(expense("0003")).toMatchObject({ amount: 100, total: 119 });
    expect(expense("0004")).toMatchObject({ total: 118.5, tax_id: null });
    expect(expense("0006")).toMatchObject({ currency: "USD", exchange_rate: 0.92 });
    expect(expense("0007")).toMatchObject({
      is_billable: 1,
      billed_invoice_id: invoice("RE-2026-0041").id,
    });
    expect(all("SELECT id FROM expenses")).toHaveLength(7);
  });

  test("importing it again adds nothing", async () => {
    const tables = ["customers", "products", "invoices", "payments", "quotes", "expenses"];
    const rows = () => tables.map((t) => one(`SELECT count(*) AS n FROM ${t}`).n);
    const before = rows();
    const run = await post("", zipOf(version));
    expect(run.status).toBe(200);
    expect(run.body.data.differences).toEqual([]);
    expect(Object.values(run.body.data.will_create).every((n) => n === 0)).toBe(true);
    expect(run.body.data.existing).toEqual({
      invoices: COUNTS.invoices,
      quotes: COUNTS.quotes,
      recurring: 7,
      expenses: 7,
      recurring_expenses: 1,
    });
    expect(rows()).toEqual(before);
  });

  test("no key or login of the backup is stored, logged or answered", async () => {
    const preview = await post("/preview", zipOf(version));
    const run = await post("", zipOf(version));
    const tables = all("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name);
    expect(tables).toContain("customers");
    const stored = tables.map((t) => JSON.stringify(all(`SELECT * FROM "${t}"`))).join("\n");
    expect(stored).toContain("Müller & Söhne GmbH");
    const answered = JSON.stringify([preview.body, run.body]);
    expect(logged.length).toBeGreaterThan(0);
    for (const text of [stored, answered, logged.join("\n")]) {
      expect(text).not.toContain("NOT-A-KEY");
      expect(text).not.toContain("owner@example");
      expect(text).not.toContain("FAKECOMPANY");
    }
  });
});

// ---- Small backups ---------------------------------------------------------------

/** A company with one customer, and what a test puts next to them. */
const backup = (more: Record<string, unknown> = {}): Record<string, unknown> => ({
  app_version: "5.12.0",
  activities: [],
  users: [{ email: "owner@example.com", password: "NOT-A-KEY" }],
  clients: [
    { id: 1, hashed_id: "c1", name: "Acme", settings: { currency_id: "3" }, is_deleted: 0 },
  ],
  company: {
    company_key: "small",
    settings: { name: "Small Co", currency_id: "3" },
    custom_fields: { surcharge1: "Shipping" },
  },
  ...more,
});
const zipFrom = (data: unknown) =>
  buildZip([{ name: "backup.json", data: typeof data === "string" ? data : JSON.stringify(data) }]);

let nextId = 1;
const line = (cost: number, more: Record<string, unknown> = {}) => ({
  product_key: "",
  notes: "Work",
  quantity: 1,
  cost,
  discount: 0,
  is_amount_discount: false,
  line_total: cost,
  type_id: "1",
  tax_name1: "",
  tax_rate1: 0,
  ...more,
});
const doc = (number: string, more: Record<string, unknown> = {}) => {
  const id = nextId++;
  return {
    id,
    hashed_id: `h${id}`,
    client_id: "c1",
    number,
    status_id: 2,
    date: "2026-05-04",
    line_items: [line(100)],
    amount: "100.000000",
    balance: "100.000000",
    exchange_rate: "1.000000",
    total_taxes: "0.000000",
    is_deleted: false,
    ...more,
  };
};

describe("cases the two backups do not have", () => {
  beforeAll(freshDatabase);

  test("a discount lowers the lines only, not the surcharge", async () => {
    // 200 less 10 %, plus 15 shipping, all with 19 %: 195 + 37.05.
    const zip = zipFrom(
      backup({
        invoices: [
          doc("D-1", {
            line_items: [line(200, { tax_name1: "VAT", tax_rate1: 19 })],
            discount: 10,
            custom_surcharge1: "15.000000",
            custom_surcharge_tax1: true,
            total_taxes: "37.050000",
            amount: "232.050000",
            balance: "232.050000",
          }),
        ],
      }),
    );
    const { body } = await post("", zip);
    expect(body.data.differences).toEqual([]);
    expect(linesOf("D-1").map((l) => [l.description, l.line_total, l.tax_rate])).toEqual([
      ["Work", 200, 19],
      ["Discount", -20, 19],
      ["Shipping", 15, 19],
    ]);
    expect(invoice("D-1")).toMatchObject({ total: 232.05, tax_total: 37.05, discount_value: 0 });
  });

  test("a total that Inkvoice cannot reach is shown and not imported", async () => {
    const zip = zipFrom(
      backup({ invoices: [doc("X-1", { amount: "130.000000", balance: "130.000000" })] }),
    );
    const { body } = await post("/preview", zip);
    expect(body.data.can_import).toBe(false);
    expect(body.data.differences).toContainEqual(
      expect.objectContaining({ number: "X-1", field: "total", source: 130, inkvoice: 100 }),
    );
    expect((await post("", zip)).status).toBe(409);
    expect(invoice("X-1")).toBeUndefined();
  });

  test("a payment of money and credit becomes two", async () => {
    const paid = doc("P-1", { status_id: 4, balance: "0.000000" });
    const credit = doc("C-1", {
      status_id: 4,
      line_items: [line(30)],
      amount: "30.000000",
      balance: "0.000000",
    });
    const zip = zipFrom(
      backup({
        invoices: [paid],
        credits: [credit],
        payments: [
          {
            id: 1,
            hashed_id: "p1",
            client_id: "c1",
            number: "0001",
            date: "2026-05-10",
            status_id: 4,
            type_id: 13,
            amount: "70.000000",
            refunded: "0.000000",
            paymentables: [
              { paymentable_type: "invoices", paymentable_id: paid.hashed_id, amount: "100.0000" },
              {
                paymentable_type: "App\\Models\\Credit",
                paymentable_id: credit.hashed_id,
                amount: "30.0000",
              },
            ],
          },
          // Neither of these brought any money.
          { id: 2, hashed_id: "p2", client_id: "c1", status_id: 3, amount: "50.000000" },
          { id: 3, hashed_id: "p3", client_id: "c1", status_id: 2, amount: "50.000000" },
        ],
      }),
    );
    const { body } = await post("", zip);
    expect(body.data.differences).toEqual([]);
    expect(body.data.warnings.map((w: any) => w.code)).not.toContain("on_account");
    const payments = all(
      "SELECT amount, method, notes FROM payments WHERE invoice_id = ? ORDER BY amount",
      invoice("P-1").id,
    );
    expect(payments).toEqual([
      { amount: 30, method: "credit", notes: expect.any(String) },
      { amount: 70, method: expect.any(String), notes: "PayPal" },
    ]);
  });

  test("payments with the same reference, and one that paid too much", async () => {
    // The invoice was lowered to 100 after 130 were paid.
    const paid = doc("R-1", { status_id: 4, balance: "-30.000000" });
    const payment = (n: number, amount: string) => ({
      id: n,
      hashed_id: `r${n}`,
      client_id: "c1",
      number: `000${n}`,
      date: "2026-05-10",
      status_id: 4,
      type_id: 1,
      transaction_reference: "Bank transfer",
      amount,
      paymentables: [
        { paymentable_type: "invoices", paymentable_id: paid.hashed_id, amount, refunded: "0" },
      ],
    });
    const zip = zipFrom(
      backup({ invoices: [paid], payments: [payment(1, "60.0000"), payment(2, "70.0000")] }),
    );
    const { body } = await post("", zip);
    expect(body.data.differences).toEqual([]);
    expect(
      all("SELECT reference FROM payments WHERE invoice_id = ? ORDER BY amount", invoice("R-1").id),
    ).toEqual([{ reference: "Bank transfer" }, { reference: "Bank transfer (0002)" }]);
    expect(invoice("R-1")).toMatchObject({ status: "paid", amount_paid: 130 });
  });

  test("an invoice and a credit with the same number, and an invoice below zero", async () => {
    const zip = zipFrom(
      backup({
        clients: [{ id: 5, hashed_id: "c5", name: "Same numbers", settings: {} }],
        invoices: [
          doc("0001", { client_id: "c5" }),
          doc("0002", {
            client_id: "c5",
            line_items: [line(-40)],
            amount: "-40.000000",
            balance: "-40.000000",
          }),
        ],
        credits: [
          doc("0001", {
            client_id: "c5",
            line_items: [line(25)],
            amount: "25.000000",
            balance: "25.000000",
          }),
        ],
      }),
    );
    const { body } = await post("", zip);
    expect(body.data.differences).toEqual([]);
    expect(body.data.warnings).toContainEqual({
      code: "credit_renumbered",
      count: 1,
      detail: "CN-0001",
    });
    expect(invoice("0001")).toMatchObject({ type: "invoice", total: 100 });
    expect(invoice("CN-0001")).toMatchObject({ type: "credit_note", total: -25 });
    expect(invoice("0002")).toMatchObject({ type: "credit_note", total: -40 });
    expect(freeCredit(customer("Same numbers").id, "2026-12-31")).toBe(65);
    // The same names are found again.
    const again = (await post("", zip)).body.data;
    expect(again.will_create.invoices).toBe(0);
    expect(again.differences).toEqual([]);
  });

  test("a currency nobody knows is not guessed", async () => {
    const clients = [{ id: 1, hashed_id: "c1", name: "Acme", settings: { currency_id: "999" } }];
    const { status, body } = await post("/preview", zipFrom(backup({ clients })));
    expect(status).toBe(400);
    expect(body.error).toContain("unknown currency (number 999)");
  });

  test("an invoice without lines, and drafts without a number", async () => {
    const draft = () =>
      doc("", { status_id: 1, number: null, balance: "0.000000", client_id: "c1" });
    const zip = zipFrom(
      backup({
        invoices: [
          doc("E-1", { line_items: [], amount: "0.000000", balance: "0.000000" }),
          draft(),
          draft(),
        ],
      }),
    );
    const { body } = await post("", zip);
    expect(body.data.differences).toEqual([]);
    expect(body.data.will_create.invoices).toBe(3);
    expect((await post("", zip)).body.data.will_create.invoices).toBe(0);
  });

  test("a date that does not exist is left out, and the day the row was made counts", async () => {
    const made = { created_at: Date.UTC(2026, 2, 2, 8, 15) / 1000 };
    const zip = zipFrom(
      backup({
        invoices: [doc("DATE-1", { ...made, date: "2026-02-30", due_date: "0000-00-00" })],
        quotes: [doc("DATE-2", { ...made, date: "0000-00-00", due_date: "2026-02-30" })],
      }),
    );
    expect((await post("", zip)).status).toBe(200);
    expect(invoice("DATE-1")).toMatchObject({ issue_date: "2026-03-02", due_date: null });
    expect(one("SELECT * FROM quotes WHERE quote_number = 'DATE-2'")).toMatchObject({
      issue_date: "2026-03-02",
      valid_until: null,
    });
  });

  test("a customer who was deleted comes in when an invoice needs them", async () => {
    const zip = zipFrom(
      backup({
        clients: [
          { id: 1, hashed_id: "c1", name: "Gone but owed", settings: {}, is_deleted: 1 },
          { id: 2, hashed_id: "c2", name: "Gone", settings: {}, is_deleted: 1 },
        ],
        invoices: [doc("G-1")],
      }),
    );
    const { body } = await post("", zip);
    expect(body.data.imported).toBe(true);
    expect(customer("Gone but owed")).toBeDefined();
    expect(customer("Gone")).toBeUndefined();
    expect(body.data.warnings).toContainEqual({ code: "skipped_deleted", count: 1 });
  });

  test("lists and settings an older version leaves out or writes as null", async () => {
    const zip = zipFrom(
      backup({ invoices: [doc("N-1", { line_items: { "1": line(100) } })], quotes: null }),
    );
    const { body } = await post("", zip);
    expect(body.data.imported).toBe(true);
    expect(linesOf("N-1")).toHaveLength(1);
  });

  test("a backup.json of something else, or half of one", async () => {
    const other = await post("/preview", zipFrom({ hello: "world" }));
    expect(other.status).toBe(400);
    expect(other.body.error).toContain("not from Invoice Ninja 5");
    const text = JSON.stringify(backup());
    const half = await post("/preview", zipFrom(text.slice(0, -40)));
    expect(half.status).toBe(400);
    expect(half.body.error).toContain("could not be read");
    for (const answer of [other, half]) {
      expect(JSON.stringify(answer.body)).not.toContain("NOT-A-KEY");
    }
  });

  test("60 MB of activities are passed over, and nothing in them is read", async () => {
    // Not valid as JSON inside the list: parsing it would fail.
    const activity = `{"id":1,"notes":"a \\"quoted\\" ]} text \\\\","broken":tru},`;
    const activities = activity.repeat(Math.ceil((60 * 1024 * 1024) / activity.length));
    const { activities: _, ...rest } = backup({ invoices: [doc("L-1")] });
    const text = `{"activities":[${activities}1],${JSON.stringify(rest).slice(1)}`;
    expect(text.length).toBeGreaterThan(60 * 1024 * 1024);
    const { status, body } = await post("", zipFrom(text));
    expect(status).toBe(200);
    expect(body.data.imported).toBe(true);
    expect(invoice("L-1").total).toBe(100);
  }, 30_000);
});

describe("reading some members of a JSON file", () => {
  const read = (text: string, ...wanted: string[]) =>
    Object.fromEntries(parseMembers(new TextEncoder().encode(text), new Set(wanted)));

  test("the wanted ones, whatever is around them", () => {
    const text = `\uFEFF { "a" : [1, {"b": "]}"}] , "b\\"": "x\\\\", "c": -1.5e3,"d":null, "e":{} } `;
    expect(read(text, "a", 'b"', "c", "d", "e")).toEqual({
      a: [1, { b: "]}" }],
      'b"': "x\\",
      c: -1500,
      d: null,
      e: {},
    });
    expect(read(text, "c")).toEqual({ c: -1500 });
    expect(read("{}", "a")).toEqual({});
  });

  test("a damaged file says where, not what", () => {
    for (const text of ["", "[1]", '{"a":1', '{"a":"x', "{a:1}", '{"a":tru}']) {
      expect(() => read(text, "a")).toThrow(JsonError);
    }
    expect(() => read('{"a":"secret" x}', "a")).toThrow(/^(?!.*secret)/);
  });
});

test("currencies and countries by their number", () => {
  expect([1, 2, 3, 41, 45, 89, 144].map(ninjaCurrency)).toEqual(
    "USD GBP EUR TRY JPY KWD SYP".split(" "),
  );
  expect([0, 145].map(ninjaCurrency)).toEqual([null, null]);
  expect([276, 40, 792, 840, 8].map(ninjaCountry)).toEqual("DE AT TR US AL".split(" "));
  expect(ninjaCountry(0)).toBeNull();
});
