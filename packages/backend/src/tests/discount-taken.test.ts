/**
 * An early-payment discount that a customer took lowers the tax on the day of
 * the payment that took it: how it is split over the tax rates, what a credit
 * note makes of it, and what the DATEV file says.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { customerAccount } from "../services/customer-account";
import {
  buildDatevFile,
  type DatevChart,
  type DatevDataset,
  discountAccount,
} from "../services/datev-export.service";
import { discountsTaken } from "../services/discount-taken";
import {
  createCreditNote,
  createInvoice,
  finaliseForSending,
  getInvoice,
} from "../services/invoice.service";
import { deletePayment, recordPayment } from "../services/payment.service";
import { getTaxSummary } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition } from "../services/tax.service";
import { round2 } from "../utils/currency";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-discount-taken.db";

function removeDb() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  removeDb();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({ currency: "EUR", base_currency: "EUR", company_country: "DE" });
});

afterAll(() => {
  resetEnvCache();
  closeDatabase();
  removeDb();
});

const item = (unit_price: number, tax_rate: number, more: object = {}) => ({
  description: `At ${tax_rate}`,
  quantity: 1,
  unit_price,
  tax_rate,
  ...more,
});

const TWO_RATES = [item(100, 19), item(100, 7)];

let year = 2030;

/** An invoice of January in a year of its own, so that no test sees another's. */
function scene(items: object[], fields: object = {}, country = "DE") {
  year++;
  const customerId = createCustomer({ name: `Customer ${year}`, country }).id;
  const { id } = finaliseForSending(
    createInvoice({
      customer_id: customerId,
      issue_date: `${year}-01-20`,
      due_date: `${year}-02-20`,
      currency: "EUR",
      cash_discount_type: "percentage",
      cash_discount_value: 2,
      cash_discount_days: 14,
      items,
      ...fields,
    } as Parameters<typeof createInvoice>[0]).id,
  )!;
  const own = year;
  const pay = (amount: number, day: string, apply_cash_discount?: boolean) => {
    const res = recordPayment(id, { amount, payment_date: `${own}-${day}`, apply_cash_discount });
    if (!res.success) throw new Error(res.error);
    return res.data.id;
  };
  const credit = (day: string, line?: number) => {
    const lines = getInvoice(id)!.items;
    const made = createCreditNote(
      id,
      line === undefined ? {} : { items: [{ item_id: lines[line].id, quantity: 1 }] },
    );
    if (!made.success) throw new Error(made.error);
    getDb().run("UPDATE invoices SET issue_date = ? WHERE id = ?", [`${own}-${day}`, made.data.id]);
    return finaliseForSending(made.data.id)!.id;
  };
  /** What was taken in the months from `from` to `to`: day, amount, and net and taxes per rate. */
  const taken = (from = "01", to = "12") =>
    discountsTaken({ date_from: `${own}-${from}-01`, date_to: `${own}-${to}-31` }).map((t) => [
      t.date.slice(5),
      t.amount,
      ...t.parts.map((p) => [p.tax_rate, p.net, ...p.taxes.map((tax) => tax.tax_amount)]),
    ]);
  const datev = (dataset: DatevDataset, chart: DatevChart = "03") => {
    const { body } = buildDatevFile(dataset, {
      consultantNumber: 29098,
      clientNumber: 55003,
      chart,
      accountLength: 4,
      debtorAccount: 10000,
      bankAccount: 1200,
      from: `${own}-01-01`,
      to: `${own}-12-31`,
    });
    return new TextDecoder("windows-1252")
      .decode(body)
      .trimEnd()
      .split("\r\n")
      .slice(2)
      .map((row) => row.split(";"))
      .map((f) => [f[0], f[1], f[6], f[7], f[9], f[10], f[13]].map((v) => v.replace(/"/g, "")));
  };
  return { id, customerId, year: own, pay, credit, taken, datev };
}

describe("the discount by tax rate", () => {
  test("in proportion to the gross amounts, on the day of the payment", () => {
    const { pay, taken } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    // 2 % of 119 and of 107.
    expect(taken()).toEqual([["02-03", 4.52, [19, 2, 0.38], [7, 2, 0.14]]]);
    expect(taken("01", "01")).toEqual([]);
    expect(taken("03")).toEqual([]);
  });

  test("the parts add up to the cent", () => {
    for (const amount of [0.01, 0.03, 1, 3.33, 7.77, 19.99]) {
      const { id, pay } = scene([item(33.33, 19), item(12.34, 7), item(5.55, 0)], {
        cash_discount_type: "amount",
        cash_discount_value: amount,
      });
      const { total } = getInvoice(id)!;
      pay(round2(total - amount), "01-25", true);
      const [found] = discountsTaken({ date_from: `${year}-01-01`, date_to: `${year}-12-31` });
      expect(found.amount).toBe(amount);
      const sum = found.parts.reduce(
        (all, { net, taxes }) => taxes.reduce((s, tax) => s + tax.tax_amount, all + net),
        0,
      );
      expect(round2(sum)).toBe(amount);
    }
  });

  test("after a discount on the whole invoice, and with no tax at all", () => {
    const lowered = scene(TWO_RATES, { discount_type: "percentage", discount_value: 50 });
    lowered.pay(110.74, "01-25", true);
    expect(lowered.taken()).toEqual([["01-25", 2.26, [19, 1, 0.19], [7, 1, 0.07]]]);

    const untaxed = scene([item(1000, 0)]);
    untaxed.pay(980, "01-25", true);
    expect(untaxed.taken()).toEqual([["01-25", 20, [0, 20, 0]]]);
  });

  test("a combined tax is lowered in each of its taxes", () => {
    const gst = createTaxDefinition({ name: "GST", rate: 5 }).id;
    const qst = createTaxDefinition({ name: "QST", rate: 9.975 }).id;
    const both = createTaxDefinition({ name: "GST + QST", component_ids: [gst, qst] } as never).id;
    const { pay, taken, year } = scene([
      { description: "Book", quantity: 1, unit_price: 1000, tax_id: both },
    ]);
    pay(1126.75, "01-25", true);
    expect(taken()).toEqual([["01-25", 23, [14.975, 20, 1, 2]]]);
    const [{ parts }] = discountsTaken({ date_from: `${year}-01-01`, date_to: `${year}-12-31` });
    expect(parts[0].taxes.map((tax) => [tax.tax_name, tax.tax_rate])).toEqual([
      ["GST", 5],
      ["QST", 9.975],
    ]);
  });
});

describe("the day of the discount", () => {
  test("a later payment does not move it, here and on the customer's account", () => {
    const { customerId, pay, taken, year } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    pay(10, "06-15");
    expect(taken().map(([day, amount]) => [day, amount])).toEqual([["02-03", 4.52]]);
    expect(
      customerAccount(customerId).map(({ kind, date, change }) => [kind, date, round2(change)]),
    ).toEqual([
      ["invoice", `${year}-01-20`, 226],
      ["payment", `${year}-02-03`, -221.48],
      ["early_payment_discount", `${year}-02-03`, -4.52],
      ["payment", `${year}-06-15`, -10],
    ]);
  });

  test("it goes with the payment that took it", () => {
    const { id, pay, taken } = scene(TWO_RATES);
    const first = pay(221.48, "02-03", true);
    const later = pay(10, "06-15");
    deletePayment(id, later);
    expect(getInvoice(id)!.cash_discount_applied).toBe(4.52);
    deletePayment(id, first);
    expect(getInvoice(id)!.cash_discount_applied).toBe(0);
    expect(taken()).toEqual([]);
  });

  test("a voided invoice and one in the trash have none", () => {
    const { id, pay, taken } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    getDb().run("UPDATE invoices SET deleted_at = datetime('now') WHERE id = ?", [id]);
    expect(taken()).toEqual([]);
    getDb().run("UPDATE invoices SET deleted_at = NULL, status = 'voided' WHERE id = ?", [id]);
    expect(taken()).toEqual([]);
    getDb().run("UPDATE invoices SET status = 'complete' WHERE id = ?", [id]);
    expect(taken()).toHaveLength(1);
  });
});

describe("with credit notes", () => {
  test("one for the whole invoice charges the discount again, on its own day", () => {
    const { pay, credit, taken } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    credit("06-01");
    expect(taken()).toEqual([
      ["02-03", 4.52, [19, 2, 0.38], [7, 2, 0.14]],
      ["06-01", -4.52, [19, -2, -0.38], [7, -2, -0.14]],
    ]);
    // What was reported for the first months stays.
    expect(taken("01", "03")).toHaveLength(1);
  });

  test("one for a part leaves the discount", () => {
    const { pay, credit, taken } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    credit("06-01", 1);
    expect(taken()).toHaveLength(1);
  });

  test("what was credited before the payment has no part in the discount", () => {
    const { pay, credit, taken } = scene(TWO_RATES);
    credit("01-22", 1);
    pay(116.62, "02-03", true);
    expect(taken()).toEqual([["02-03", 2.38, [19, 2, 0.38]]]);
  });
});

describe("the tax summary", () => {
  const months = (own: number, from: string, to: string) =>
    getTaxSummary({ date_from: `${own}-${from}-01`, date_to: `${own}-${to}-31` });
  const row = (tax_rate: number, taxable_amount: number, tax_collected: number) => ({
    tax_name: "No Tax",
    tax_rate,
    taxable_amount,
    tax_collected,
  });

  test("the discount has rows of its own in the month of the payment, and lowers the totals", () => {
    const { year, pay } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    const issued = [row(7, 100, 7), row(19, 100, 19)];
    const discount = [row(7, -2, -0.14), row(19, -2, -0.38)];
    expect(months(year, "01", "01")).toEqual({
      rows: issued,
      totals: { taxable_amount: 200, tax_collected: 26 },
      written_off_tax: 0,
    });
    expect(months(year, "02", "02")).toEqual({
      rows: [],
      totals: { taxable_amount: -4, tax_collected: -0.52 },
      written_off_tax: 0,
      early_payment_discount: {
        rows: discount,
        totals: { taxable_amount: -4, tax_collected: -0.52 },
        in_totals: true,
      },
    });
    expect(months(year, "01", "02")).toMatchObject({
      rows: issued,
      totals: { taxable_amount: 196, tax_collected: 25.48 },
      early_payment_discount: { rows: discount },
    });
  });

  test("where a document has to come first, it is only named", () => {
    const { year, pay } = scene(TWO_RATES);
    pay(221.48, "02-03", true);
    for (const company_country of ["FR", "GB", "ES", "US", ""]) {
      updateSettings({ company_country });
      expect(months(year, "01", "12")).toMatchObject({
        totals: { taxable_amount: 200, tax_collected: 26 },
        early_payment_discount: {
          rows: [row(7, -2, -0.14), row(19, -2, -0.38)],
          in_totals: false,
        },
      });
    }
    // The tax stays what the invoice says.
    for (const company_country of ["BE", "CA"]) {
      updateSettings({ company_country });
      expect(months(year, "01", "12")).not.toHaveProperty("early_payment_discount");
    }
    updateSettings({ company_country: "DE" });
  });

  test("without a discount it has nothing new", () => {
    const { year, pay } = scene(TWO_RATES);
    pay(221.48, "02-03", false);
    expect(Object.keys(months(year, "01", "12"))).toEqual(["rows", "totals", "written_off_tax"]);
  });

  test("it counts in the base currency, at the rate of the invoice", () => {
    const { year, pay } = scene([item(1000, 19)], { currency: "USD", exchange_rate: 0.5 });
    pay(1166.2, "02-03", true);
    expect(months(year, "02", "02").totals).toEqual({ taxable_amount: -10, tax_collected: -1.9 });
  });
});

describe("the DATEV payments file", () => {
  test("books the discount by rate next to its payment, so the open item closes", () => {
    const s = scene(TWO_RATES);
    s.pay(221.48, "02-03", true);
    const { invoice_number: number } = getInvoice(s.id)!;
    const name = `Customer ${s.year}`;
    const of = (accounts: [string, string]) => [
      ["221,48", "S", "1200", "10000", "0302", number, name],
      ["2,38", "S", accounts[0], "10000", "0302", number, `Skonto ${name}`],
      ["2,14", "S", accounts[1], "10000", "0302", number, `Skonto ${name}`],
    ];
    expect(s.datev("payments", "03")).toEqual(of(["8736", "8731"]));
    expect(s.datev("payments", "04")).toEqual(of(["4736", "4731"]));
    // The invoices are booked in full, as before.
    expect(s.datev("invoices").map((row) => row[0])).toEqual(["119,00", "107,00"]);
  });

  test("a discount that a credit note charges again is booked the other way round", () => {
    const s = scene([item(100, 19)]);
    s.pay(116.62, "02-03", true);
    s.credit("06-01");
    expect(s.datev("payments").map((row) => row.slice(0, 5))).toEqual([
      ["116,62", "S", "1200", "10000", "0302"],
      ["2,38", "S", "8736", "10000", "0302"],
      ["2,38", "H", "8736", "10000", "0106"],
    ]);
  });

  test("in another currency the payment and the discount come to the invoice's euros", () => {
    const s = scene([item(1000.35, 0)], { currency: "USD", exchange_rate: 0.8537 }, "US");
    s.pay(980.34, "01-25", true);
    const cents = (rows: string[][]) =>
      rows.reduce((sum, [amount]) => sum + Number(amount.replace(",", "")), 0);
    expect(cents(s.datev("payments"))).toBe(cents(s.datev("invoices")));
  });

  test("the accounts go by the rate and the customer like those for revenue", () => {
    const account = (rate: number, country: string | null, small = false) =>
      (["03", "04"] as const).map((chart) => discountAccount(chart, rate, country, small));
    expect(account(19, "DE")).toEqual([8736, 4736]);
    expect(account(7, "DE")).toEqual([8731, 4731]);
    expect(account(0, "AT")).toEqual([8742, 4742]);
    expect(account(0, "US")).toEqual([8730, 4730]);
    expect(account(0, "DE", true)).toEqual([8730, 4730]);
    expect(account(0, null)).toEqual([8730, 4730]);
    expect(account(16, "DE")).toEqual([8730, 4730]);
  });
});
