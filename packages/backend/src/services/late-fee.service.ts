import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { InvoiceItem } from "../types/invoice";
import { round2 } from "../utils/currency";
import { earliestTodayIn, toIsoDate } from "../utils/date";
import { logger } from "../utils/logger";
import { type InvoiceTotals, storedTotals } from "../utils/tax-calculator";
import type { DocumentLanguage } from "../utils/tax-name";
import { logActivity } from "./activity.service";
import { documentLanguage, type IssuedLanguage } from "./document-words";
import { withLineTaxes } from "./line-taxes";
import { CREDITED_AMOUNT, OPEN_AMOUNT } from "./open-amount";
import { getAllSettings } from "./settings.service";
import { printedLanguage } from "./template.service";

interface EligibleInvoice extends InvoiceTotals, IssuedLanguage {
  id: string;
  template_id: string | null;
  customer_id: string;
  /** What a percentage is taken from. */
  base: number;
  customer_language: string | null;
  discount_type: string | null;
  discount_value: number;
}

/** The fee's line on the invoice. */
const FEE_LINE: Record<DocumentLanguage, string> = {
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
 * The fee is added as a non-taxable line item, in the language the invoice went
 * out in, and what it changes is added to the invoice
 * totals, so the balance due always reflects it. "once" blocks further fees
 * (`late_fee_blocked`); "monthly" re-applies when `late_fee_next_date` is
 * reached while still overdue.
 *
 * The days are those of the business: the last one to pay on has to be over
 * there. While a bank debit settles there is no fee, the customer has paid.
 *
 * Idempotent: safe to call on every list/view. The scheduler passes
 * `byTheHour`, which leaves out the fees that were due before the update that
 * brought it. Nobody asked for those for however long, so they wait until
 * somebody opens the list, and no install adds a pile of them overnight.
 */
export function applyLateFees({ byTheHour = false } = {}): number {
  const db = getDb();
  const s = getAllSettings();
  if (s.late_fee_enabled !== "true") return 0;

  const type = s.late_fee_type === "fixed" ? "fixed" : "percentage";
  const value = parseFloat(s.late_fee_value || "0");
  if (!Number.isFinite(value) || value <= 0) return 0;

  const graceDays = parseInt(s.late_fee_grace_days || "0", 10) || 0;
  const frequency = s.late_fee_frequency === "monthly" ? "monthly" : "once";

  const today = earliestTodayIn(s.company_country);
  const wait = Math.max(1, graceDays);
  const after = byTheHour ? dayOfUpdate(s.company_country) : "";
  if (after === null) return 0;

  const eligible = db.query(
    `SELECT i.id, i.total - ${CREDITED_AMOUNT} AS base, i.subtotal, i.tax_total, i.discount_amount, i.total,
              i.discount_type, i.discount_value, i.template_id, i.customer_id,
              i.locale, i.issued_locale, i.issued_locale_is_region, c.language AS customer_language
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
       WHERE i.status = 'overdue'
         AND i.deleted_at IS NULL
         AND i.due_date IS NOT NULL
         AND i.due_date <= ?
         AND MAX(date(i.due_date, ?), COALESCE(i.late_fee_next_date, '')) > ?
         AND i.late_fee_blocked = 0
         AND i.disputed_at IS NULL
         AND (i.late_fee_next_date IS NULL OR i.late_fee_next_date <= ?)
         AND i.id NOT IN (SELECT invoice_id FROM processing_payments)
         AND ${OPEN_AMOUNT} > 0
         AND i.id = COALESCE(?, i.id)`,
  );
  const due = (id: string | null = null) =>
    eligible.all(addDaysIso(today, -wait), `+${wait} days`, after, today, id) as EligibleInvoice[];

  let applied = 0;
  for (const { id } of due()) {
    const addFee = db.transaction(() => {
      // Another process may have been here first.
      const inv = due(id)[0];
      const fee = type === "fixed" ? value : round2((inv?.base ?? 0) * (value / 100));
      if (!inv || fee <= 0) return;
      const { locale } = printedLanguage(inv, inv.customer_language, s);
      const description = FEE_LINE[documentLanguage(locale)];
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

      const items = withLineTaxes(
        "invoice",
        db
          .query("SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order, created_at")
          .all(inv.id) as InvoiceItem[],
      );
      // Only what the fee changes goes on top of the stored amounts. They can
      // differ by odd cents from what the lines add up to (storeAmounts), and
      // the tax that was already invoiced has to stay.
      const totalsOf = (lines: typeof items) =>
        storedTotals(lines, inv.discount_type, inv.discount_value);
      const before = totalsOf(items.filter((i) => i.id !== feeId));
      const after = totalsOf(items);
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
      applied++;
    });
    try {
      addFee.immediate();
    } catch (err) {
      // It is tried again with the next list or hour, and the others get theirs now.
      logger.error({ err, invoiceId: id }, "A late fee could not be added");
    }
  }

  return applied;
}

/** The migration that noted when the scheduler began to add late fees. */
const HOURLY_SINCE = 67;

/** The day it was for the business when that update came, or null when that isn't known. */
function dayOfUpdate(country: string | undefined): string | null {
  const row = getDb()
    .query("SELECT applied_at FROM schema_migrations WHERE version = ?")
    .get(HOURLY_SINCE) as { applied_at: string } | null;
  const at = new Date(`${row?.applied_at.replace(" ", "T")}Z`);
  return Number.isNaN(at.getTime()) ? null : earliestTodayIn(country, at);
}

/**
 * Starts the grace period of an invoice again, after a dispute kept fees off
 * it: the next one is a day away at least, or later when it already was.
 */
export function restartLateFeeGrace(invoiceId: string): void {
  const settings = getAllSettings();
  const graceDays = parseInt(settings.late_fee_grace_days || "0", 10) || 0;
  const today = earliestTodayIn(settings.company_country);
  getDb().run(
    "UPDATE invoices SET late_fee_next_date = MAX(COALESCE(late_fee_next_date, ''), ?) WHERE id = ?",
    [addDaysIso(today, Math.max(1, graceDays)), invoiceId],
  );
}

function addDaysIso(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toIsoDate(d);
}
