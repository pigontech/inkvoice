// A late fee is for paying one invoice late, so it stays on that invoice: the
// invoices a schedule makes from it, a duplicate, a quote and the forecast are
// without it.
import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  duplicateInvoice,
  getInvoice,
  listInvoices,
  markSent,
} from "../services/invoice.service";
import { applyLateFees } from "../services/late-fee.service";
import { createQuoteFromInvoice } from "../services/quote.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { getCashFlowForecast } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition, updateTaxDefinition } from "../services/tax.service";
import { resetEnvCache } from "../utils/env";

type InvoiceData = Parameters<typeof createInvoice>[0];

const TEST_DB = "./data/test-late-fee-copies.db";
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  updateSettings({
    late_fee_enabled: "true",
    late_fee_type: "fixed",
    late_fee_value: "25",
    late_fee_grace_days: "0",
    late_fee_frequency: "monthly",
  });
  customerId = createCustomer({ name: "Acme" }).id;
});

beforeEach(() => {
  getDb().run("DELETE FROM recurring_invoices");
});

afterAll(() => {
  setSystemTime();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

/** A retainer of 1,000 plus 20 % tax, due on 31 October, that got a fee of 25 on 2 November and on 5 December. */
function lateInvoice(extra: Partial<InvoiceData> = {}): string {
  setSystemTime(new Date("2026-10-01T12:00:00Z"));
  const { id } = createInvoice({
    customer_id: customerId,
    issue_date: "2026-10-01",
    due_date: "2026-10-31",
    items: [{ description: "Retainer", quantity: 1, unit_price: 1000, tax_rate: 20 }],
    ...extra,
  });
  markSent(id);
  getDb().run("UPDATE invoices SET status = 'overdue' WHERE id = ?", [id]);
  for (const day of ["2026-11-02", "2026-12-05"]) {
    setSystemTime(new Date(`${day}T12:00:00Z`));
    applyLateFees();
  }
  return id;
}

function schedule(templateId: string): string {
  return createRecurring({
    customer_id: customerId,
    template_invoice_id: templateId,
    frequency: "monthly",
    next_run_date: "2027-01-05",
  }).id;
}

const lines = (id: string) => getInvoice(id)!.items.map((i) => [i.description, i.line_total]);

const FEE = ["Late payment fee", 25];

describe("an invoice with two late fees", () => {
  test("keeps them, and a credit note takes them back", () => {
    const id = lateInvoice();
    expect(lines(id)).toEqual([["Retainer", 1000], FEE, FEE]);
    // 1,000 + 200 tax + 2 x 25
    expect(getInvoice(id)!.total).toBe(1250);

    const note = createCreditNote(id);
    expect(note.success && note.data.total).toBe(-1250);
  });

  test("a schedule bills the retainer without them, every time", async () => {
    const id = lateInvoice();
    const recurring = schedule(id);
    for (let run = 0; run < 2; run++) {
      const made = getInvoice((await generateInvoice(recurring))!)!;
      expect(lines(made.id)).toEqual([["Retainer", 1000]]);
      expect([made.subtotal, made.tax_total, made.total]).toEqual([1000, 200, 1200]);
    }
  });

  test("a duplicate is without them", () => {
    const copy = duplicateInvoice(lateInvoice())!;
    expect(lines(copy.id)).toEqual([["Retainer", 1000]]);
    expect(copy.total).toBe(1200);
  });

  test("a quote made from the invoice is without them", () => {
    const quote = createQuoteFromInvoice(lateInvoice());
    if (!quote.success) throw new Error(quote.error);
    expect(quote.data.items.map((i) => [i.description, i.line_total])).toEqual([
      ["Retainer", 1000],
    ]);
    expect(quote.data.total).toBe(1200);
  });

  test("the invoice list says what a copy comes to", () => {
    const late = lateInvoice();
    const { id } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [{ description: "Retainer", quantity: 1, unit_price: 10, tax_rate: 0 }],
    });
    const listed = new Map(listInvoices({ page: 1, limit: 100 }).items.map((i) => [i.id, i]));
    expect([listed.get(late)?.total, listed.get(late)?.copy_total]).toEqual([1250, 1200]);
    expect(listed.get(id)?.copy_total).toBeUndefined();
  });

  test("a fee someone entered as a line is copied like any other", () => {
    const id = lateInvoice({
      items: [
        { description: "Retainer", quantity: 1, unit_price: 1000, tax_rate: 20 },
        { description: "Late payment fee", quantity: 1, unit_price: 40, tax_rate: 0 },
      ],
    });
    expect(getInvoice(id)!.total).toBe(1290);
    expect(lines(duplicateInvoice(id)!.id)).toEqual([
      ["Retainer", 1000],
      ["Late payment fee", 40],
    ]);
  });
});

