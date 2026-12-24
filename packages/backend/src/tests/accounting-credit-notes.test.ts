// Credit notes in the files for Xero and QuickBooks: with the invoices for one,
// in a file of their own for the other, with the signs each of them reads.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  voidInvoice,
} from "../services/invoice.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-accounting-credit-notes.db";
let app: Hono;
let token: string;
let customer_id: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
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
  token = ((await login.json()) as { data: { token: string } }).data.token;
  customer_id = createCustomer({ name: "Ada Ltd" }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

type Line = { description: string; quantity: number; unit_price: number; tax_rate?: number };

function issue(items: Line[], more: object = {}) {
  const { id } = createInvoice({
    customer_id,
    issue_date: "2026-05-04",
    due_date: "2026-06-03",
    currency: "EUR",
    items,
    ...more,
  });
  return finaliseForSending(id)!;
}

function credit(invoiceId: string, items?: { item_id: string; quantity: number }[]) {
  const note = createCreditNote(invoiceId, { items });
  if (!note.success) throw new Error(note.error);
  return finaliseForSending(note.data.id)!;
}

/** The rows of one document, by column. */
async function rows(format: string, dataset: string, number: string) {
  const res = await app.request(
    `/api/v1/reports/accounting-export/csv?format=${format}&dataset=${dataset}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(res.status).toBe(200);
  const [head, ...lines] = (await res.text())
    .replace(/^\uFEFF/, "")
    .trim()
    .split("\r\n");
  const columns = head.split(",");
  return lines
    .map((line) => Object.fromEntries(line.split(",").map((v, i) => [columns[i], v])))
    .filter((row) => Object.values(row).includes(number));
}

test("a part of a discounted invoice: what was credited, with the tax, and the invoice it belongs to", async () => {
  const invoice = issue(
    [
      { description: "Boards", quantity: 3, unit_price: 100, tax_rate: 19 },
      { description: "Book", quantity: 1, unit_price: 40, tax_rate: 7 },
    ],
    { discount_type: "percentage", discount_value: 10 },
  );
  const note = credit(invoice.id, [{ item_id: invoice.items[0].id, quantity: 2 }]);
  expect(note.total).toBe(-214.2);

  expect(await rows("xero", "invoices", note.invoice_number)).toEqual([
    expect.objectContaining({
      ContactName: "Ada Ltd",
      Reference: invoice.invoice_number,
      InvoiceDate: note.issue_date,
      DueDate: note.issue_date,
      Description: "Boards",
      Quantity: "2",
      UnitAmount: "-90.00",
      TaxType: "Tax on Sales",
      TaxAmount: "-34.20",
      Currency: "EUR",
    }),
  ]);
  expect(await rows("quickbooks", "credit_notes", note.invoice_number)).toEqual([
    {
      CreditNoteNo: note.invoice_number,
      Customer: "Ada Ltd",
      CreditNoteDate: note.issue_date,
      "Item(Product/Service)": "",
      ItemDescription: "Boards",
      ItemQuantity: "2",
      ItemRate: "90.00",
      ItemAmount: "180.00",
      Currency: "EUR",
      Taxable: "Y",
      TaxRate: "19",
      Memo: `Invoice ${invoice.invoice_number}`,
    },
  ]);
});

test("the invoices stay as they were, and QuickBooks gets no credit note among them", async () => {
  const invoice = issue([{ description: "Work", quantity: 2, unit_price: 50 }]);
  const note = credit(invoice.id);
  expect(await rows("quickbooks", "invoices", note.invoice_number)).toEqual([]);
  expect(await rows("quickbooks", "credit_notes", invoice.invoice_number)).toEqual([]);
  expect(await rows("xero", "invoices", invoice.invoice_number)).toMatchObject([
    // The credit note names the invoice, the invoice does not name itself.
    { InvoiceNumber: invoice.invoice_number, Reference: "", UnitAmount: "50.00" },
    { InvoiceNumber: note.invoice_number, UnitAmount: "-50.00" },
  ]);
});

test("one that was written by hand reads the same, however its minus was typed", async () => {
  for (const line of [
    { quantity: -2, unit_price: 30 },
    { quantity: 2, unit_price: -30 },
  ]) {
    const note = issue([{ description: "Goodwill", ...line }], {
      type: "credit_note",
      notes: "Goodwill",
    });
    expect(await rows("xero", "invoices", note.invoice_number)).toMatchObject([
      { Reference: "Goodwill", Quantity: "2", UnitAmount: "-30.00", DueDate: "2026-06-03" },
    ]);
    expect(await rows("quickbooks", "credit_notes", note.invoice_number)).toMatchObject([
      { ItemQuantity: "2", ItemRate: "30.00", ItemAmount: "60.00", Memo: "Goodwill" },
    ]);
  }
});

test("a discount line that is taken back keeps the other sign", async () => {
  const invoice = issue([
    { description: "Work", quantity: 1, unit_price: 100 },
    { description: "Rebate", quantity: 1, unit_price: -10 },
  ]);
  const note = credit(invoice.id);
  const xero = await rows("xero", "invoices", note.invoice_number);
  expect(xero.map((row) => row.UnitAmount)).toEqual(["-100.00", "10.00"]);
  const quickbooks = await rows("quickbooks", "credit_notes", note.invoice_number);
  expect(quickbooks.map((row) => row.ItemAmount)).toEqual(["100.00", "-10.00"]);
});

test("drafts and voided credit notes are in no file", async () => {
  const invoice = issue([{ description: "Work", quantity: 2, unit_price: 50 }]);
  const draft = createCreditNote(invoice.id, {
    items: [{ item_id: invoice.items[0].id, quantity: 1 }],
  });
  if (!draft.success) throw new Error(draft.error);
  const voided = credit(invoice.id, [{ item_id: invoice.items[0].id, quantity: 1 }]);
  voidInvoice(voided.id);
  for (const { invoice_number } of [draft.data, voided]) {
    expect(await rows("xero", "invoices", invoice_number)).toEqual([]);
    expect(await rows("quickbooks", "credit_notes", invoice_number)).toEqual([]);
  }
});

test("Xero has no file of its own for them", async () => {
  const res = await app.request(
    "/api/v1/reports/accounting-export/csv?format=xero&dataset=credit_notes",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  expect(res.status).toBe(400);
});
