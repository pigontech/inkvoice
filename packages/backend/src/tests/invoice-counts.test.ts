// The status tabs on the invoice list show how many invoices each tab holds.
// A tab's number must match the rows the tab shows, so the counts apply the
// list's filters (all but status) and run the same overdue check first.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  countInvoices,
  createCreditNote,
  createInvoice,
  deleteInvoice,
  listInvoices,
  markPaid,
  markSent,
  voidInvoice,
} from "../services/invoice.service";
import type { InvoiceStatus } from "../types/invoice";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-invoice-counts.db";
let app: Hono;
let token: string;
let acme: string;
let beta: string;
let before: ReturnType<typeof countInvoices>;

function makeInvoice(
  customerId: string,
  opts: { issue: string; due?: string; tags?: string[] } = { issue: "2026-03-10" },
) {
  return createInvoice({
    customer_id: customerId,
    issue_date: opts.issue,
    due_date: opts.due,
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    tags: opts.tags,
  });
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "invoicecountspass";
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

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "invoicecountspass" }),
  });
  token = ((await res.json()) as any).data.token;

  before = countInvoices({});
  acme = createCustomer({ name: "Acme Counting" }).id;
  beta = createCustomer({ name: "Beta Counting" }).id;

  // Acme: a tagged draft, a sent invoice that is past due, a paid one with a credit note.
  makeInvoice(acme, { issue: "2026-01-10", tags: ["urgent"] });
  markSent(makeInvoice(acme, { issue: "2026-02-10", due: "2020-03-10" }).id);
  const paid = makeInvoice(acme, { issue: "2026-03-10", due: "2099-04-10" });
  markSent(paid.id);
  markPaid(paid.id);
  createCreditNote(paid.id);

  // Beta: one sent, one voided, one in the trash.
  markSent(makeInvoice(beta, { issue: "2026-04-10", due: "2099-05-10" }).id);
  const voided = makeInvoice(beta, { issue: "2026-05-10", due: "2099-06-10" });
  markSent(voided.id);
  voidInvoice(voided.id);
  deleteInvoice(makeInvoice(beta, { issue: "2026-06-10" }).id);
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

const zero = {
  draft: 0,
  sent: 0,
  paid: 0,
  partially_paid: 0,
  overdue: 0,
  written_off: 0,
  voided: 0,
  complete: 0,
};

describe("countInvoices", () => {
  test("counts each status for the filters, with past-due invoices already overdue", () => {
    expect(countInvoices({ customer_id: acme }).by_status).toEqual({
      ...zero,
      draft: 1,
      overdue: 1,
      paid: 1,
    });
    // Credit notes and the trash stay out of the status tabs.
    expect(countInvoices({ customer_id: beta }).by_status).toEqual({ ...zero, sent: 1, voided: 1 });
  });

  test("each tab's number matches the rows the list shows for it", () => {
    const filterSets = [
      { search: "Acme Counting" },
      { from: "2026-02-01", to: "2026-04-30" },
      { tags: "URGENT" },
      { customer_id: beta, from: "2026-05-01" },
    ];
    for (const filters of filterSets) {
      const counts = countInvoices(filters);
      for (const status of Object.keys(zero) as InvoiceStatus[]) {
        const listed = listInvoices({ ...filters, status, page: 1, limit: 1 });
        expect({ filters, status, count: counts.by_status[status] }).toEqual({
          filters,
          status,
          count: listed.total,
        });
      }
    }
    expect(countInvoices({ tags: "urgent" }).by_status).toEqual({ ...zero, draft: 1 });
  });

  test("totals ignore the filters and leave out the trash", () => {
    const after = countInvoices({ customer_id: acme, search: "nothing matches this" });
    expect(Object.values(after.by_status).every((n) => n === 0)).toBe(true);
    expect(after.totals).toEqual({
      invoices: before.totals.invoices + 5,
      credit_notes: before.totals.credit_notes + 1,
    });
  });
});

describe("GET /api/v1/invoices/counts", () => {
  test("returns the counts for the query's filters", async () => {
    const res = await app.request(`/api/v1/invoices/counts?customer_id=${acme}&tags=urgent`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.by_status).toEqual({ ...zero, draft: 1 });
    expect(body.data.totals.credit_notes).toBe(before.totals.credit_notes + 1);
  });

  test("ignores a status in the query, so every tab keeps its number", async () => {
    const res = await app.request(`/api/v1/invoices/counts?customer_id=${beta}&status=voided`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as any;
    expect(body.data.by_status).toEqual({ ...zero, sent: 1, voided: 1 });
  });
});

describe("GET /api/v1/invoices/export/csv", () => {
  test("exports the credit notes when asked for that type, as the credit notes view does", async () => {
    const res = await app.request(
      `/api/v1/invoices/export/csv?type=credit_note&customer_id=${acme}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(200);
    const lines = (await res.text()).trim().split("\n");
    // The header row and the one credit note.
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("Acme Counting");
  });
});
