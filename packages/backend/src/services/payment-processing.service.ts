import { getDb } from "../database/connection";

// Payments that started but have not settled: a SEPA Direct Debit takes about
// five business days. The invoice is marked paid only when the gateway reports
// success; until then it shows the payment as processing, and no second
// payment or charge is started for it.

export interface ProcessingPayment {
  reference: string;
  invoice_id: string;
  gateway: string;
  method_type: string;
  amount: number;
  currency: string;
  source: "checkout" | "auto_bill";
  created_at: string;
}

export function markPaymentProcessing(input: Omit<ProcessingPayment, "created_at">): void {
  getDb().run(
    `INSERT INTO processing_payments (reference, invoice_id, gateway, method_type, amount, currency, source)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(reference) DO NOTHING`,
    [
      input.reference,
      input.invoice_id,
      input.gateway,
      input.method_type,
      input.amount,
      input.currency,
      input.source,
    ],
  );
}

export function getProcessingByReference(reference: string): ProcessingPayment | null {
  return getDb()
    .query("SELECT * FROM processing_payments WHERE reference = ?")
    .get(reference) as ProcessingPayment | null;
}

export function clearPaymentProcessing(reference: string): void {
  getDb().run("DELETE FROM processing_payments WHERE reference = ?", [reference]);
}

/** What the invoice page shows while a payment settles, or null. */
export function getProcessingPayment(
  invoiceId: string,
): { amount: number; currency: string; method_type: string; since: string } | null {
  const row = getDb()
    .query(
      `SELECT amount, currency, method_type, created_at FROM processing_payments
       WHERE invoice_id = ? ORDER BY created_at DESC LIMIT 1`,
    )
    .get(invoiceId) as {
    amount: number;
    currency: string;
    method_type: string;
    created_at: string;
  } | null;
  return row
    ? {
        amount: row.amount,
        currency: row.currency,
        method_type: row.method_type,
        since: row.created_at,
      }
    : null;
}
