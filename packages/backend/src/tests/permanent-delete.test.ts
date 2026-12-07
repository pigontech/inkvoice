import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { createExpense } from "../services/expense.service";
import { createCreditNote, createInvoice } from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  deleteQuote,
} from "../services/quote.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-permanent-delete.db";
let app: Hono;
let token: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass1234";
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
    body: JSON.stringify({ username: "admin", password: "testpass1234" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const ext of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${ext}`);
    } catch {}
  }
});

function call(method: string, path: string, body?: unknown) {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const line = { description: "Work", quantity: 1, unit_price: 100 };

function customer(name: string) {
  return createCustomer({ name }).id;
}

function invoice(customerId: string) {
  return createInvoice({ customer_id: customerId, issue_date: "2026-01-10", items: [line] }).id;
}

function quote(customerId: string) {
  return createQuote({ customer_id: customerId, issue_date: "2026-01-05", items: [line] }).id;
}

async function markSent(invoiceId: string) {
  expect((await call("POST", `/invoices/${invoiceId}/mark-sent`)).status).toBe(200);
}

const row = (sql: string, ...params: string[]) =>
  getDb()
    .query(sql)
    .get(...params) as Record<string, unknown> | null;

test("a trashed invoice with payments, reminders, a billed expense and a quote is deleted for good", async () => {
  const customerId = customer("Paid Co");
  const quoteId = quote(customerId);
  const converted = convertToInvoice(quoteId);
  if (!converted.success) throw new Error(converted.error);
  const invoiceId = converted.data.invoice_id;
  await markSent(invoiceId);
  expect(recordPayment(invoiceId, { amount: 50, payment_date: "2026-01-12" }).success).toBe(true);
  getDb().run(
    "INSERT INTO reminder_rules (id, name, days_offset, type, email_subject, email_body) VALUES ('rule-test', 'Due', 0, 'after_due', 'Due', 'Due')",
  );
  getDb().run("INSERT INTO reminder_log (invoice_id, rule_id) VALUES (?, 'rule-test')", [
    invoiceId,
  ]);
  const expense = createExpense({
    expense_date: "2026-01-02",
    amount: 20,
    customer_id: customerId,
    is_billable: 1,
  } as never);
  getDb().run("UPDATE expenses SET billed_invoice_id = ? WHERE id = ?", [invoiceId, expense.id]);

  expect((await call("DELETE", `/invoices/${invoiceId}`)).status).toBe(200);
  const res = await call("DELETE", `/invoices/${invoiceId}/permanent`);
  expect(res.status).toBe(200);

  expect(row("SELECT id FROM invoices WHERE id = ?", invoiceId)).toBeNull();
  expect(row("SELECT id FROM payments WHERE invoice_id = ?", invoiceId)).toBeNull();
  expect(row("SELECT id FROM reminder_log WHERE invoice_id = ?", invoiceId)).toBeNull();
  expect(row("SELECT billed_invoice_id FROM expenses WHERE id = ?", expense.id)).toEqual({
    billed_invoice_id: null,
  });
  // The quote can be converted again.
  expect(row("SELECT status, converted_invoice_id FROM quotes WHERE id = ?", quoteId)).toEqual({
    status: "accepted",
    converted_invoice_id: null,
  });
});

test("deleting the first instalment invoice points the quote at the next one", async () => {
  const quoteId = quote(customer("Instalment Co"));
  const result = convertQuoteToInvoices(quoteId, [
    { value: 50, unit: "percent", due_offset_days: 0 },
    { value: 50, unit: "percent", due_offset_days: 30 },
  ]);
  expect(result.success).toBe(true);
  const [first, second] = getDb()
    .query("SELECT invoice_id FROM quote_instalments WHERE quote_id = ? ORDER BY seq")
    .all(quoteId) as { invoice_id: string }[];

  await call("DELETE", `/invoices/${first.invoice_id}`);
  expect((await call("DELETE", `/invoices/${first.invoice_id}/permanent`)).status).toBe(200);

  expect(row("SELECT status, converted_invoice_id FROM quotes WHERE id = ?", quoteId)).toEqual({
    status: "converted",
    converted_invoice_id: second.invoice_id,
  });
  expect(
    getDb().query("SELECT invoice_id FROM quote_instalments WHERE quote_id = ?").all(quoteId),
  ).toEqual([{ invoice_id: second.invoice_id }]);
});

test("an invoice waits for its credit notes, and emptying the trash deletes both", async () => {
  const invoiceId = invoice(customer("Credited Co"));
  await markSent(invoiceId);
  const credit = createCreditNote(invoiceId);
  if (!credit.success) throw new Error(credit.error);
  const creditId = credit.data.id;
  await call("DELETE", `/invoices/${invoiceId}`);
  await call("DELETE", `/invoices/${creditId}`);

  const alone = await call("DELETE", `/invoices/${invoiceId}/permanent`);
  expect(alone.status).toBe(400);
  expect(((await alone.json()) as { error: string }).error).toContain("credit notes");

  // The invoice comes first in the selection; the credit note is deleted first anyway.
  const res = await call("POST", "/invoices/trash/batch", {
    ids: [invoiceId, creditId],
    action: "permanent-delete",
  });
  expect(((await res.json()) as { data: unknown }).data).toEqual({
    succeeded: 2,
    failed: 0,
    errors: [],
  });
  expect(row("SELECT id FROM invoices WHERE id IN (?, ?)", invoiceId, creditId)).toBeNull();
});

test("the template of a recurring invoice is kept, with a clear error", async () => {
  const customerId = customer("Recurring Co");
  const templateId = invoice(customerId);
  const created = await call("POST", "/recurring-invoices", {
    customer_id: customerId,
    template_invoice_id: templateId,
    frequency: "monthly",
    next_run_date: "2026-02-01",
  });
  expect(created.status).toBe(201);
  await call("DELETE", `/invoices/${templateId}`);

  const res = await call("DELETE", `/invoices/${templateId}/permanent`);
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain("recurring invoice");
  expect(row("SELECT id FROM invoices WHERE id = ?", templateId)).not.toBeNull();
});

test("deleting a customer explains what holds it, and deleted quotes don't", async () => {
  const trashed = customer("Trashed Co");
  await call("DELETE", `/invoices/${invoice(trashed)}`);
  const inTrash = await call("DELETE", `/customers/${trashed}`);
  expect(inTrash.status).toBe(409);
  expect(((await inTrash.json()) as { error: string }).error).toContain("in the trash");

  const quoted = customer("Quoted Co");
  const quoteId = quote(quoted);
  const expense = createExpense({
    expense_date: "2026-01-02",
    amount: 20,
    customer_id: quoted,
  } as never);
  const withQuote = await call("DELETE", `/customers/${quoted}`);
  expect(withQuote.status).toBe(409);
  expect(((await withQuote.json()) as { error: string }).error).toContain("quotes");

  deleteQuote(quoteId);
  expect((await call("DELETE", `/customers/${quoted}`)).status).toBe(200);
  expect(row("SELECT id FROM customers WHERE id = ?", quoted)).toBeNull();
  expect(row("SELECT id FROM quotes WHERE id = ?", quoteId)).toBeNull();
  expect(row("SELECT customer_id FROM expenses WHERE id = ?", expense.id)).toEqual({
    customer_id: null,
  });
});

test("a customer with a recurring invoice can't be deleted", async () => {
  const customerId = customer("Schedule Co");
  const other = invoice(customer("Template Owner"));
  getDb().run(
    "INSERT INTO recurring_invoices (customer_id, template_invoice_id, frequency, next_run_date) VALUES (?, ?, 'monthly', '2026-02-01')",
    [customerId, other],
  );
  const res = await call("DELETE", `/customers/${customerId}`);
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toContain("recurring invoices");
});
