import { getDb } from "../database/connection";
import { round2 } from "../utils/currency";
import { allocateProportionally, type StoredLineTax } from "../utils/tax-calculator";
import { invoiceLines } from "./line-shares.service";
import { LIVE_CREDIT_NOTE } from "./open-amount";
import type { DateRangeParams } from "./report.service";

// The early-payment discounts that customers took, by tax, for the tax summary
// and the DATEV file. A discount is part of the gross amount, so the net amount
// and the tax both become less. That happens on the day of the payment that took
// it, not on the day of the invoice, so what was reported before stays.

/**
 * What a discount that was taken does to the tax a business owes: it lowers it,
 * it does so only once there is a credit note or another document about it, or
 * it never does.
 */
export type DiscountTaxEffect = "lower" | "after_document" | "none";

/**
 * Germany (§ 17 UStG), Austria and Switzerland want no document for it. Belgium
 * taxes the reduced price from the start, and Canada the amount on the invoice.
 * Elsewhere it takes a credit note or a sentence on the invoice, or nobody has
 * looked it up: then the summary never shows too little tax.
 */
export function discountTaxEffect(country: string | null): DiscountTaxEffect {
  const code = (country ?? "").trim().toUpperCase();
  if (["DE", "AT", "CH"].includes(code)) return "lower";
  return ["BE", "CA"].includes(code) ? "none" : "after_document";
}

/** The part of a discount at one tax rate, or at one set of rates that a line has together. */
export interface DiscountPart {
  /** The rate of the lines, all of their taxes together. */
  tax_rate: number;
  net: number;
  taxes: StoredLineTax[];
}

export interface DiscountTaken {
  invoice_number: string;
  customer_name: string | null;
  customer_country: string | null;
  exchange_rate: number;
  date: string;
  /** What the payment came to that took it; 0 for a credit note. */
  paid: number;
  /**
   * The discount in the invoice's currency, tax included. Below zero when a
   * credit note charges it again: credit notes count from the full total.
   */
  amount: number;
  /** They add up to `amount`, to the cent. */
  parts: DiscountPart[];
}

/** What a document comes to at each set of tax rates. */
interface Group {
  tax_rate: number;
  gross: number;
  taxes: StoredLineTax[];
}

function groupsOf(documentId: string): Map<string, Group> {
  const groups = new Map<string, Group>();
  for (const { lines } of invoiceLines("WHERE i.id = ?", [documentId])) {
    for (const { tax_rate, taxes, share } of lines) {
      const key = JSON.stringify(taxes.map((tax) => [tax.tax_rate, tax.tax_name]));
      const group = groups.get(key) ?? {
        tax_rate,
        gross: 0,
        taxes: taxes.map((tax) => ({ ...tax, tax_amount: 0 })),
      };
      group.gross += share.net + share.taxes.reduce((sum, tax) => sum + tax, 0);
      group.taxes.forEach((tax, i) => {
        tax.tax_amount += share.taxes[i];
      });
      groups.set(key, group);
    }
  }
  return groups;
}

/** The tax in `gross`, in the share that the lines of the group have it. */
function partOf({ tax_rate, gross: all, taxes }: Group, gross: number): DiscountPart {
  const own = taxes.map((tax) => ({
    ...tax,
    tax_amount: all ? round2((gross * tax.tax_amount) / all) : 0,
  }));
  const net = round2(gross - own.reduce((sum, tax) => sum + tax.tax_amount, 0));
  return { tax_rate, net, taxes: own };
}

interface EventRow {
  invoice_id: string;
  invoice_number: string;
  total: number;
  exchange_rate: number;
  customer_name: string | null;
  customer_country: string | null;
  /** The credit note; null for a payment. */
  credit_note_id: string | null;
  date: string;
  paid: number;
  discount: number;
  credited: number;
}

