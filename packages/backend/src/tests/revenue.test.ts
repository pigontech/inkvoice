// What counts as revenue: an invoice counts as soon as money came in on it,
// whatever its status is, unless it is a draft or voided. By customer and on
// the customer page that is what was paid, by product the invoice's lines, also
// when it is paid without a payment on it. The dashboard and profit and loss
// count the total of settled invoices, less the credit notes that are paid or
// helped to settle one. What was written off is no revenue anywhere, and has a
// report of its own.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer, getCustomer, listCustomers } from "../services/customer.service";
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
  getWrittenOff,
} from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { undoWriteOff, writeOffInvoice } from "../services/write-off.service";
import { todayIso } from "../utils/date";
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
  test("are counted beside a customer's invoices, not among them", () => {
    const { invoice } = scene("Counted");
    const id = invoice();
    invoice();
    const counts = () => {
      const listed = listCustomers({ page: 1, limit: 100, search: "Counted" }).items[0]!;
      const { invoice_count, credit_note_count, last_invoice_date } = getCustomer(listed.id)!;
      expect(listed).toMatchObject({ invoice_count, credit_note_count });
      return [invoice_count, credit_note_count, last_invoice_date];
    };
    expect(counts()).toEqual([2, 0, "2026-11-02"]);
    expect(createCreditNote(id).success).toBe(true);
    expect(counts()).toEqual([2, 1, "2026-11-02"]);

    createCustomer({ name: "Nothing yet" });
    const nothing = listCustomers({ page: 1, limit: 1, search: "Nothing yet" }).items[0]!;
    expect(nothing).toMatchObject({ invoice_count: 0, credit_note_count: 0 });
    expect(getCustomer(nothing.id)).toMatchObject({ invoice_count: 0, last_invoice_date: null });
  });

  test("come off once they are marked as paid", () => {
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
    const paidBack = { page: 0, customer: 0, invoices: 1, product: 0 };
    expect(revenue()).toMatchObject(paidBack);
    markComplete(note.data.id);
    expect(revenue()).toMatchObject(paidBack);
  });

  test("take their quantity off by product, and leave the average price", () => {
    const customer_id = createCustomer({ name: "Posters" }).id;
    const range = { date_from: "2026-11-01", date_to: "2026-11-30" };
    const posters = () => getRevenueByProduct(range).rows.find((r) => r.product_name === "Poster");
    const id = finaliseForSending(
      createInvoice({
        customer_id,
        issue_date: "2026-11-02",
        currency: "EUR",
        items: [{ description: "Poster", quantity: 10, unit_price: 45 }],
      }).id,
    )!.id;
    const credit = (quantity: number) => {
      const item_id = getInvoice(id)!.items[0]!.id;
      const note = createCreditNote(id, { items: [{ item_id, quantity }] });
      if (!note.success) throw new Error(note.error);
      getDb().run("UPDATE invoices SET issue_date = '2026-11-20' WHERE id = ?", [note.data.id]);
      finaliseForSending(note.data.id);
    };
    credit(2);
    pay(id, 360);
    expect(posters()).toMatchObject({
      quantity_sold: 8,
      total_revenue: 360,
      average_price: 45,
      monthly_quantities: [8],
    });
    credit(8);
    expect(posters()).toMatchObject({ quantity_sold: 0, total_revenue: 0, average_price: 0 });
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

  test("one that is paid waits until its invoice counts", () => {
    const { invoice, revenue } = settled("Credited before it is paid");
    const [unpaid, part, voided] = [invoice(), invoice(), invoice()];
    settleInvoice(credit(unpaid, 1));
    expect(revenue()).toEqual(all(0));
    pay(part, 200);
    markComplete(settleInvoice(credit(part, 0.3))!.invoice.id);
    // By product, a partly paid invoice counts with its lines in full.
    expect(revenue()).toEqual(all(0, 1000));
    settleInvoice(credit(voided, 0.3));
    voidInvoice(voided);
    expect(revenue()).toEqual(all(0, 1000));
    pay(part, 500);
    expect(revenue()).toEqual(all(700));
  });

  test("one without an invoice counts once it is paid", () => {
    const { invoice, revenue } = settled("Standalone credit");
    const [first, second] = [invoice(), invoice()];
    pay(first, 1000);
    const note = credit(second, 0.3);
    getDb().run("UPDATE invoices SET reference_invoice_id = NULL WHERE id = ?", [note]);
    expect(revenue()).toEqual(all(1000));
    settleInvoice(note);
    expect(revenue()).toEqual(all(700));
  });

  test("nor does a credit note count for an invoice in the trash", () => {
    const { invoice, revenue } = settled("Trashed invoice");
    const id = invoice();
    credit(id, 0.6);
    pay(id, 400);
    deleteInvoice(id);
    expect(revenue()).toEqual(all(0));
  });

  test("an invoice credited in full and then marked as paid brings in nothing", () => {
    const { invoice, revenue } = settled("Credited in full");
    const id = invoice();
    credit(id, 1);
    expect(revenue()).toEqual(all(0));
    settleInvoice(id);
    expect(getInvoice(id)!).toMatchObject({ status: "paid", amount_paid: 0 });
    expect(revenue()).toEqual(all(0));
    markComplete(id);
    expect(revenue()).toEqual(all(0));
  });

  test("one that is paid without a payment on it counts in full, less its credit note", () => {
    const { invoice, revenue } = settled("Paid without a payment");
    const [first, second] = [invoice(), invoice()];
    setStatus(first, "paid");
    expect(revenue()).toEqual(all(1000));
    credit(second, 0.6);
    setStatus(second, "paid");
    expect(revenue()).toEqual(all(1400));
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
    expect(revenue()).toEqual(all(950));
  });

  test("a discount for paying early is no revenue, as in the report by customer", () => {
    const { invoice, revenue } = settled("Paid early");
    const id = invoice();
    getDb().run("UPDATE invoices SET cash_discount_applied = 20 WHERE id = ?", [id]);
    pay(id, 980);
    expect(getInvoice(id)!.status).toBe("paid");
    const byCustomer = () =>
      getRevenueByCustomer({}).find((r) => r.customer_name === "Paid early")!.total_revenue;
    expect(revenue()).toEqual(all(980));
    expect(byCustomer()).toBe(980);

    // A credit note for all of it takes the discount back too: 980 were paid and went back.
    const note = credit(id, 1);
    expect(revenue()).toEqual(all(980));
    settleInvoice(note);
    expect(revenue()).toEqual(all(0));
    expect(byCustomer()).toBe(0);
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
    // Today is a day in UTC, which can still be in the month before.
    const note = credit(id, 0.6);
    getDb().run("UPDATE invoices SET issue_date = ? WHERE id = ?", [current, note]);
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

  describe("what was written off", () => {
    const by = { id: null, name: "admin" };
    const writeOff = (id: string, kind: "small_difference" | "bad_debt") =>
      writeOffInvoice(id, { kind }, by);

    test("a small difference comes off a paid invoice, and is back after undo", () => {
      const { invoice, revenue } = settled("Bank fee");
      const id = invoice();
      pay(id, 990);
      expect(revenue()).toEqual(all(0, 1000));
      writeOff(id, "small_difference");
      expect(revenue()).toEqual(all(990));
      markComplete(id);
      expect(revenue()).toEqual(all(990));
      setStatus(id, "paid");
      undoWriteOff(id, by);
      expect(revenue()).toEqual(all(0, 1000));
    });

    test("of a bad debt only the part that was paid counts", () => {
      const { invoice, revenue } = settled("Insolvent");
      const [unpaid, part] = [invoice(), invoice()];
      writeOff(unpaid, "bad_debt");
      expect(revenue()).toEqual(all(0));
      pay(part, 400);
      writeOff(part, "bad_debt");
      expect(revenue()).toEqual(all(400));
      pay(part, 100);
      expect(revenue()).toEqual(all(500));
      pay(part, 500);
      expect(revenue()).toEqual(all(1000));
      undoWriteOff(unpaid, by);
      expect(revenue()).toEqual(all(1000));
    });

    test("next to a credit note, which counts once, marked as paid or not", () => {
      const { invoice, revenue } = settled("Credited and lost");
      const [bad, small] = [invoice(), invoice()];
      const badNote = credit(bad, 0.3);
      pay(bad, 200);
      writeOff(bad, "bad_debt");
      expect(revenue()).toEqual(all(200, 1200 - 1000));
      settleInvoice(badNote);
      expect(revenue()).toEqual(all(200));
      const smallNote = credit(small, 0.6);
      pay(small, 390);
      writeOff(small, "small_difference");
      expect(revenue()).toEqual(all(590));
      settleInvoice(smallNote);
      expect(revenue()).toEqual(all(590));
    });

    test("nothing at all for a bad debt that was partly credited and never paid", () => {
      const { invoice, revenue } = settled("Credited, never paid");
      const id = invoice();
      credit(id, 0.3);
      writeOff(id, "bad_debt");
      expect(revenue()).toEqual(all(0));
    });

    test("with a discount, in yen and in a second currency", () => {
      const { invoice, revenue } = settled("Foreign loss");
      const yen = invoice({ currency: "JPY", exchange_rate: 0.5 });
      getDb().run("UPDATE invoices SET cash_discount_applied = 100 WHERE id = ?", [yen]);
      pay(yen, 500);
      writeOff(yen, "bad_debt");
      // 1,000 less the discount of 100 and the 400 that were never paid, at 0.5.
      expect(revenue()).toEqual(all(250));
    });

    test("by customer and on the customer page it is what was paid, as before", () => {
      const { invoice, revenue } = scene("Paid part");
      const id = invoice();
      pay(id, 400);
      const { product: _, ...before } = revenue();
      writeOff(id, "bad_debt");
      expect(revenue()).toEqual({ ...before, product: 400 });
      expect(before).toEqual({ page: 400, customer: 400, invoices: 1, units: 1 });
    });

    test("the report has it on its own day with its tax, and the others name the sum", () => {
      const { invoice } = settled("Two rates");
      const on = "2025-03-14";
      const range = { date_from: on, date_to: on };
      const empty = { count: 0, amount: 0, tax: 0 };
      expect(getWrittenOff(range)).toEqual({
        base_currency: "EUR",
        rows: [],
        totals: { small_difference: empty, bad_debt: empty, all: empty },
      });
      // 1,000 at 20 % and 500 at 10 %: 250 of tax in 1,750.
      const lines = {
        issue_date: "2025-03-01",
        items: [
          { description: "Work", quantity: 1, unit_price: 1000, tax_rate: 20 },
          { description: "Books", quantity: 1, unit_price: 500, tax_rate: 10 },
        ],
      };
      const [bad, small] = [
        invoice({ ...lines, currency: "USD", exchange_rate: 0.5 }),
        invoice(lines),
      ];
      const issued = { date_from: "2025-03-01", date_to: "2025-03-01" };
      const taxes = getTaxSummary(issued);
      expect(taxes).toMatchObject({ totals: { tax_collected: 375 }, written_off_tax: 0 });
      pay(bad, 875);
      pay(small, 1743);
      writeOffInvoice(bad, { kind: "bad_debt", date: on, note: "Insolvent" }, by);
      writeOffInvoice(small, { kind: "small_difference", date: on }, by);

      const report = getWrittenOff(range);
      const rows = [
        { id: small, kind: "small_difference", currency: "EUR", amount: 7, tax: 1 },
        { id: bad, kind: "bad_debt", currency: "USD", amount: 875, tax: 125 },
      ].map((row) => ({
        ...row,
        date: on,
        customer_name: "Two rates",
        invoice_number: getInvoice(row.id)!.invoice_number,
      }));
      expect(report.rows).toEqual(rows as typeof report.rows);
      expect(report.totals).toEqual({
        small_difference: { count: 1, amount: 7, tax: 1 },
        bad_debt: { count: 1, amount: 437.5, tax: 62.5 },
        all: { count: 2, amount: 444.5, tax: 63.5 },
      });
      // The tax of the invoices stays; what is lost of it belongs to the day of the write-off.
      expect(getTaxSummary(issued)).toEqual(taxes);
      expect(getTaxSummary(range)).toMatchObject({ rows: [], written_off_tax: 63.5 });
      expect(getProfitAndLoss(range)).toMatchObject({ revenue: 0, net: 0, written_off: 444.5 });
      const { revenue, net, written_off } = getProfitAndLoss(issued);
      expect([revenue, net, written_off]).toEqual([875 * 0.5 + 1743, 875 * 0.5 + 1743, 0]);

      for (const id of [bad, small]) undoWriteOff(id, by);
      expect(getWrittenOff(range).rows).toEqual([]);
      expect(getTaxSummary(range).written_off_tax).toBe(0);
      expect(getProfitAndLoss(range).written_off).toBe(0);
      writeOffInvoice(bad, { kind: "bad_debt", date: todayIso() }, by);
      deleteInvoice(bad);
      expect(getWrittenOff({}).rows.map((r) => r.id)).not.toContain(bad);
    });
  });
});
