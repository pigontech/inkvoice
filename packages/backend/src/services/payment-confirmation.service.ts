import { getDb } from "../database/connection";
import type { InvoiceWithItems } from "../types/invoice";
import { inBackground } from "../utils/background";
import { round2 } from "../utils/currency";
import { logger } from "../utils/logger";
import { isEmailConfigured, sendEmail } from "./email.service";
import { paymentConfirmationEmail } from "./email-templates";
import { getInvoice } from "./invoice.service";
import {
  bccForSend,
  emailFormats,
  invoiceAttachments,
  oneLine,
  resolvePublicOrigin,
} from "./invoice-send.service";
import { creditedAmount } from "./open-amount";
import { PAYPAL_NOTE, type Payment } from "./payment.service";
import { getAllSettings, getSetting } from "./settings.service";

/** The email about a payment: whether it went out, to whom, or why not. */
export interface PaymentConfirmation {
  status: "sending" | "sent" | "failed";
  /** The To and CC addresses, separated by commas. */
  sent_to: string | null;
  /** What the mail server said, or "interrupted" when the server stopped while sending. */
  error: string | null;
  /** When it last went out, also when a later try failed. */
  sent_at: string | null;
}

export interface SendConfirmationOptions {
  /**
   * Somebody asked for this email. It may repeat an earlier one, and when it
   * can't go out that is kept with the payment. Otherwise a payment gets one
   * email at most, and none, without a trace, where email isn't set up.
   */
  asked?: boolean;
  /** Request origin when there is one, for the link. */
  origin?: string;
}

export type SendConfirmationResult =
  | { success: true }
  | { success: false; error: string; status: 400 | 404 | 409 | 502 };

/** How many emails in a row may fail before a bulk send stops, as when the mail server is down. */
const MAX_FAILURES_IN_A_ROW = 3;

/** How long recording a payment waits for the email it asked for. */
const WAIT_MS = 8000;

/** A send the server stopped in the middle of. The email may have gone out, so only a person sends it again. */
const INTERRUPTED = "(status = 'sending' AND created_at < datetime('now', '-10 minutes'))";

const COLUMNS = `payment_id, sent_to, sent_at,
  CASE WHEN ${INTERRUPTED} THEN 'failed' ELSE status END AS status,
  CASE WHEN ${INTERRUPTED} THEN 'interrupted' ELSE error END AS error`;

/** The confirmations of an invoice's payments, by payment. A payment without one is not in it. */
export function listConfirmations(invoiceId: string): Map<string, PaymentConfirmation> {
  const rows = getDb()
    .query(
      `SELECT ${COLUMNS} FROM payment_confirmations
       WHERE payment_id IN (SELECT id FROM payments WHERE invoice_id = ?)`,
    )
    .all(invoiceId) as Array<PaymentConfirmation & { payment_id: string }>;
  return new Map(rows.map(({ payment_id, ...row }) => [payment_id, row]));
}

/**
 * For a payment auto-bill took, what the customer has seen of the invoice.
 * With Auto-send on, the email waits for the first charge and goes out when
 * that doesn't succeed at once. Otherwise nobody emailed it.
 */
function autoBilled(payment: Payment): { autoSend: boolean; invoiceSent: boolean } | null {
  const attempt = getDb()
    .query(
      `SELECT a.attempt_no, a.settled_at, r.auto_send FROM auto_bill_attempts a
       LEFT JOIN recurring_invoices r ON r.id = a.recurring_id
       WHERE a.invoice_id = ? AND a.gateway_reference = ?`,
    )
    .get(payment.invoice_id, payment.reference) as {
    attempt_no: number;
    settled_at: string | null;
    auto_send: number | null;
  } | null;
  if (!attempt) return null;
  const autoSend = attempt.auto_send === 1;
  const atOnce = attempt.attempt_no === 1 && !attempt.settled_at;
  return { autoSend, invoiceSent: autoSend && !atOnce };
}

/**
 * Whether a payment gets its confirmation without anybody asking: the
 * workspace turned them on, and money came in, which customer credit used up
 * is not. With Auto-send on, an invoice that auto-bill charged at once has no
 * other email, so there the confirmation always goes out and brings it.
 */
export function confirmsByItself(payment: Payment): boolean {
  if (payment.method === "credit") return false;
  if (getSetting("payment_confirmation_enabled") === "true") return true;
  const billed = autoBilled(payment);
  return !!billed?.autoSend && !billed.invoiceSent;
}

/**
 * Writes the row for an email that is about to start; false when there is
 * nothing to start. One nobody asked for only goes out when the row is new, so
 * two webhooks at once, or a server that stopped halfway, never send two.
 */
function claim(paymentId: string, sentTo: string, asked: boolean): boolean {
  const row = getDb()
    .query(
      `INSERT INTO payment_confirmations (payment_id, status, sent_to) VALUES (?, 'sending', ?)
       ON CONFLICT (payment_id) DO ${
         asked
           ? `UPDATE SET status = 'sending', sent_to = excluded.sent_to, error = NULL,
                created_at = datetime('now')
              WHERE status != 'sending' OR ${INTERRUPTED}`
           : "NOTHING"
       }
       RETURNING payment_id`,
    )
    .get(paymentId, sentTo);
  return row !== null;
}

