import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { createCustomer } from "../services/customer.service";
import {
  detectDateOrder,
  mapStatus,
  parseAmount,
  parseDate,
  planInvoiceImport,
  suggestInvoiceImportMapping,
} from "../services/invoice-import.service";
import { applyLateFees } from "../services/late-fee.service";
import { updateSettings } from "../services/settings.service";
import { parseCsv } from "../utils/csv-parser";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-import.db";
let app: Hono;
let token: string;
let viewerToken: string;

// Invoice Ninja v5's invoice export, default columns in order (from its
// export code), trimmed of the custom-value columns.
const NINJA_HEADERS = [
  "Client Name",
  "Client Currency",
  "Invoice Invoice Number",
  "Invoice Subtotal",
  "Invoice Amount",
  "Invoice Balance",
  "Invoice Paid to Date",
  "Invoice PO Number",
  "Invoice Date",
  "Invoice Due Date",
  "Invoice Terms",
  "Invoice Footer",
  "Invoice Status",
  "Invoice Public Notes",
  "Invoice Private Notes",
  "Invoice Tax Amount",
];

function csvLine(cells: string[]): string {
  return cells.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",");
}

function ninjaRow(v: {
  client: string;
  currency?: string;
  number: string;
  subtotal: string;
  amount: string;
  paid: string;
  date: string;
  due?: string;
  status: string;
  tax: string;
}): string {
  return csvLine([
    v.client,
    v.currency ?? "EUR",
    v.number,
    v.subtotal,
    v.amount,
    "",
    v.paid,
    "",
    v.date,
    v.due ?? "",
    "",
    "",
    v.status,
    "",
    "",
    v.tax,
  ]);
}

