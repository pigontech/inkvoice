import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { toPay } from "../services/discount-offer";
import { createInvoice, duplicateInvoice, getInvoice, markSent } from "../services/invoice.service";
import { deletePayment, recordGatewayPayment, recordPayment } from "../services/payment.service";
import { createRecurring, generateInvoice, updateRecurring } from "../services/recurring.service";
import { updateSettings } from "../services/settings.service";
import { addDays } from "../utils/cash-discount";
import { earliestTodayIn, todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-discount-offer.db";
const TODAY = todayIso();
let customerId: string;

type Terms = { type?: string; value?: number; days?: number; issued?: string; currency?: string };

function draft(price = 1000, terms: Terms = {}) {
  return createInvoice({
    customer_id: customerId,
    issue_date: terms.issued ?? TODAY,
    currency: terms.currency ?? "EUR",
    items: [{ description: "Work", quantity: 1, unit_price: price }],
    cash_discount_type: terms.type ?? "percentage",
    cash_discount_value: terms.value ?? 2,
    cash_discount_days: terms.days ?? 10,
  });
}
const issued = (price?: number, terms?: Terms) => markSent(draft(price, terms).id)!;
const offerOf = (id: string) => getInvoice(id)!.discount_offer;
const pay = (id: string, amount: number, day = TODAY, apply?: boolean) =>
  recordPayment(id, { amount, payment_date: day, apply_cash_discount: apply });
const credit = (id: string, amount: number) => {
  const { id: note } = createInvoice({
    customer_id: customerId,
    type: "credit_note",
    reference_invoice_id: id,
    issue_date: TODAY,
    currency: "EUR",
    cash_discount_value: 2,
    cash_discount_days: 10,
    items: [{ description: "Work", quantity: 1, unit_price: -amount }],
  });
  return markSent(note)!;
};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
});

