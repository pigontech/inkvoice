import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import {
  createCreditNote,
  createInvoice,
  deleteInvoice,
  getInvoice,
  markSent,
  restoreInvoice,
} from "../services/invoice.service";
import { buildInvoiceContext, renderInvoiceHtml } from "../services/pdf.service";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition, updateTaxDefinition } from "../services/tax.service";
import { resetEnvCache } from "../utils/env";

// A credit note made from an invoice reverses that invoice: same lines, same
// document discount, same exchange rate, so its totals mirror the invoice's.

const TEST_DB = "./data/test-credit-note-totals.db";
let customerId = "";

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  customerId = createCustomer({ name: "Credit Customer" }).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

function creditFor(data: Partial<Parameters<typeof createInvoice>[0]>) {
  const inv = createInvoice({
    customer_id: customerId,
    issue_date: "2026-11-01",
    items: [{ description: "Consulting", quantity: 10, unit_price: 100, tax_rate: 20 }],
    ...data,
  });
  markSent(inv.id);
  const credit = createCreditNote(inv.id);
  if (!credit.success) throw new Error(credit.error);
  return { inv, credit: credit.data };
}

describe("credit note totals", () => {
  test("a percentage discount on the invoice is reversed too", () => {
    const { inv, credit } = creditFor({ discount_type: "percentage", discount_value: 10 });
    expect(inv.total).toBe(1080);
    expect(credit.discount_type).toBe("percentage");
    expect(credit.discount_value).toBe(10);
    expect(credit.subtotal).toBe(-1000);
    expect(credit.discount_amount).toBe(-100);
    expect(credit.tax_total).toBe(-180);
    expect(credit.total).toBe(-1080);
  });

  test("a fixed discount on the invoice is reversed too", () => {
    const { inv, credit } = creditFor({ discount_type: "amount", discount_value: 150 });
    expect(inv.total).toBe(1020);
    expect(credit.discount_amount).toBe(-150);
    expect(credit.tax_total).toBe(-170);
    expect(credit.total).toBe(-1020);
  });

  test("a fixed discount above the subtotal is capped the same way", () => {
    const { inv, credit } = creditFor({ discount_type: "amount", discount_value: 5000 });
    expect(inv.total).toBe(0);
    expect(credit.discount_amount).toBe(-1000);
    expect(credit.total).toBe(0);
  });

  test("an invoice without a discount gives the plain reverse", () => {
    const { inv, credit } = creditFor({});
    expect(inv.total).toBe(1200);
    expect(credit.discount_amount).toBe(0);
    expect(credit.total).toBe(-1200);
  });

  test("the credit note keeps the invoice's exchange rate", () => {
    const { inv, credit } = creditFor({ currency: "EUR", exchange_rate: 1.08 });
    expect(inv.exchange_rate).toBe(1.08);
    expect(credit.currency).toBe("EUR");
    expect(credit.exchange_rate).toBe(1.08);
  });

  test("the credit note keeps the invoice's tax rate after the tax was changed", () => {
    const vat = createTaxDefinition({ name: "VAT", rate: 19 });
    const items = [{ description: "Work", quantity: 1, unit_price: 100, tax_id: vat.id }];
    const plain = createInvoice({ customer_id: customerId, issue_date: "2026-11-01", items });
    const inclusive = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      items,
      prices_include_tax: true,
    });
    updateTaxDefinition(vat.id, { name: "VAT", rate: 16 });
    for (const inv of [plain, inclusive]) {
      markSent(inv.id);
      const credit = createCreditNote(inv.id);
      if (!credit.success) throw new Error(credit.error);
      expect(credit.data.items[0].tax_rate).toBe(19);
      expect(credit.data.tax_total).toBe(-inv.tax_total);
      expect(credit.data.total).toBe(-inv.total);
      expect(getInvoice(inv.id)!.open_amount).toBe(inv.total);
      markSent(credit.data.id);
      expect(getInvoice(inv.id)!.open_amount).toBe(0);
    }
  });

  test("the print PDF shows a credit note's discount as a plus so the totals add up", () => {
    const { inv, credit } = creditFor({ discount_type: "percentage", discount_value: 10 });
    const invoiceCtx = buildInvoiceContext(inv.id)!;
    const creditCtx = buildInvoiceContext(credit.id)!;
    expect(invoiceCtx.has_discount).toBe(true);
    expect(invoiceCtx.has_credit_discount).toBe(false);
    expect(creditCtx.has_discount).toBe(false);
    expect(creditCtx.has_credit_discount).toBe(true);

    // Net after discount is the taxable base VAT is calculated on.
    expect(invoiceCtx.has_subtotal_after_discount).toBe(true);
    expect(invoiceCtx.formatted_subtotal_after_discount).toBeTruthy();
    expect(creditCtx.has_subtotal_after_discount).toBe(true);

    const html = renderInvoiceHtml(credit.id)!;
    expect(html).toContain(`+${creditCtx.formatted_discount}`);
    // Visible lines must add up: -1,000 + 100 - 180 = -1,080.
    expect(html).toContain(creditCtx.formatted_subtotal);
    expect(html).toContain(creditCtx.formatted_subtotal_after_discount);
    expect(html).toContain(creditCtx.formatted_total);
  });
});