async function call(path: string, body: unknown, bearer = token) {
  return app.request(`/api/v1${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  });
}

async function importCsv(csv: string, dryRun: boolean, mapping?: Record<string, string>) {
  const headers = csv.split("\n")[0].split(",");
  const res = await call("/invoices/import", {
    csv,
    mapping: mapping ?? suggestInvoiceImportMapping(headers),
    dry_run: dryRun,
  });
  return { status: res.status, body: (await res.json()) as any };
}

function invoiceByNumber(number: string) {
  return getDb()
    .query(
      `SELECT i.*, c.name AS customer_name FROM invoices i JOIN customers c ON c.id = i.customer_id
       WHERE i.invoice_number = ?`,
    )
    .get(number) as Record<string, any> | null;
}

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
  token = createToken(adminId, "import", []).token;
  db.run(
    "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES ('imp-viewer', 'imp-viewer', 'x', 0, 1, 'Viewer')",
  );
  viewerToken = createToken("imp-viewer", "viewer", []).token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("value parsing", () => {
  test("amounts in the formats exports use", () => {
    expect(parseAmount("1,234.50")).toBe(1234.5);
    expect(parseAmount("1.234,50")).toBe(1234.5);
    expect(parseAmount("$1,250")).toBe(1250);
    expect(parseAmount("12,50 €")).toBe(12.5);
    expect(parseAmount("(40.00)")).toBe(-40);
    expect(parseAmount("-5")).toBe(-5);
    expect(parseAmount("1 000,00")).toBe(1000);
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("n/a")).toBeNull();
  });

  test("dates, with the day/month order read from the file", () => {
    expect(parseDate("2026-03-04", "mdy")).toBe("2026-03-04");
    expect(parseDate("2026-03-04 10:00:00", "dmy")).toBe("2026-03-04");
    expect(parseDate("03/04/2026", "mdy")).toBe("2026-03-04");
    expect(parseDate("03/04/2026", "dmy")).toBe("2026-04-03");
    expect(parseDate("4.3.26", "dmy")).toBe("2026-03-04");
    expect(parseDate("Mar 4, 2026", "dmy")).toBe("2026-03-04");
    expect(parseDate("4 March 2026", "mdy")).toBe("2026-03-04");
    expect(parseDate("31/02/2026", "dmy")).toBeNull();
    expect(detectDateOrder(["03/04/2026", "25/04/2026"])).toBe("dmy");
    expect(detectDateOrder(["03/04/2026", "04/25/2026"])).toBe("mdy");
    expect(detectDateOrder(["03/04/2026"], "DD.MM.YYYY")).toBe("dmy");
    expect(detectDateOrder(["03/04/2026"])).toBe("mdy");
  });

  test("statuses", () => {
    expect(mapStatus("Draft")).toBe("draft");
    expect(mapStatus("Sent")).toBe("sent");
    expect(mapStatus("late")).toBe("sent");
    expect(mapStatus("Paid")).toBe("paid");
    expect(mapStatus("Partial/Deposit")).toBe("partially_paid");
    expect(mapStatus("Cancelled")).toBe("void");
    expect(mapStatus("Reversed")).toBe("void");
    expect(mapStatus("written-off")).toBe("void");
    expect(mapStatus("")).toBeNull();
  });

  test("statuses in the app's languages", () => {
    const words = {
      paid: "MARKED_AS_PAID, auto-paid, Bezahlt, Vollständig bezahlt, Payée, Payées, Réglée, Soldée, PAGADA, Cobrado, Ödendi, ÖDENMİŞ, Tamamı ödendi, Tahsil edildi, Kapalı",
      sent: "past_due, Not paid, Not fully paid, Offen, Unbezahlt, Noch nicht bezahlt, Überfällig, Impayée, Non payée, Non-réglée, À payer, En retard, Pendiente de pago, No pagada, Sin pagar, Por cobrar, Vencida, Ödenmedi, Ödenmemiş, Ödenecek, Tahsil edilmedi, Tahsil edilecek, Gecikmiş, AÇIK",
      partially_paid:
        "PARTIALLY_PAID, Paid in part, Teilweise bezahlt, Teilbezahlt, Angezahlt, Partiellement payée, Payée en partie, Parcialmente pagada, Pagada en parte, Kısmen ödendi, KISMİ",
      draft: "Entwurf, Brouillon, Borrador, Taslak",
      void: "written_off, Storniert, Gelöscht, Annulée, Anulada, Cancelada, Incobrable, İptal edildi",
    };
    for (const [status, list] of Object.entries(words)) {
      for (const word of list.split(", ")) {
        expect(`${word}: ${mapStatus(word)}`).toBe(`${word}: ${status}`);
      }
    }
  });

  test("a status that is not surely one of them is none", () => {
    // Paid in other languages, "finished", or a balance: open without a word would be wrong.
    const words =
      "Betaald, Pagata, Paga, Betalt, Refunded, To be paid, Wird bezahlt, Abgeschlossen, Clôturée, Cerrada, Solde dû";
    for (const word of words.split(", ")) {
      expect(`${word}: ${mapStatus(word)}`).toBe(`${word}: null`);
    }
  });
});

describe("suggested mapping", () => {
  test("Invoice Ninja's invoice export maps without help", () => {
    const m = suggestInvoiceImportMapping(NINJA_HEADERS);
    const byHeader = Object.fromEntries(Object.entries(m).map(([i, f]) => [NINJA_HEADERS[+i], f]));
    expect(byHeader).toEqual({
      "Client Name": "customer_name",
      "Client Currency": "currency",
      "Invoice Invoice Number": "invoice_number",
      "Invoice Subtotal": "subtotal",
      "Invoice Amount": "total",
      "Invoice Paid to Date": "amount_paid",
      "Invoice Date": "issue_date",
      "Invoice Due Date": "due_date",
      "Invoice Status": "status",
      "Invoice Public Notes": "notes",
      "Invoice Tax Amount": "tax",
    });
  });

  test("Invoice Ninja's line item columns", () => {
    const headers = [
      "Invoice Invoice Number",
      "Item Quantity",
      "Item Cost",
      "Item Product",
      "Item Notes",
      "Item Tax Rate 1",
    ];
    expect(suggestInvoiceImportMapping(headers)).toEqual({
      "0": "invoice_number",
      "1": "quantity",
      "2": "unit_price",
      "4": "description",
      "5": "tax_rate",
    });
  });

  test("the invoices sheet of Akaunting's export", () => {
    const headers =
      "invoice_number,order_number,status,invoiced_at,due_at,amount,discount_type,discount_rate,currency_code,contact_name,contact_email,notes";
    expect(suggestInvoiceImportMapping(headers.split(","))).toEqual({
      "0": "invoice_number",
      "2": "status",
      "3": "issue_date",
      "4": "due_date",
      "5": "total",
      "8": "currency",
      "9": "customer_name",
      "10": "customer_email",
      "11": "notes",
    });
  });

  test("generic names, each field to one column", () => {
    const headers = [
      "Invoice #",
      "Client",
      "Issue Date",
      "Due Date",
      "Amount",
      "Total",
      "Paid Amount",
      "Currency",
    ];
    const m = suggestInvoiceImportMapping(headers);
    expect(m["0"]).toBe("invoice_number");
    expect(m["1"]).toBe("customer_name");
    expect(m["2"]).toBe("issue_date");
    expect(m["5"]).toBe("total");
    expect(m["4"]).toBeUndefined();
    expect(m["6"]).toBe("amount_paid");
  });
});

describe("import from an Invoice Ninja export", () => {
  const csv = [
    csvLine(NINJA_HEADERS),
    ninjaRow({
      client: "Nordwind GmbH",
      number: "0001",
      subtotal: "1.000,00",
      amount: "1.190,00",
      paid: "1.190,00",
      date: "2026-01-05",
      due: "2026-01-19",
      status: "Paid",
      tax: "190,00",
    }),
    ninjaRow({
      client: "Nordwind GmbH",
      number: "0002",
      subtotal: "500,00",
      amount: "595,00",
      paid: "200,00",
      date: "2026-02-01",
      status: "Partial/Deposit",
      tax: "95,00",
    }),
    ninjaRow({
      client: "Blue Fern Ltd",
      currency: "GBP",
      number: "0003",
      subtotal: "250,00",
      amount: "250,00",
      paid: "0,00",
      date: "2026-02-10",
      due: "2026-03-10",
      status: "Sent",
      tax: "0,00",
    }),
    ninjaRow({
      client: "Blue Fern Ltd",
      currency: "GBP",
      number: "0004",
      subtotal: "80,00",
      amount: "80,00",
      paid: "0,00",
      date: "2026-02-11",
      status: "Draft",
      tax: "0,00",
    }),
    ninjaRow({
      client: "existing customer",
      number: "0005",
      subtotal: "100,00",
      amount: "100,00",
      paid: "0,00",
      date: "2026-02-12",
      status: "Cancelled",
      tax: "0,00",
    }),
    csvLine(["", "", "", "", "2.215,00"]),
  ].join("\n");

  test("a Viewer can't import", async () => {
    const res = await call("/invoices/import", { csv, mapping: {}, dry_run: true }, viewerToken);
    expect(res.status).toBe(403);
  });

  test("a mapping without the required fields is a 400", async () => {
    const { status, body } = await importCsv(csv, true, { "2": "invoice_number" });
    expect(status).toBe(400);
    expect(body.error).toContain("customer_name");
  });

  test("the dry run counts invoices and new customers and writes nothing", async () => {
    createCustomer({ name: "Existing Customer" });
    const { status, body } = await importCsv(csv, true);
    expect(status).toBe(200);
    expect(body.data.errors).toEqual([]);
    expect(body.data.would_create).toBe(5);
    expect(body.data.new_customers).toBe(2);
    expect(invoiceByNumber("0001")).toBeNull();
  });

  test("names the statuses that it can't read, unless the amount paid says it", async () => {
    const rows = [
      ["N-1", "Betaald", ""],
      ["N-2", "Betaald", "100"],
      ["N-3", "Concept", ""],
      ["N-4", "Bezahlt", ""],
      ["N-5", "", ""],
    ];
    const { body } = await importCsv(
      [
        "invoice number,client,date,status,total,amount paid",
        ...rows.map(([number, status, paid]) => `${number},Test,2026-01-05,${status},100,${paid}`),
      ].join("\n"),
      true,
    );
    expect(body.data).toMatchObject({ would_create: 5, unknown_statuses: ["Betaald", "Concept"] });
  });

  test("the import keeps numbers, dates, money and status, and sends nothing", async () => {
    const { body } = await importCsv(csv, false);
    expect(body.data).toMatchObject({ created: 5, customers_created: 2, failed: 0 });

    const paid = invoiceByNumber("0001")!;
    expect(paid).toMatchObject({
      status: "paid",
      customer_name: "Nordwind GmbH",
      issue_date: "2026-01-05",
      due_date: "2026-01-19",
      subtotal: 1000,
      tax_total: 190,
      total: 1190,
      amount_paid: 1190,
      currency: "EUR",
      is_published: 0,
    });
    const partial = invoiceByNumber("0002")!;
    expect(partial).toMatchObject({ status: "partially_paid", amount_paid: 200, total: 595 });
    // Past due when it came in, so overdue from the start.
    expect(invoiceByNumber("0003")).toMatchObject({
      status: "overdue",
      currency: "GBP",
      amount_paid: 0,
      late_fee_blocked: 1,
    });
    expect(invoiceByNumber("0004")).toMatchObject({ status: "draft" });
    // Matched to the customer that already existed, whatever the case.
    expect(invoiceByNumber("0005")).toMatchObject({
      status: "voided",
      customer_name: "Existing Customer",
    });

    const nordwind = getDb()
      .query("SELECT COUNT(*) AS n FROM customers WHERE name = 'Nordwind GmbH'")
      .get() as { n: number };
    expect(nordwind.n).toBe(1);
    const payment = getDb()
      .query("SELECT amount, payment_date FROM payments WHERE invoice_id = ?")
      .get(paid.id) as { amount: number; payment_date: string };
    // No paid date in the file: the due date stands in for it.
    expect(payment).toEqual({ amount: 1190, payment_date: "2026-01-19" });
  });

  test("importing the same file again skips every invoice", async () => {
    const { body } = await importCsv(csv, true);
    expect(body.data.would_create).toBe(0);
    expect(body.data.skipped_existing).toBe(5);
  });

  test("late fees leave imported overdue invoices alone", async () => {
    const db = getDb();
    for (const [k, v] of [
      ["late_fee_enabled", "true"],
      ["late_fee_type", "fixed"],
      ["late_fee_value", "25"],
    ]) {
      db.run("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", [k, v]);
    }
    expect(applyLateFees()).toBe(0);
    expect(invoiceByNumber("0003")?.total).toBe(250);
    db.run("UPDATE settings SET value = 'false' WHERE key = 'late_fee_enabled'");
  });
});

describe("import with line items", () => {
  test("rows sharing a number become one invoice, in the file's day-first dates", async () => {
    const csv = [
      "Invoice Number,Client,Issue Date,Description,Quantity,Unit Price,Tax Rate,Total",
      "L-100,Line Co,25/03/2026,Design,10,80,20,1060.00",
      "L-100,Line Co,25/03/2026,Hosting,1,100,0,",
      "L-101,Line Co,26/03/2026,Support,2,50,0,100",
    ].join("\n");
    const { body } = await importCsv(csv, false);
    expect(body.data).toMatchObject({ created: 2, failed: 0 });
    const inv = invoiceByNumber("L-100")!;
    expect(inv).toMatchObject({
      issue_date: "2026-03-25",
      subtotal: 900,
      tax_total: 160,
      total: 1060,
    });
    const items = getDb()
      .query(
        "SELECT description, quantity, unit_price, tax_rate FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order",
      )
      .all(inv.id);
    expect(items).toEqual([
      { description: "Design", quantity: 10, unit_price: 80, tax_rate: 20 },
      { description: "Hosting", quantity: 1, unit_price: 100, tax_rate: 0 },
    ]);
  });

  test("the preview names a date that can be read both ways, and the import saves that day", async () => {
    const file = (due: string) =>
      `Invoice Number,Client,Issue Date,Due Date,Total\nBOTH-1,Line Co,05/12/2026,${due},100`;
    updateSettings({ locale: "es-ES" });
    const dry = await importCsv(file("01/01/2027"), true);
    expect(dry.body.data.date_read).toEqual({ text: "05/12/2026", day: "2026-12-05" });
    // Another date of the file says which.
    expect((await importCsv(file("05/28/2026"), true)).body.data.date_read).toBeNull();
    await importCsv(file("01/01/2027"), false);
    updateSettings({ locale: "en-US" });
    expect(invoiceByNumber("BOTH-1")).toMatchObject({
      issue_date: "2026-12-05",
      due_date: "2027-01-01",
    });
  });

  test("a number that can be read both ways: its column, the file's others, then the number format", () => {
    const line = (quantity: string, price: string, rate = "0", total = "") => {
      const csv = [
        "Invoice Number,Client,Issue Date,Description,Quantity,Unit Price,Tax Rate,Total",
        `NUM-1,Line Co,2026-04-01,Screws,"${quantity}","${price}","${rate}","${total}"`,
      ].join("\n");
      const { headers, rows } = parseCsv(csv);
      const plan = planInvoiceImport(headers, rows, suggestInvoiceImportMapping(headers));
      expect(plan.errors).toEqual([]);
      const [item] = plan.invoices[0].items;
      return [item.quantity, item.unit_price, item.tax_rate];
    };
    // The price shows how the quantity is written, and so does the total.
    expect(line("1.000", "0,05")).toEqual([1000, 0.05, 0]);
    expect(line("1.000", "2", "0", "2000,00")).toEqual([1000, 2, 0]);
    expect(line("1.000", "2")).toEqual([1, 2, 0]);
    updateSettings({ number_format: "1.000,00" });
    expect(line("1.000", "2")).toEqual([1000, 2, 0]);
    expect(line("1.000", "0.05")).toEqual([1, 0.05, 0]);
    // A rate has no thousands.
    expect(line("1.000", "2", "8.875")).toEqual([1000, 2, 8.875]);
    updateSettings({ number_format: "1,000.00" });
    expect(line("1,000", "2", "9,975")).toEqual([1000, 2, 9.975]);
  });

  test("a number that can't be read is an error, not a quantity of one", async () => {
    const csv = [
      "Invoice Number,Client,Issue Date,Description,Quantity,Unit Price",
      "NAN-1,Line Co,2026-04-01,Screws,12 per 100,2",
      "NAN-2,Line Co,2026-04-01,Screws,n/a,2",
    ].join("\n");
    const { body } = await importCsv(csv, true);
    expect(body.data).toMatchObject({
      would_create: 1,
      errors: [{ row: 2, reason: 'NAN-1: Unreadable number "12 per 100"' }],
    });
  });

  test("the apostrophe that exports put before a formula is not part of the text", async () => {
    const before = createCustomer({ name: "=1+1 Trading" });
    const csv = [
      "Invoice Number,Client,Issue Date,Description,Quantity,Unit Price,Total,Notes",
      "A-1,'=1+1 Trading,2026-04-01,'+49 item,1,100,100,'@home",
      "A-2,'t Hooft BV,2026-04-01,Work,1,100,100,",
    ].join("\n");
    const { body } = await importCsv(csv, false);
    expect(body.data).toMatchObject({ created: 2, failed: 0 });
    const inv = invoiceByNumber("A-1")!;
    expect(inv).toMatchObject({ customer_id: before.id, notes: "@home" });
    expect(
      getDb().query("SELECT description FROM invoice_items WHERE invoice_id = ?").get(inv.id),
    ).toEqual({ description: "+49 item" });
    // An apostrophe that belongs to a name stays.
    expect(
      getDb()
        .query("SELECT name FROM customers WHERE id = ?")
        .get(invoiceByNumber("A-2")!.customer_id as string),
    ).toEqual({ name: "'t Hooft BV" });
  });

  test("an invoice whose lines don't add up to its total is reported, not imported", async () => {
    const csv = [
      "Invoice Number,Client,Issue Date,Description,Quantity,Unit Price,Total",
      "M-1,Mismatch Co,2026-04-01,Work,1,100,150",
      "M-2,Mismatch Co,2026-04-01,Work,1,100,100",
      "M-3,Mismatch Co,someday,Work,1,100,100",
    ].join("\n");
    const { body } = await importCsv(csv, false);
    expect(body.data.created).toBe(1);
    expect(body.data.errors.map((e: { reason: string }) => e.reason)).toEqual([
      "M-1: Line items add up to 100, but the total is 150",
      'M-3: Unreadable issue date "someday"',
    ]);
    expect(invoiceByNumber("M-1")).toBeNull();
    expect(invoiceByNumber("M-2")).not.toBeNull();
  });
});

describe("invoices that the other app closed without the money", () => {
  const HEADERS =
    "invoice_number,customer_name,issue_date,due_date,paid_date,status,currency,description,quantity,unit_price,total,amount_paid,balance";
  const customers = (name: string) =>
    (
      getDb().query("SELECT COUNT(*) AS n FROM customers WHERE name = ?").get(name) as {
        n: number;
      }
    ).n;

  test("a deposit before the invoice date writes the rest off on the invoice date", async () => {
    const csv = [
      HEADERS,
      "W-1,Alpha,2026-03-10,2026-04-10,2026-03-01,sent,EUR,Work,1,100,100,40,0",
      "W-2,Alpha,2026-05-10,2026-06-10,,sent,EUR,Work,1,200,200,0,200",
      "W-3,Alpha,2026-06-10,2026-07-10,,paid,EUR,Work,1,300,300,300,0",
    ].join("\n");
    const dry = await importCsv(csv, true);
    expect(dry.body.data).toMatchObject({
      would_create: 3,
      new_customers: 1,
      written_off: ["W-1"],
    });
    const { body } = await importCsv(csv, false);
    expect(body.data).toMatchObject({ created: 3, customers_created: 1, failed: 0, errors: [] });
    const first = invoiceByNumber("W-1")!;
    expect(first).toMatchObject({
      status: "written_off",
      written_off_at: "2026-03-10",
      written_off_amount: 60,
    });
    expect(
      getDb().query("SELECT payment_date FROM payments WHERE invoice_id = ?").get(first.id),
    ).toEqual({ payment_date: "2026-03-01" });
    expect(invoiceByNumber("W-2")).toMatchObject({ customer_name: "Alpha", status: "overdue" });
    expect(invoiceByNumber("W-3")).toMatchObject({ customer_name: "Alpha", status: "paid" });
    expect(customers("Alpha")).toBe(1);
  });

  test("a write-off in the future or of nothing is left out, and the invoice comes in", async () => {
    const csv = [
      HEADERS,
      "W-4,Beta,2099-03-10,2099-04-10,,sent,EUR,Work,1,100,100,40,0",
      "W-5,Beta,2026-03-10,2026-04-10,2099-03-01,sent,EUR,Work,1,100,100,0,0",
      "W-6,Beta,2026-03-10,2026-04-10,,sent,JPY,Work,1,100.3,100.3,100,0",
    ].join("\n");
    const dry = await importCsv(csv, true);
    expect(dry.body.data).toMatchObject({ would_create: 3, written_off: ["W-6"] });
    const { body } = await importCsv(csv, false);
    expect(body.data).toMatchObject({ created: 3, failed: 0 });
    expect(invoiceByNumber("W-4")).toMatchObject({ status: "partially_paid", amount_paid: 40 });
    expect(invoiceByNumber("W-5")).toMatchObject({ status: "overdue", written_off_at: null });
    expect(invoiceByNumber("W-6")).toMatchObject({ status: "paid", written_off_at: null });
  });

  test("an invoice that fails leaves the others of its new customer alone", async () => {
    getDb().run(
      `CREATE TRIGGER refuse_invoice BEFORE INSERT ON invoices WHEN NEW.invoice_number = 'F-1'
       BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    const csv = [
      HEADERS,
      "F-1,Gamma,2026-03-10,,,sent,EUR,Work,1,100,100,0,100",
      "F-2,Gamma,2026-03-11,,,sent,EUR,Work,1,200,200,0,200",
      "F-3,gamma,2026-03-12,,,sent,EUR,Work,1,300,300,0,300",
    ].join("\n");
    const { body } = await importCsv(csv, false);
    getDb().run("DROP TRIGGER refuse_invoice");
    expect(body.data).toMatchObject({
      created: 2,
      customers_created: 1,
      errors: [{ row: 2, reason: "F-1: refused" }],
    });
    expect(invoiceByNumber("F-2")!.customer_id).toBe(invoiceByNumber("F-3")!.customer_id);
    expect(customers("Gamma")).toBe(1);
  });

  test("a customer in capitals is the same one, the oldest if there are two", async () => {
    const oldest = createCustomer({ name: "Müller GmbH" }).id;
    createCustomer({ name: "müller gmbh" });
    const csv = [
      HEADERS,
      "N-1,MÜLLER GMBH,2026-03-10,,,sent,EUR,Work,1,100,100,0,100",
      "N-2,ÇELİK A.Ş.,2026-03-10,,,sent,EUR,Work,1,100,200,0,200",
      "N-2,Çelik A.Ş.,2026-03-10,,,sent,EUR,More,1,100,200,0,200",
      "N-3,çelik a.ş.,2026-03-10,,,sent,EUR,Work,1,100,100,0,100",
      // "I" is the capital of "ı" too.
      "N-4,Işık,2026-03-10,,,sent,EUR,Work,1,100,100,0,100",
      "N-5,IŞIK,2026-03-10,,,sent,EUR,Work,1,100,100,0,100",
    ].join("\n");
    const dry = await importCsv(csv, true);
    expect(dry.body.data).toMatchObject({ would_create: 5, new_customers: 2, errors: [] });
    const { body } = await importCsv(csv, false);
    expect(body.data).toMatchObject({ created: 5, customers_created: 2, errors: [] });
    expect(invoiceByNumber("N-1")!.customer_id).toBe(oldest);
    expect(invoiceByNumber("N-3")!.customer_id).toBe(invoiceByNumber("N-2")!.customer_id);
    expect(invoiceByNumber("N-5")!.customer_name).toBe("Işık");
  });
});

