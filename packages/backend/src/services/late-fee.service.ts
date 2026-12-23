import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { round2 } from "../utils/currency";
import { todayIso, toIsoDate } from "../utils/date";
import {
  calculateInvoiceTotals,
  grossUnitPrice,
  type InvoiceTotals,
} from "../utils/tax-calculator";
import { logActivity } from "./activity.service";
import { lineTaxesOf } from "./line-taxes";
import { CREDITED_AMOUNT, OPEN_AMOUNT } from "./open-amount";
import { getAllSettings } from "./settings.service";

interface EligibleInvoice extends InvoiceTotals {
  id: string;
  /** What a percentage is taken from. */
  base: number;
  language: string | null;
  discount_type: string | null;
  discount_value: number;
  prices_include_tax: number;
}

/** The fee's line on the invoice. */
const FEE_LINE: Record<string, string> = {
  en: "Late payment fee",
  tr: "Gecikme ücreti",
  es: "Recargo por demora",
  de: "Verzugsgebühr",
  fr: "Pénalité de retard",
};

/**
 * Auto-apply late payment fees to overdue invoices past their grace period.
 *
 * Configured via settings:
 *   late_fee_enabled    "true" | "false"
 *   late_fee_type       "percentage" | "fixed"
 *   late_fee_value      number (percent [0-100] or flat amount)
 *   late_fee_grace_days number of days after due_date before a fee applies
 *   late_fee_frequency  "once" | "monthly"
 *
 * An invoice with nothing left open gets none, nor does a disputed one. A
 * percentage is taken from the total less issued credit notes; payments do not
 * lower it.
 *
 * The fee is added as a non-taxable line item, in the language of the invoice,
 * the customer or the workspace, and what it changes is added to the invoice
 * totals, so the balance due always reflects it. "once" blocks further fees
 * (`late_fee_blocked`); "monthly" re-applies when `late_fee_next_date` is
 * reached while still overdue.
 * Idempotent: safe to call on every list/view.
 */
export function applyLateFees(): number {
  const db = getDb();
  const s = getAllSettings();
  if (s.late_fee_enabled !== "true") return 0;

  const type = s.late_fee_type === "fixed" ? "fixed" : "percentage";
  const value = parseFloat(s.late_fee_value || "0");
  if (!Number.isFinite(value) || value <= 0) return 0;

  const graceDays = parseInt(s.late_fee_grace_days || "0", 10) || 0;
  const frequency = s.late_fee_frequency === "monthly" ? "monthly" : "once";

  const today = todayIso();
  const graceDate = new Date();
  graceDate.setDate(graceDate.getDate() - graceDays);
  const graceDateStr = toIsoDate(graceDate);

  const eligible = db
    .query(
      `SELECT i.id, i.total - ${CREDITED_AMOUNT} AS base, i.subtotal, i.tax_total, i.discount_amount, i.total,
              i.discount_type, i.discount_value, i.prices_include_tax, COALESCE(NULLIF(i.locale, ''), c.language) AS language
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
       WHERE i.status = 'overdue'
         AND i.deleted_at IS NULL
         AND i.due_date IS NOT NULL
         AND i.due_date <= ?
         AND i.late_fee_blocked = 0
         AND i.disputed_at IS NULL
         AND (i.late_fee_next_date IS NULL OR i.late_fee_next_date <= ?)
         AND ${OPEN_AMOUNT} > 0`,
    )
    .all(graceDateStr, today) as EligibleInvoice[];

  let applied = 0;
  for (const inv of eligible) {
    const fee = type === "fixed" ? value : round2(inv.base * (value / 100));
    if (fee <= 0) continue;
    const language = (inv.language || s.locale || "en").slice(0, 2).toLowerCase();
    const description = FEE_LINE[language] ?? FEE_LINE.en;

    db.transaction(() => {
      const feeId = crypto.randomBytes(16).toString("hex");
      const maxSort = (
        db
          .query(
            "SELECT COALESCE(MAX(sort_order), -1) as m FROM invoice_items WHERE invoice_id = ?",
          )
          .get(inv.id) as { m: number }
      ).m;

      db.run(
        `INSERT INTO invoice_items (id, invoice_id, product_id, description, quantity, unit_price,
         unit, tax_id, tax_rate, tax_amount, line_total, sort_order, is_late_fee)
         VALUES (?, ?, NULL, ?, 1, ?, 'piece', NULL, 0, 0, ?, ?, 1)`,
        [feeId, inv.id, description, fee, fee, maxSort + 1],
      );

      const items = db
        .query(
          "SELECT id, quantity, unit_price, tax_id, tax_rate, tax_amount FROM invoice_items WHERE invoice_id = ?",
        )
        .all(inv.id) as {
        id: string;
        quantity: number;
        unit_price: number;
        tax_id: string | null;
        tax_rate: number;
        tax_amount: number;
      }[];
      // A line with a combined tax is priced with each of its parts.
      const taxes = lineTaxesOf("invoice", items);
      // Lines are stored net; tax-inclusive ones are priced from their gross
      // price again, so their tax stays what it was.
      const inclusive = inv.prices_include_tax === 1;
      const priced = (lines: typeof items) =>
        calculateInvoiceTotals(
          lines.map((i) => ({
            quantity: i.quantity,
            unit_price: inclusive ? grossUnitPrice(i.unit_price, i.tax_rate) : i.unit_price,
            tax_rate: i.tax_rate,
            tax_rates: taxes.get(i.id)?.map((tax) => tax.tax_rate),
          })),
          inv.discount_type,
          inv.discount_value,
          { pricesIncludeTax: inclusive },
        );
      // Only what the fee changes goes on top of the stored amounts. They can
      // differ by odd cents from what the lines work out to (storeAmounts), and
      // the tax that was already invoiced has to stay.
      const before = priced(items.filter((i) => i.id !== feeId));
      const after = priced(items);
      const withFee = (field: keyof InvoiceTotals) =>
        round2(inv[field] + after[field] - before[field]);

      const nextDate = frequency === "monthly" ? addDaysIso(today, 30) : null;
      db.run(
        `UPDATE invoices
         SET subtotal = ?, tax_total = ?, discount_amount = ?, total = ?,
             late_fee_blocked = ?, late_fee_next_date = ?, updated_at = datetime('now')
         WHERE id = ?`,
        [
          withFee("subtotal"),
          withFee("tax_total"),
          withFee("discount_amount"),
          withFee("total"),
          frequency === "once" ? 1 : 0,
          nextDate,
          inv.id,
        ],
      );

      logActivity({
        user_id: null,
        user_name: "System",
        action: "late_fee",
        resource_type: "invoice",
        resource_id: inv.id,
        metadata: { fee, frequency },
      });
    })();
    applied++;
  }

  return applied;
}

/**
 * Starts the grace period of an invoice again, after a dispute kept fees off
 * it: the next one is a day away at least, or later when it already was.
 */
export function restartLateFeeGrace(invoiceId: string): void {
  const graceDays = parseInt(getAllSettings().late_fee_grace_days || "0", 10) || 0;
  getDb().run(
    "UPDATE invoices SET late_fee_next_date = MAX(COALESCE(late_fee_next_date, ''), ?) WHERE id = ?",
    [addDaysIso(todayIso(), Math.max(1, graceDays)), invoiceId],
  );
}

function addDaysIso(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toIsoDate(d);
}