// What moved the discount of every invoice that has one: the payments that took
// it and the credit notes, of one day the credit notes first.
const EVENTS = `
  SELECT i.id AS invoice_id, i.invoice_number, i.total, COALESCE(i.exchange_rate, 1) AS exchange_rate,
         c.name AS customer_name, c.country AS customer_country, e.credit_note_id, e.date, e.paid,
         e.discount, e.credited
  FROM (
    SELECT p.invoice_id, NULL AS credit_note_id, p.payment_date AS date, p.amount AS paid,
           p.cash_discount AS discount, 0 AS credited, 1 AS step, p.rowid AS position
    FROM payments p WHERE p.cash_discount > 0
    UNION ALL
    SELECT i.id, cn.id, cn.issue_date, 0, 0, -cn.total, 0, cn.rowid
    FROM invoices i JOIN invoices cn ON ${LIVE_CREDIT_NOTE} AND cn.status != 'draft'
    WHERE i.cash_discount_applied > 0
  ) e
  JOIN invoices i ON i.id = e.invoice_id
  LEFT JOIN customers c ON c.id = i.customer_id
  WHERE i.cash_discount_applied > 0 AND i.type IS NOT 'credit_note' AND i.deleted_at IS NULL
    AND i.status NOT IN ('draft', 'voided')
  ORDER BY i.id, e.date, e.step, e.position`;

/** The discounts of one invoice, from its events in their order. */
function takenOn(events: EventRow[]): DiscountTaken[] {
  const { invoice_id, invoice_number, customer_name, customer_country } = events[0];
  const { total, exchange_rate } = events[0];
  const groups = groupsOf(invoice_id);
  /** What is left of the invoice at each set of rates, less its credit notes so far. */
  const left = new Map([...groups].map(([key, { gross }]) => [key, gross]));
  /** What of the discount stands so far, gross, at each set of rates. */
  let given = [...groups.keys()].map(() => 0);
  let taken = 0;
  let credited = 0;

  const found: DiscountTaken[] = [];
  for (const event of events) {
    if (event.credit_note_id) {
      for (const [key, { gross }] of groupsOf(event.credit_note_id)) {
        if (left.has(key)) left.set(key, left.get(key)! + gross);
      }
    }
    taken = round2(taken + event.discount);
    credited = round2(credited + event.credited);
    const before = round2(given.reduce((sum, part) => sum + part, 0));
    const amount = round2(Math.max(0, Math.min(taken, total - credited)) - before);
    if (amount === 0) continue;

    let bases = given;
    if (amount > 0) {
      bases = [...left.values()].map((gross) => Math.max(0, round2(gross)));
      if (!bases.some((base) => base > 0)) bases = [...groups.values()].map(({ gross }) => gross);
    }
    const shares = allocateProportionally(amount, bases);
    const now = given.map((part, i) => round2(part + shares[i]));
    // As the difference of two sums, so that a discount charged again in full leaves nothing.
    const parts = [...groups.values()].flatMap((group, i) => {
      if (shares[i] === 0) return [];
      const [to, from] = [partOf(group, now[i]), partOf(group, given[i])];
      return {
        tax_rate: group.tax_rate,
        net: round2(to.net - from.net),
        taxes: to.taxes.map((tax, n) => ({
          ...tax,
          tax_amount: round2(tax.tax_amount - from.taxes[n].tax_amount),
        })),
      };
    });
    given = now;
    const { date, paid } = event;
    found.push({
      invoice_number,
      customer_name,
      customer_country,
      exchange_rate,
      date,
      paid,
      amount,
      parts,
    });
  }
  return found;
}

/** The early-payment discounts taken in the range, by the day of the payment, oldest first. */
export function discountsTaken({ date_from, date_to }: DateRangeParams): DiscountTaken[] {
  const events = getDb().query(EVENTS).all() as EventRow[];
  return [...Map.groupBy(events, (event) => event.invoice_id).values()]
    .filter((own) =>
      own.some(({ date }) => (!date_from || date >= date_from) && (!date_to || date <= date_to)),
    )
    .flatMap(takenOn)
    .filter(({ date }) => (!date_from || date >= date_from) && (!date_to || date <= date_to))
    .sort((a, b) =>
      a.date === b.date
        ? a.invoice_number.localeCompare(b.invoice_number)
        : a.date.localeCompare(b.date),
    );
}