describe("invoice CSV header recognition in German, French, Spanish and Turkish", () => {
  const expected = {
    0: "invoice_number",
    1: "customer_name",
    2: "issue_date",
    3: "due_date",
    4: "status",
    5: "currency",
    6: "description",
    7: "quantity",
    8: "unit_price",
    9: "total",
  } as const;

  for (const [language, line] of [
    [
      "German",
      "Rechnungsnummer;Kunde;Rechnungsdatum;Fälligkeitsdatum;Status;Währung;Beschreibung;Menge;Einzelpreis;Gesamtbetrag",
    ],
    [
      "French",
      "Numéro de facture;Client;Date de facture;Échéance;Statut;Devise;Description;Quantité;Prix unitaire;Total TTC",
    ],
    [
      "Spanish",
      "Número de factura;Cliente;Fecha de factura;Vencimiento;Estado;Moneda;Descripción;Cantidad;Precio unitario;Importe total",
    ],
    [
      "Turkish",
      "Fatura no;Müşteri;Fatura tarihi;Vade tarihi;Durum;Para birimi;Açıklama;Miktar;Birim fiyat;Genel toplam",
    ],
  ] as const) {
    test(`recognizes every ${language} column`, () => {
      expect(suggestInvoiceImportMapping(line.split(";"))).toEqual(expected);
    });
  }
});
