// What counts as revenue: an invoice counts as soon as money came in on it,
// whatever its status is, unless it is a draft or voided. By customer and on
// the customer page that is what was paid, by product the invoice's lines.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, getCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  deleteInvoice,
  finaliseForSending,
  markComplete,
  settleInvoice,
  voidInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { getRevenueByCustomer, getRevenueByProduct } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-revenue.db";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR" });
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

/** A customer of its own, and a sent invoice of 1,000 for one hour of `work`. */
function scene(name: string) {
  const customerId = createCustomer({ name }).id;
  const work = `Work for ${name}`;
  const invoice = (extra: Partial<Parameters<typeof createInvoice>[0]> = {}) =>
    finaliseForSending(
      createInvoice({
        customer_id: customerId,
        issue_date: "2026-11-02",
        due_date: "2026-11-30",
        currency: "EUR",
        items: [{ description: work, quantity: 1, unit_price: 1000 }],
        ...extra,
      }).id,
    )!.id;
  /** What the three places say, and how many invoices the customer report counts. */
  const revenue = () => {
    const range = { date_from: "2026-11-01", date_to: "2026-11-30" };
    const customer = getRevenueByCustomer(range).find((r) => r.customer_name === name);
    const product = getRevenueByProduct(range).rows.find((r) => r.product_name === work);
    return {
      page: getCustomer(customerId)!.total_revenue,
      customer: customer?.total_revenue ?? 0,
      invoices: customer?.invoice_count ?? 0,
      product: product?.total_revenue ?? 0,
      units: product?.monthly_quantities[0] ?? 0,
    };
  };
  return { invoice, revenue };
}

const pay = (id: string, amount: number) =>
  recordPayment(id, { amount, payment_date: "2026-11-10" });
const setStatus = (id: string, status: string) =>
  getDb().run("UPDATE invoices SET status = ? WHERE id = ?", [status, id]);

describe("an invoice counts once money came in", () => {
  test("nothing paid, nothing counted, whatever the status", () => {
    const { invoice, revenue } = scene("Unpaid");
    invoice();
    setStatus(invoice(), "overdue");
    expect(revenue()).toEqual({ page: 0, customer: 0, invoices: 0, product: 0, units: 0 });
  });

  for (const status of ["sent", "partially_paid", "overdue"]) {
    test(`a part paid on an invoice that is ${status}`, () => {
      const { invoice, revenue } = scene(`Part ${status}`);
      const id = invoice();
      pay(id, 400);
      setStatus(id, status);
      expect(revenue()).toEqual({ page: 400, customer: 400, invoices: 1, product: 1000, units: 1 });
    });
  }

  test("a paid invoice still counts when it is marked as complete", () => {
    const { invoice, revenue } = scene("Complete");
    const id = invoice();
    pay(id, 1000);
    const paid = revenue();
    expect(paid).toEqual({ page: 1000, customer: 1000, invoices: 1, product: 1000, units: 1 });
    markComplete(id);
    expect(revenue()).toEqual(paid);
  });

  test("a voided invoice and one in the trash do not, although something was paid", () => {
    const { invoice, revenue } = scene("Gone");
    const [voided, trashed] = [invoice(), invoice()];
    pay(voided, 400);
    pay(trashed, 400);
    voidInvoice(voided);
    deleteInvoice(trashed);
    expect(revenue()).toEqual({ page: 0, customer: 0, invoices: 0, product: 0, units: 0 });
  });

  test("a second currency counts in the base currency", () => {
    const { invoice, revenue } = scene("Dollars");
    const id = invoice({ currency: "USD", exchange_rate: 0.5 });
    pay(id, 400);
    setStatus(id, "overdue");
    expect(revenue()).toEqual({ page: 200, customer: 200, invoices: 1, product: 500, units: 1 });
  });
});

describe("credit notes", () => {
  test("come off by product once they are marked as paid, and never by customer", () => {
    const { invoice, revenue } = scene("Credited");
    const id = invoice();
    pay(id, 1000);
    const note = createCreditNote(id);
    if (!note.success) throw new Error(note.error);
    getDb().run("UPDATE invoices SET issue_date = '2026-11-20' WHERE id = ?", [note.data.id]);
    finaliseForSending(note.data.id);
    const paid = { page: 1000, customer: 1000, invoices: 1, product: 1000 };
    expect(revenue()).toMatchObject(paid);
    settleInvoice(note.data.id);
    expect(revenue()).toMatchObject({ ...paid, product: 0 });
    markComplete(note.data.id);
    expect(revenue()).toMatchObject({ ...paid, product: 0 });
  });
});
