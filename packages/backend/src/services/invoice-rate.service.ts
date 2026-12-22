import { getDb } from "../database/connection";
import type { InvoiceWithItems } from "../types/invoice";
import { HttpError } from "../utils/http-error";
import { logActivity } from "./activity.service";
import { getBaseCurrency } from "./exchange-rate.service";
import { getInvoice } from "./invoice.service";
import type { PaidBy } from "./invoice-paid";
import { type DateRangeParams, issuedInvoices, UNRATED } from "./report.service";

// The rate of an invoice to the reporting currency. It is on no document, so it
// can still change when the invoice is out: only reports and exports follow.

function assertForeign(currency: string): void {
  if (currency.toUpperCase() === getBaseCurrency().toUpperCase()) {
    throw new HttpError(400, "The rate of the reporting currency is always 1");
  }
}

/** Writes the rate on the invoices and on their credit notes. */
function writeRate(ids: string[], rate: number): void {
  const db = getDb();
  const update = db.prepare(
    `UPDATE invoices SET exchange_rate = ?1, updated_at = datetime('now')
     WHERE id = ?2 OR reference_invoice_id = ?2`,
  );
  db.transaction(() => {
    for (const id of ids) update.run(rate, id);
  })();
}

/** Changes the rate of an invoice in any status. */
export function setInvoiceRate(id: string, rate: number, by: PaidBy): InvoiceWithItems {
  const invoice = getInvoice(id);
  if (!invoice || invoice.deleted_at) throw new HttpError(404, "Invoice not found");
  assertForeign(invoice.currency);
  if (invoice.reference_invoice_id) {
    throw new HttpError(400, "A credit note has the rate of its invoice");
  }
  if (rate === invoice.exchange_rate) return invoice;
  writeRate([id], rate);
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action: "exchange_rate_changed",
    resource_type: "invoice",
    resource_id: id,
    metadata: {
      invoice_number: invoice.invoice_number,
      currency: invoice.currency,
      from: invoice.exchange_rate,
      to: rate,
    },
  });
  return getInvoice(id)!;
}

/**
 * Gives one rate to the invoices in `currency` that count 1:1 in Reports, By
 * currency, for the same period. Returns how many those were.
 */
export function setMissingRates(
  currency: string,
  rate: number,
  period: DateRangeParams,
  by: PaidBy,
): number {
  assertForeign(currency);
  const { where, params } = issuedInvoices(period);
  const ids = getDb()
    .query(`SELECT id FROM invoices ${where} AND currency = ? COLLATE NOCASE AND ${UNRATED}`)
    .values(...params, currency)
    .map(([id]) => id as string);
  if (ids.length === 0) return 0;
  writeRate(ids, rate);
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action: "exchange_rates_set",
    resource_type: "invoice",
    metadata: { currency: currency.toUpperCase(), to: rate, count: ids.length },
  });
  return ids.length;
}