beforeEach(() => {
  // Without a country its day is never ahead of the one here.
  updateSettings({ company_country: "", currency: "EUR" });
  customerId = createCustomer({ name: "Acme" }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("the offer of an invoice", () => {
  test("is stored when it is issued, with the last day and both amounts", () => {
    const { id } = draft();
    const offer = {
      until: addDays(TODAY, 10),
      full_amount: 1000,
      reduced_amount: 980,
      to_pay: 980,
      running: true,
    };
    // A draft shows what it would get.
    expect(offerOf(id)).toEqual(offer);
    expect(toPay(id).reduced).toBeNull();
    expect(
      getDb().query("SELECT discount_offer_until u FROM invoices WHERE id = ?").get(id),
    ).toEqual({ u: null });
    expect(markSent(id)!.discount_offer).toEqual(offer);
    expect(toPay(id)).toEqual({ open: 1000, reduced: 980, until: offer.until });
  });

  test("stays as it was issued after the payment and after its last day", () => {
    const { id } = issued(1000, { issued: addDays(TODAY, -10) });
    pay(id, 980);
    expect(offerOf(id)).toMatchObject({ full_amount: 1000, reduced_amount: 980, to_pay: 0 });
    getDb().run("UPDATE invoices SET discount_offer_until = '2026-01-10' WHERE id = ?", [id]);
    expect(offerOf(id)).toMatchObject({ until: "2026-01-10", reduced_amount: 980, running: false });
    // Another country in Settings, or its terms, change nothing on it either.
    updateSettings({ company_country: "BE" });
    expect(offerOf(id)).toMatchObject({ reduced_amount: 980 });
  });

  test("is not made without a discount, after the last day, or for one that is no discount", () => {
    for (const terms of [
      { value: 0 },
      { days: 0 },
      { issued: addDays(TODAY, -12) },
      { type: "amount", value: 1000 },
      { value: 100 },
      { value: 0.0001 },
    ]) {
      expect(issued(1000, terms).discount_offer).toBeNull();
    }
    expect(issued(0).discount_offer).toBeNull();
  });

  test("is not made by a business in Belgium, on a credit note or with a late fee", () => {
    const { id } = issued();
    expect(credit(id, 100).discount_offer).toBeNull();
    const late = draft();
    getDb().run("UPDATE invoice_items SET is_late_fee = 1 WHERE invoice_id = ?", [late.id]);
    expect(markSent(late.id)!.discount_offer).toBeNull();
    updateSettings({ company_country: "BE" });
    expect(draft().discount_offer).toBeNull();
    expect(issued().discount_offer).toBeNull();
  });

  test("is not on an invoice from before, whose discount is worked out as it was", () => {
    const { id } = issued();
    getDb().run(
      `UPDATE invoices SET discount_offer_until = NULL, discount_offer_full = NULL,
         discount_offer_reduced = NULL WHERE id = ?`,
      [id],
    );
    expect(offerOf(id)).toBeNull();
    expect(toPay(id)).toEqual({ open: 1000, reduced: null, until: null });
    // Without being asked for, nothing takes the discount.
    pay(id, 500);
    expect(pay(id, 490).success).toBe(true);
    expect(getInvoice(id)).toMatchObject({ open_amount: 10, cash_discount_applied: 0 });
    const other = issued();
    getDb().run("UPDATE invoices SET discount_offer_until = NULL WHERE id = ?", [other.id]);
    pay(other.id, 500);
    expect(pay(other.id, 490, TODAY, true).success).toBe(true);
    expect(getInvoice(other.id)).toMatchObject({ status: "paid", cash_discount_applied: 10 });
  });

  test("does not come along to a copy that is still a draft", () => {
    const { id } = issued();
    const copy = duplicateInvoice(id)!;
    expect(
      getDb().query("SELECT discount_offer_full f FROM invoices WHERE id = ?").get(copy.id),
    ).toEqual({ f: null });
  });

  test("is an amount the currency can be paid in", () => {
    expect(issued(1357, { currency: "JPY" }).discount_offer).toMatchObject({
      full_amount: 1357,
      reduced_amount: 1330,
    });
    expect(issued(33.33).discount_offer).toMatchObject({ reduced_amount: 32.66 });
  });

  test("ends with its last day where the business is", () => {
    const night = new Date("2027-01-10T23:30:00Z");
    expect(earliestTodayIn("DE", night)).toBe("2027-01-11");
    expect(earliestTodayIn("GB", night)).toBe("2027-01-10");
    // The last of several zones: Hawaii is ten hours behind.
    expect(earliestTodayIn("US", new Date("2027-01-11T09:30:00Z"))).toBe("2027-01-10");
    expect(earliestTodayIn("US", new Date("2027-01-11T10:30:00Z"))).toBe("2027-01-11");
    for (const unknown of ["", null, undefined, "XX", "Germany"]) {
      expect(earliestTodayIn(unknown, new Date("2027-01-11T11:30:00Z"))).toBe("2027-01-10");
    }
  });
});

describe("what is to be paid", () => {
  test("is what is missing to the reduced amount the invoice names", () => {
    const { id } = issued();
    pay(id, 500);
    expect(toPay(id)).toMatchObject({ open: 500, reduced: 480 });
    expect(pay(id, 490, TODAY, true)).toMatchObject({
      error: "Payment amount must equal the discounted balance",
    });
    expect(pay(id, 480, TODAY, true).success).toBe(true);
    expect(getInvoice(id)).toMatchObject({ status: "paid", cash_discount_applied: 20 });
    expect(toPay(id)).toEqual({ open: 0, reduced: null, until: null });
  });

  test("goes down with a credit note, in proportion or by all of a fixed discount", () => {
    const percent = issued();
    credit(percent.id, 200);
    expect(toPay(percent.id)).toMatchObject({ open: 800, reduced: 784 });
    pay(percent.id, 100);
    expect(toPay(percent.id)).toMatchObject({ open: 700, reduced: 684 });

    const fixed = issued(1000, { type: "amount", value: 20 });
    credit(fixed.id, 200);
    expect(toPay(fixed.id)).toMatchObject({ open: 800, reduced: 780 });
    credit(fixed.id, 790);
    expect(toPay(fixed.id)).toMatchObject({ open: 10, reduced: 0 });
    credit(fixed.id, 10);
    expect(toPay(fixed.id)).toEqual({ open: 0, reduced: null, until: null });
  });

  test("is all that is open after the last day", () => {
    const { id } = issued();
    const until = addDays(TODAY, 10);
    expect(toPay(id, until).reduced).toBe(980);
    expect(toPay(id, addDays(until, 1))).toEqual({ open: 1000, reduced: null, until: null });
    expect(pay(id, 980, addDays(until, 1), true)).toMatchObject({
      error: "Early-payment discount window has passed",
    });
    // Entered later, a payment that came in time still takes it.
    getDb().run("UPDATE invoices SET discount_offer_until = ? WHERE id = ?", [
      addDays(TODAY, -3),
      id,
    ]);
    expect(pay(id, 980, addDays(TODAY, -3), true).success).toBe(true);
  });
});

describe("a payment of the reduced amount", () => {
  test("settles the invoice in time, unless the discount is declined", () => {
    const paid = issued();
    expect(pay(paid.id, 980)).toMatchObject({ success: true, settled: true });
    expect(getInvoice(paid.id)).toMatchObject({ status: "paid", cash_discount_applied: 20 });

    const late = issued();
    pay(late.id, 980, addDays(TODAY, 11));
    expect(getInvoice(late.id)).toMatchObject({ open_amount: 20, cash_discount_applied: 0 });

    const declined = issued();
    pay(declined.id, 980, TODAY, false);
    expect(getInvoice(declined.id)).toMatchObject({ open_amount: 20, cash_discount_applied: 0 });

    const other = issued();
    pay(other.id, 979);
    expect(getInvoice(other.id)).toMatchObject({ open_amount: 21, cash_discount_applied: 0 });
  });

  test("gives the offer back when it is deleted", () => {
    const { id } = issued();
    const result = pay(id, 980);
    if (!result.success) throw new Error(result.error);
    deletePayment(id, result.data.id);
    expect(toPay(id)).toMatchObject({ open: 1000, reduced: 980 });
  });
});

describe("a payment a gateway confirmed", () => {
  const confirm = (id: string, amount: number, discount?: number, reference = `pi_${id}`) =>
    recordGatewayPayment(id, { amount, payment_date: TODAY, reference }, discount);

  test("takes the agreed discount, also after the last day", () => {
    const { id } = issued();
    getDb().run("UPDATE invoices SET discount_offer_until = '2026-01-10' WHERE id = ?", [id]);
    expect(confirm(id, 980, 20)).toMatchObject({ success: true, settled: true });
    expect(getInvoice(id)).toMatchObject({ status: "paid", cash_discount_applied: 20 });
  });

  test("takes none that was not agreed", () => {
    const { id } = issued();
    confirm(id, 980);
    expect(getInvoice(id)).toMatchObject({ open_amount: 20, cash_discount_applied: 0 });
  });

  test("never takes more than is open", () => {
    const partly = issued();
    pay(partly.id, 10);
    confirm(partly.id, 980, 20);
    expect(getInvoice(partly.id)).toMatchObject({ status: "paid", cash_discount_applied: 10 });

    const credited = issued();
    credit(credited.id, 200);
    confirm(credited.id, 980, 20);
    expect(getInvoice(credited.id)).toMatchObject({ amount_paid: 980, cash_discount_applied: 0 });
  });

  test("books a second confirmation of the same payment not at all", () => {
    const { id } = issued(1000, { type: "amount", value: 20 });
    getDb().run("UPDATE invoices SET total = 3000 WHERE id = ?", [id]);
    confirm(id, 980, 20, "pi_same");
    expect(() => confirm(id, 980, 20, "pi_same")).toThrow();
    expect(getInvoice(id)).toMatchObject({ amount_paid: 980, cash_discount_applied: 20 });
  });
});

describe("a schedule", () => {
  const schedule = (over: Record<string, unknown> = {}) =>
    createRecurring({
      customer_id: customerId,
      template_invoice_id: draft().id,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: TODAY,
      ...over,
    } as Parameters<typeof createRecurring>[0]);

  test("that sends its invoices offers the discount, one that charges them does not", async () => {
    const sent = (await generateInvoice(schedule({ auto_send: true }).id))!;
    expect(offerOf(sent)).toMatchObject({ reduced_amount: 980 });
    const charging = schedule();
    updateRecurring(charging.id, { auto_bill: true });
    const charged = (await generateInvoice(charging.id))!;
    expect(getInvoice(charged)).toMatchObject({ cash_discount_days: 0, discount_offer: null });
  });
});
