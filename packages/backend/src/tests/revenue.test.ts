// What counts as revenue: an invoice counts as soon as money came in on it,
// whatever its status is, unless it is a draft or voided. By customer and on
// the customer page that is what was paid, by product the invoice's lines.
// The dashboard and profit and loss count the total of settled invoices, less
// the credit notes that are paid or helped to settle one.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, getCustomer } from "../services/customer.service";
import { getRevenueChart, getStats, getTopCustomersByRevenue } from "../services/dashboard.service";
import {
  createCreditNote,
  createInvoice,
  deleteInvoice,
  finaliseForSending,
  getInvoice,
  markComplete,
  settleInvoice,
  voidInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import {
  getProfitAndLoss,
  getRevenueByCustomer,
  getRevenueByProduct,
  getTaxSummary,
} from "../services/report.service";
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

describe("the dashboard and profit and loss", () => {
  /** What one scene brings in, in every place that counts settled revenue. */
  function settled(name: string) {
    const counted = () => ({
      stats: getStats().total_revenue,
      trend: getStats().trends.total_revenue.reduce((sum, v) => sum + v, 0),
      chart: getRevenueChart().reduce((sum, m) => sum + m.revenue, 0),
      profitAndLoss: getProfitAndLoss({}).revenue,
    });
    const before = counted();
    const { invoice } = scene(name);
    const revenue = () => {
      const now = counted();
      const places = [
        now.stats - before.stats,
        now.trend - before.trend,
        now.chart - before.chart,
        now.profitAndLoss - before.profitAndLoss,
        getTopCustomersByRevenue(1000).find((c) => c.name === name)?.total_revenue ?? 0,
        getRevenueByProduct({}).rows.find((r) => r.product_name === `Work for ${name}`)
          ?.total_revenue ?? 0,
      ].map((v) => Math.round(v * 100) / 100);
      return places;
    };
    // An invoice of this month, so that the chart has it in every year.
    const today = new Date().toISOString().slice(0, 10);
    return {
      invoice: (extra = {}) => invoice({ issue_date: today, due_date: null, ...extra }),
      revenue,
    };
  }
  /** A sent credit note over part of an invoice's one line. */
  function credit(id: string, share: number) {
    const item = getInvoice(id)!.items[0]!;
    const note = createCreditNote(id, { items: [{ item_id: item.id, quantity: share }] });
    if (!note.success) throw new Error(note.error);
    return finaliseForSending(note.data.id)!.id;
  }
  /** Dashboard, its trend and chart, profit and loss and top customers; then by product. */
  const all = (amount: number, product = amount) => [
    amount,
    amount,
    amount,
    amount,
    amount,
    product,
  ];

  test("an invoice paid in full counts in full until its credit note is paid", () => {
    const { invoice, revenue } = settled("Refund");
    const id = invoice();
    pay(id, 1000);
    const note = credit(id, 0.6);
    expect(revenue()).toEqual(all(1000));
    settleInvoice(note);
    expect(revenue()).toEqual(all(400));
  });

  test("a credit note that settled the invoice counts once, marked as paid or not", () => {
    const { invoice, revenue } = settled("Settled by credit");
    const id = invoice();
    const note = credit(id, 0.6);
    expect(revenue()).toEqual(all(0));
    pay(id, 400);
    expect(getInvoice(id)!.status).toBe("paid");
    expect(revenue()).toEqual(all(400));
    markComplete(id);
    expect(revenue()).toEqual(all(400));
    settleInvoice(note);
    expect(revenue()).toEqual(all(400));
  });

  test("so does one that credits more than was open", () => {
    const { invoice, revenue } = settled("Credited too much");
    const id = invoice();
    pay(id, 700);
    const note = credit(id, 0.6);
    expect(getInvoice(id)!.status).toBe("paid");
    expect(revenue()).toEqual(all(400));
    settleInvoice(note);
    expect(revenue()).toEqual(all(400));
  });

  test("once it is voided or in the trash, the invoice is open again and counts nothing", () => {
    const { invoice, revenue } = settled("Voided credit");
    const [first, second] = [invoice(), invoice()];
    const notes = [credit(first, 0.6), credit(second, 0.6)];
    pay(first, 400);
    pay(second, 400);
    expect(revenue()).toEqual(all(800));
    voidInvoice(notes[0]!);
    // By product, a partly paid invoice counts with its lines in full.
    expect(revenue()).toEqual(all(400, 1400));
    deleteInvoice(notes[1]!);
    expect(revenue()).toEqual(all(0, 2000));
  });

  test("nor does a credit note count for an invoice in the trash", () => {
    const { invoice, revenue } = settled("Trashed invoice");
    const id = invoice();
    credit(id, 0.6);
    pay(id, 400);
    deleteInvoice(id);
    expect(revenue()).toEqual(all(0));
  });

  test("two credit notes, one of them marked as paid", () => {
    const { invoice, revenue } = settled("Two credits");
    const id = invoice();
    const [first] = [credit(id, 0.3), credit(id, 0.3)];
    pay(id, 400);
    expect(revenue()).toEqual(all(400));
    settleInvoice(first);
    expect(revenue()).toEqual(all(400));
  });

  test("an early-payment discount covers its part, so the credit note waits", () => {
    const { invoice, revenue } = settled("Discount");
    const id = invoice();
    getDb().run("UPDATE invoices SET cash_discount_applied = 50 WHERE id = ?", [id]);
    pay(id, 950);
    credit(id, 0.6);
    expect(getInvoice(id)!.status).toBe("paid");
    expect(revenue()).toEqual(all(1000));
  });

  test("a second currency counts in the base currency, and a rest below its unit is none", () => {
    const { invoice, revenue } = settled("Yen");
    const id = invoice({ currency: "JPY", exchange_rate: 0.5 });
    credit(id, 0.6);
    pay(id, 400);
    expect(revenue()).toEqual(all(200));
    const rounded = invoice({ currency: "JPY", exchange_rate: 0.5 });
    pay(rounded, 999.6);
    credit(rounded, 0.6);
    expect(revenue()).toEqual(all(700));
  });

  test("each document counts in the month of its own date", () => {
    const { invoice } = settled("Months");
    const month = (back: number) => {
      const now = new Date();
      return new Date(Date.UTC(now.getFullYear(), now.getMonth() - back, 1))
        .toISOString()
        .slice(0, 10);
    };
    const [last, current] = [month(1), month(0)];
    const byMonth = () => {
      const chart = getRevenueChart();
      const trend = getStats().trends.total_revenue;
      const report = getProfitAndLoss({}).months;
      return [last, current].map((day, i) => [
        chart.find((m) => m.month === day.slice(0, 7))?.revenue ?? 0,
        trend[10 + i]!,
        report.find((m) => m.month === day.slice(0, 7))?.revenue ?? 0,
      ]);
    };
    const before = byMonth();
    const id = invoice({ issue_date: last });
    credit(id, 0.6);
    pay(id, 400);
    const change = byMonth().map((places, i) => places.map((v, k) => v - before[i]![k]!));
    expect(change).toEqual([
      [1000, 1000, 1000],
      [-600, -600, -600],
    ]);
    // A range that ends before the credit note does not have it.
    const range = { date_from: last, date_to: last };
    expect(getProfitAndLoss(range).months.map((m) => m.month)).toEqual([last.slice(0, 7)]);
  });

  test("the tax summary goes by what was issued and does not change with a payment", () => {
    const { invoice } = settled("Taxed");
    const taxable = () => getTaxSummary({}).totals.taxable_amount;
    const before = taxable();
    const id = invoice();
    const note = credit(id, 0.6);
    expect(taxable() - before).toBeCloseTo(400, 2);
    pay(id, 400);
    settleInvoice(note);
    expect(taxable() - before).toBeCloseTo(400, 2);
  });
});