/** Emails the customer that a payment arrived and keeps a record of it. */
export async function sendPaymentConfirmation(
  paymentId: string,
  opts: SendConfirmationOptions = {},
): Promise<SendConfirmationResult> {
  const { asked = false } = opts;
  const canEmail = await isEmailConfigured();
  const db = getDb();
  const payment = db.query("SELECT * FROM payments WHERE id = ?").get(paymentId) as Payment | null;
  const invoice = payment && getInvoice(payment.invoice_id);
  if (!invoice) return { success: false, error: "Payment not found", status: 404 };
  if (invoice.type === "credit_note") {
    return { success: false, error: "A credit note has no payment confirmation", status: 400 };
  }

  const [to, ...cc] = invoice.recipients;
  if (!canEmail || !to) {
    const error = canEmail ? "No recipient email address" : "Email is not configured";
    if (asked) {
      db.run(
        "INSERT OR IGNORE INTO payment_confirmations (payment_id, status, error) VALUES (?, 'failed', ?)",
        [paymentId, error],
      );
    }
    return { success: false, error, status: 400 };
  }

  if (!claim(paymentId, invoice.recipients.join(", "), asked)) {
    const error = asked ? "This confirmation is being sent" : "This confirmation was already sent";
    return { success: false, error, status: 409 };
  }
  try {
    const billed = autoBilled(payment);
    const brought =
      billed && !billed.invoiceSent
        ? await invoiceAttachments(invoice.id, invoice.invoice_number, getAllSettings(), {
            skipInvalidEinvoice: true,
          })
        : null;
    const email = confirmationEmail(payment, invoice, !!brought?.withInvoice, opts.origin);
    const result = await sendEmail({
      to,
      cc,
      bcc: bccForSend(),
      ...email,
      attachments: brought?.attachments,
    });
    if (!result.success) throw new Error(result.error || "Email could not be delivered");
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (error === "SMTP is not configured" && !asked) {
      // No server took it, so there is nothing to keep a record of.
      db.run("DELETE FROM payment_confirmations WHERE payment_id = ?", [paymentId]);
      return { success: false, error, status: 400 };
    }
    db.run("UPDATE payment_confirmations SET status = 'failed', error = ? WHERE payment_id = ?", [
      error,
      paymentId,
    ]);
    logger.warn({ paymentId, invoiceId: invoice.id, error }, "A payment confirmation failed");
    return { success: false, error, status: 502 };
  }
  db.run(
    "UPDATE payment_confirmations SET status = 'sent', error = NULL, sent_at = datetime('now') WHERE payment_id = ?",
    [paymentId],
  );
  return { success: true };
}

/**
 * Sends the confirmations of several payments one after the other. After a few
 * failures in a row it stops: the rest have no row and can be sent by hand.
 */
export async function sendPaymentConfirmations(
  paymentIds: string[],
  opts: SendConfirmationOptions = {},
): Promise<void> {
  let failures = 0;
  for (const id of paymentIds) {
    const result = await sendPaymentConfirmation(id, opts);
    if (result.success) failures = 0;
    else if (result.status === 502 && ++failures === MAX_FAILURES_IN_A_ROW) return;
  }
}

/**
 * Sends the confirmation somebody asked for while recording a payment, and
 * says how it went. After `waitMs` it is still "sending", and goes on in the
 * background.
 */
export async function confirmPayment(
  payment: Payment,
  origin?: string,
  waitMs = WAIT_MS,
): Promise<PaymentConfirmation> {
  // The payment is recorded, so nothing about its email may fail the request.
  const sending = sendPaymentConfirmation(payment.id, { asked: true, origin }).catch(
    (err): SendConfirmationResult => {
      logger.error({ err, paymentId: payment.id }, "A payment confirmation could not be sent");
      return { success: false, error: "Email could not be delivered", status: 502 };
    },
  );
  inBackground(() => sending);
  const result = await Promise.race([sending, Bun.sleep(waitMs)]);
  return (
    listConfirmations(payment.invoice_id).get(payment.id) ?? {
      status: result ? "failed" : "sending",
      sent_to: null,
      error: result && !result.success ? result.error : null,
      sent_at: null,
    }
  );
}

/** What the email calls the way a payment came in; a PayPal payment is stored as a card one. */
function emailMethod(payment: Payment): string {
  return payment.method === "card" && payment.notes === PAYPAL_NOTE ? "paypal" : payment.method;
}

/** The email, in the language of the invoice, else the customer, else the workspace. */
function confirmationEmail(
  payment: Payment,
  invoice: InvoiceWithItems,
  attached: boolean,
  requestOrigin?: string,
) {
  const settings = getAllSettings();
  const { locale, money, date } = emailFormats(invoice, settings);
  const discount = invoice.cash_discount_applied || 0;
  const credited = creditedAmount(invoice.id);
  const received = invoice.amount_paid || 0;
  const takenOff = round2(credited + discount + received);
  // Shown where this payment alone doesn't explain what is open. A small
  // difference written off, or more paid than needed, would not add up.
  const addsUp = round2(invoice.total - takenOff) === invoice.open_amount;
  const origin = resolvePublicOrigin(requestOrigin);
  const fee = payment.surcharge_amount;
  const { subject, html, text } = paymentConfirmationEmail({
    company_name: settings.company_name || "Inkvoice",
    customer_name: invoice.customer?.name || null,
    invoice_number: invoice.invoice_number,
    amount_paid: money(payment.amount),
    card_fee: fee > 0 ? money(fee) : null,
    card_total: fee > 0 ? money(round2(payment.amount + fee)) : null,
    card_fee_cards: payment.surcharge_cards,
    payment_date: date(payment.payment_date),
    method: emailMethod(payment),
    total: money(invoice.total),
    credited: credited > 0 ? money(-credited) : null,
    discount: discount > 0 ? money(-discount) : null,
    received: addsUp && takenOff !== payment.amount ? money(-received) : null,
    amount_due: money(invoice.open_amount),
    settled: invoice.open_amount === 0,
    attached,
    currency: invoice.currency,
    public_url:
      invoice.is_published && invoice.share_token && origin
        ? `${origin}/public/invoice/${invoice.share_token}`
        : null,
    locale,
  });
  return { subject: oneLine(subject), html, text };
}