describe("the reference to the invoice", () => {
  const note = (
    data: Partial<Parameters<typeof createInvoice>[0]> = {},
    language?: string,
  ): [string, string | null] => {
    const customer_id = createCustomer({ name: "Reference", language }).id;
    const { inv, credit } = creditFor({ customer_id, ...data });
    return [getInvoice(inv.id)!.invoice_number, credit.notes];
  };

  test("is written in the language of the invoice, the customer, then the workspace", () => {
    let [number, text] = note();
    expect(text).toBe(`Credit note for invoice ${number}`);
    [number, text] = note({}, "es-ES");
    expect(text).toBe(`Nota de crédito (factura rectificativa) de la factura ${number}`);
    [number, text] = note({ locale: "fr-FR" }, "es-ES");
    expect(text).toBe(`Avoir sur la facture ${number}`);

    updateSettings({ locale: "tr-TR" });
    try {
      [number, text] = note();
      expect(text).toBe(`${number} numaralı faturanın alacak dekontu`);
      [number, text] = note({}, "de-AT");
      expect(text).toBe(`Rechnungskorrektur zur Rechnung ${number}`);
      // A language without a text of its own gets the English one.
      [number, text] = note({}, "it-IT");
      expect(text).toBe(`Credit note for invoice ${number}`);
    } finally {
      updateSettings({ locale: "en-US" });
    }
  });

  test("comes with the number of that invoice, whatever the note says", () => {
    const { inv, credit } = creditFor({});
    getDb().run("UPDATE invoices SET notes = 'Goods returned' WHERE id = ?", [credit.id]);
    const number = getInvoice(inv.id)!.invoice_number;
    expect(getInvoice(credit.id)!.reference_invoice_number).toBe(number);
    expect(getInvoice(inv.id)!.reference_invoice_number).toBeNull();
  });
});

describe("partial credit notes", () => {
  function sentInvoice(data: Partial<Parameters<typeof createInvoice>[0]> = {}) {
    const inv = createInvoice({
      customer_id: customerId,
      issue_date: "2026-11-01",
      items: [
        { description: "Consulting", quantity: 10, unit_price: 100, tax_rate: 20 },
        { description: "Hosting", quantity: 2, unit_price: 50, tax_rate: 20 },
      ],
      ...data,
    });
    markSent(inv.id);
    return inv;
  }

  test("credits only the chosen lines and quantities", () => {
    const inv = sentInvoice();
    const consulting = inv.items.find((i) => i.description === "Consulting")!;
    const result = createCreditNote(inv.id, { items: [{ item_id: consulting.id, quantity: 3 }] });
    if (!result.success) throw new Error(result.error);
    expect(result.data.items).toHaveLength(1);
    expect(result.data.items[0].quantity).toBe(3);
    expect(result.data.items[0].unit_price).toBe(-100);
    expect(result.data.subtotal).toBe(-300);
    expect(result.data.total).toBe(-360);
  });

  test("a fixed discount shrinks with the credited share", () => {
    const inv = sentInvoice({ discount_type: "amount", discount_value: 110 });
    const hosting = inv.items.find((i) => i.description === "Hosting")!;
    // Hosting is 100 of the 1,100 net, so it carries 10 of the 110 discount.
    const result = createCreditNote(inv.id, { items: [{ item_id: hosting.id, quantity: 2 }] });
    if (!result.success) throw new Error(result.error);
    expect(result.data.discount_value).toBe(10);
    expect(result.data.discount_amount).toBe(-10);
    expect(result.data.total).toBe(-108);
  });

  test("the reason goes into the note under the reference", () => {
    const inv = sentInvoice();
    const result = createCreditNote(inv.id, { reason: "Returned goods" });
    if (!result.success) throw new Error(result.error);
    expect(result.data.notes).toMatch(/^Credit note for invoice INV-[\w-]+\.\nReturned goods$/);
    expect(result.data.items).toHaveLength(2);
  });

  test("refuses lines from another invoice and quantities above the invoiced ones", () => {
    const inv = sentInvoice();
    const other = sentInvoice();
    const consulting = inv.items.find((i) => i.description === "Consulting")!;
    const foreign = createCreditNote(inv.id, {
      items: [{ item_id: other.items[0].id, quantity: 1 }],
    });
    expect(foreign.success).toBe(false);
    const tooMany = createCreditNote(inv.id, { items: [{ item_id: consulting.id, quantity: 11 }] });
    expect(tooMany.success).toBe(false);
    const none = createCreditNote(inv.id, { items: [] });
    expect(none.success).toBe(false);
  });

  test("refuses an invoice in the trash until it is restored", () => {
    const inv = sentInvoice();
    deleteInvoice(inv.id);
    expect(createCreditNote(inv.id)).toEqual({ success: false, error: "Invoice not found" });
    restoreInvoice(inv.id);
    expect(createCreditNote(inv.id).success).toBe(true);
  });

  test("a line named more than once is credited up to its invoiced quantity", () => {
    const inv = sentInvoice();
    const hosting = inv.items.find((i) => i.description === "Hosting")!;
    const credit = (...quantities: number[]) =>
      createCreditNote(inv.id, {
        items: quantities.map((quantity) => ({ item_id: hosting.id, quantity })),
      });
    expect(credit(2, 2).success).toBe(false);
    expect(credit(2, 2, 2).success).toBe(false);
    expect(credit(1.5, 1).success).toBe(false);
    const whole = credit(1, 1);
    if (!whole.success) throw new Error(whole.error);
    expect(whole.data.total).toBe(-120);
  });

  test("0.1 and 0.2 of an invoiced 0.3 are credited", () => {
    const inv = sentInvoice({
      items: [{ description: "Consulting", quantity: 0.3, unit_price: 100, tax_rate: 0 }],
    });
    const result = createCreditNote(inv.id, {
      items: [0.1, 0.2].map((quantity) => ({ item_id: inv.items[0].id, quantity })),
    });
    if (!result.success) throw new Error(result.error);
    expect(result.data.total).toBe(-30);
  });
});