describe("the cash-flow forecast counts what the schedule will bill", () => {
  const cases: [string, Partial<InvoiceData>, number, number][] = [
    ["no discount", {}, 1250, 1200],
    // 10 % comes off the fees too: (1,050 - 105) + 180 tax. A copy is 900 + 180.
    ["10 % off", { discount_type: "percentage", discount_value: 10 }, 1125, 1080],
    // The fees take a share of the 100: 950 + 20 % of (1,000 - 95.24). A copy is 900 + 180.
    ["100 off", { discount_type: "amount", discount_value: 100 }, 1130.95, 1080],
    [
      "prices with tax",
      {
        prices_include_tax: true,
        items: [{ description: "Retainer", quantity: 1, unit_price: 1200, tax_rate: 20 }],
      },
      1250,
      1200,
    ],
    ["another currency", { currency: "EUR", exchange_rate: 1.5 }, 1250, 1800],
  ];

  test.each(cases)("%s", async (_name, extra, withFees, expected) => {
    const id = lateInvoice(extra);
    expect(getInvoice(id)!.total).toBeCloseTo(withFees, 2);
    const recurring = schedule(id);
    // Made on 5 January and due 30 days later.
    const february = getCashFlowForecast(3)[2];
    expect(february.month).toBe("2027-02");
    expect(february.expected_recurring).toBeCloseTo(expected, 2);

    const made = getInvoice((await generateInvoice(recurring))!)!;
    expect(made.total * (extra.exchange_rate ?? 1)).toBeCloseTo(expected, 2);
  });

  test("a template without a late fee counts with its own total", () => {
    setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const { id } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [{ description: "Retainer", quantity: 1, unit_price: 1000, tax_rate: 20 }],
    });
    schedule(id);
    expect(getCashFlowForecast(2)[1].expected_recurring).toBe(1200);
  });

  test("a template whose tax was rounded on every line counts as the next invoice", async () => {
    setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const items = Array.from({ length: 200 }, () => ({
      description: "Photo",
      quantity: 1,
      unit_price: 2.5,
      tax_rate: 19,
    }));
    const { id, total } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      tax_rounding: "line",
      items,
    });
    expect(total).toBe(596);
    const recurring = schedule(id);
    expect(getCashFlowForecast(2)[1].expected_recurring).toBe(595);
    expect(getInvoice((await generateInvoice(recurring))!)!.total).toBe(595);
  });

  test("a template from before a tax rate changed counts as the next invoice", async () => {
    setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const vat = createTaxDefinition({ name: "VAT", rate: 22 });
    const { id, total } = createInvoice({
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [{ description: "Retainer", quantity: 1, unit_price: 1000, tax_id: vat.id }],
    });
    expect(total).toBe(1220);
    updateTaxDefinition(vat.id, { name: "VAT", rate: 24 });
    const recurring = schedule(id);
    expect(getCashFlowForecast(2)[1].expected_recurring).toBe(1240);
    expect(getInvoice((await generateInvoice(recurring))!)!.total).toBe(1240);
  });
});
