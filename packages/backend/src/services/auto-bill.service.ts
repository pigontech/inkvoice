import crypto from "node:crypto";
import type Stripe from "stripe";
import { getDb } from "../database/connection";
import { round2 } from "../utils/currency";
import { todayIso } from "../utils/date";
import { logger } from "../utils/logger";
import { configuredPublicOrigin } from "../utils/public-origin";
import { logActivity } from "./activity.service";
import { forgetRevokedMethod, getDefaultMethod } from "./customer-payment-method.service";
import { toPay } from "./discount-offer";
import {
  type AutoBillProblem,
  autoBillFailedEmail,
  autoBillReason,
  mandateRevokedNote,
} from "./email-templates";
import { getInvoice } from "./invoice.service";
import { emailFormats, oneLine, sendInvoiceEmail } from "./invoice-send.service";
import { dispatchEvent } from "./outgoing-webhooks.service";
import { type RecordPaymentResult, recordGatewayPayment } from "./payment.service";
import { BY_SYSTEM, paymentMade } from "./payment-follow-up.service";
import { getAutoBillGateways, getGateway } from "./payment-gateways/registry";
import type { OffSessionResult } from "./payment-gateways/types";
import {
  clearPaymentProcessing,
  getProcessingByReference,
  getProcessingPayment,
  markPaymentProcessing,
} from "./payment-processing.service";
import { getAllSettings, getSetting } from "./settings.service";

/** Days after a soft decline to retry. Index is attemptNo - 1. */
export const RETRY_OFFSET_DAYS = [1, 3] as const;
/**
 * There are 3 attempts in total, so only 2 retry delays are needed. The
 * final attempt is always terminal, it never schedules another retry.
 */
export const MAX_ATTEMPTS = 3;

export type AutoBillOutcome = (OffSessionResult | { status: "skipped"; errorCode: string }) & {
  /**
   * True exactly when this call already emailed the customer a payment link.
   * That happens on the terminal-failure path, and on the three "could not
   * bill this" skips: no_saved_method, gateway_cannot_auto_bill, and
   * gateway_disabled. A caller that also sends its own invoice email on a
   * failed charge, such as generateInvoice's auto_send path, must skip that
   * email when this is true, so the customer is not emailed twice for the
   * same invoice.
   */
  emailedPaymentLink: boolean;
};

function isoDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

/** True only for a SQLite UNIQUE index violation, never a foreign key or NOT NULL failure. */
function isUniqueConstraintViolation(err: unknown): boolean {
  return (err as { code?: string } | null | undefined)?.code === "SQLITE_CONSTRAINT_UNIQUE";
}

/** Has this exact gateway reference already been recorded as a payment on this invoice. */
function paymentAlreadyRecorded(invoiceId: string, reference: string): boolean {
  const row = getDb()
    .query("SELECT 1 FROM payments WHERE invoice_id = ? AND reference = ? LIMIT 1")
    .get(invoiceId, reference);
  return row !== null;
}

function writeAttempt(row: {
  invoiceId: string;
  recurringId?: string;
  paymentMethodId?: string;
  attemptNo: number;
  status: string;
  reference?: string;
  errorCode?: string;
  errorMessage?: string;
  nextRetryAt: string | null;
}): void {
  try {
    getDb().run(
      `INSERT INTO auto_bill_attempts
         (id, invoice_id, recurring_id, payment_method_id, attempt_no,
          status, gateway_reference, error_code, error_message, next_retry_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomBytes(16).toString("hex"),
        row.invoiceId,
        row.recurringId ?? null,
        row.paymentMethodId ?? null,
        row.attemptNo,
        row.status,
        row.reference ?? null,
        row.errorCode ?? null,
        row.errorMessage ?? null,
        row.nextRetryAt,
      ],
    );
  } catch (err) {
    // ux_aba_invoice_attempt rejected a duplicate (invoice_id, attempt_no).
    // That means a concurrent tick already logged this attempt: a no-op.
    if (!isUniqueConstraintViolation(err)) throw err;
  }
}

/**
 * Best-effort admin notification. Mirrors notifyInvoiceViewed exactly, except
 * the email wording branches on `kind`: a plain decline never touched the
 * customer's card (a payment link went out instead, or at least was
 * attempted), while "capture_unrecorded" means the card WAS charged and
 * Inkvoice could not record it, which needs manual reconciliation, and
 * possibly a refund, not a payment link.
 *
 * `emailOutcome` is only meaningful for kind "declined": it says whether the
 * payment-link email actually went out, so this notification never claims a
 * delivery that did not happen.
 *
 * The activity log and the webhook always get the reason in English; the email
 * is in the workspace's language.
 */
async function notifyFailure(
  invoiceId: string,
  invoiceNumber: string,
  problem: AutoBillProblem,
  kind: "declined" | "capture_unrecorded" = "declined",
  emailOutcome: { emailed: boolean; error?: string } = { emailed: false },
): Promise<void> {
  try {
    const reason = autoBillReason(problem);
    logActivity({
      user_id: null,
      user_name: "System",
      action: "auto_bill_failed",
      resource_type: "invoice",
      resource_id: invoiceId,
      metadata: { invoice_number: invoiceNumber, reason, kind },
    });

    void dispatchEvent("invoice.auto_bill_failed", {
      invoice_id: invoiceId,
      invoice_number: invoiceNumber,
      reason,
      kind,
    });

    if (getSetting("notify_on_auto_bill_failure") !== "true") return;

    const { isEmailConfigured, sendEmail } = await import("./email.service");
    if (!(await isEmailConfigured())) return;
    const settings = getAllSettings();
    const to = settings.company_email;
    if (!to) return;

    // From the server's own address: a scheduled charge has no request.
    const origin = configuredPublicOrigin();
    const { subject, html, text } = autoBillFailedEmail({
      company_name: settings.company_name || "Inkvoice",
      invoice_number: invoiceNumber,
      problem,
      link: kind === "declined" ? emailOutcome : undefined,
      invoice_url: origin ? `${origin}/invoices/${invoiceId}` : null,
      locale: settings.locale,
    });
    await sendEmail({ to, subject: oneLine(subject), html, text });
  } catch (err) {
    logger.warn({ err, invoiceId }, "Auto-bill failure notification did not send");
  }
}

/**
 * Email the customer a payment link for an invoice auto-bill could not (or
 * did not) charge, then tell the merchant the truth about whether that email
 * actually went out. Shared by every "we could not bill this" skip reason
 * (no saved method, gateway cannot auto-bill, gateway disabled) and by the
 * terminal charge-failure path at the bottom of attemptAutoBill, so both
 * notify identically and neither can silently claim a delivery that failed.
 */
async function emailPaymentLinkAndNotify(
  invoiceId: string,
  invoiceNumber: string,
  problem: AutoBillProblem,
): Promise<boolean> {
  let emailed = false;
  let error: string | undefined;
  try {
    const sent = await sendInvoiceEmail(invoiceId, {
      attachEinvoice: true,
      skipInvalidEinvoice: true,
    });
    emailed = sent.success;
    if (!sent.success) error = sent.error;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    logger.warn({ err, invoiceId }, "Could not email the payment link after a failed charge");
  }
  await notifyFailure(invoiceId, invoiceNumber, problem, "declined", { emailed, error });
  return emailed;
}

/**
 * Attempt one off-session charge against the customer's default saved card.
 *
 * Every precondition failure is a clean "skipped" rather than an error, a
 * profile whose customer has no card is a normal state, not a fault. Terminal
 * failures leave the invoice `sent` with its payment link emailed, so the
 * customer can always pay by hand.
 */
export async function attemptAutoBill(
  invoiceId: string,
  opts: { recurringId?: string; attemptNo?: number } = {},
): Promise<AutoBillOutcome> {
  const attemptNo = opts.attemptNo ?? 1;

  const invoice = getInvoice(invoiceId);
  if (!invoice)
    return { status: "skipped", errorCode: "invoice_not_found", emailedPaymentLink: false };
  if (["draft", "voided", "paid", "written_off", "complete"].includes(invoice.status)) {
    return {
      status: "skipped",
      errorCode: `invoice_status_${invoice.status}`,
      emailedPaymentLink: false,
    };
  }

  // Not while the customer contests it, and no payment link by email either.
  if (invoice.disputed_at) {
    return { status: "skipped", errorCode: "invoice_disputed", emailedPaymentLink: false };
  }

  // Never charge a saved card for what a credit note already took off.
  // While its early-payment discount runs, the reduced amount settles it.
  const { open, reduced } = toPay(invoiceId);
  const balanceDue = reduced ?? open;
  const cashDiscount = round2(open - balanceDue);
  if (balanceDue <= 0) {
    return { status: "skipped", errorCode: "no_balance_due", emailedPaymentLink: false };
  }

  // A bank debit for it is still settling: charging again would collect twice.
  if (getProcessingPayment(invoiceId)) {
    return { status: "skipped", errorCode: "payment_processing", emailedPaymentLink: false };
  }

  // Every branch from here down means "we could not bill this", which is not
  // the same as "there is nothing to bill" (no_balance_due, invoice_status_*
  // above): the customer still owes the money, so each one must reach the
  // customer with a payment link and tell the merchant, exactly like a
  // declined charge would.
  const method = getDefaultMethod(invoice.customer_id);
  if (!method) {
    const emailedPaymentLink = await emailPaymentLinkAndNotify(invoiceId, invoice.invoice_number, {
      reason: "no_saved_method",
    });
    return { status: "skipped", errorCode: "no_saved_method", emailedPaymentLink };
  }

  const gateway = getGateway(method.gateway);
  if (!gateway?.supportsAutoBill || !gateway.chargeOffSession) {
    const emailedPaymentLink = await emailPaymentLinkAndNotify(invoiceId, invoice.invoice_number, {
      reason: "gateway_cannot_auto_bill",
    });
    return { status: "skipped", errorCode: "gateway_cannot_auto_bill", emailedPaymentLink };
  }

  // supportsAutoBill is necessary but not sufficient: the merchant may have
  // turned the gateway off in Settings (this workspace's kill switch for the
  // public Pay button), and that must stop off-session charging too, not just
  // voluntary payments. getAutoBillGateways() is the one place that already
  // encodes "configured AND enabled AND capable of auto-bill".
  if (!getAutoBillGateways().some((g) => g.id === gateway.id)) {
    const emailedPaymentLink = await emailPaymentLinkAndNotify(invoiceId, invoice.invoice_number, {
      reason: "gateway_disabled",
    });
    return { status: "skipped", errorCode: "gateway_disabled", emailedPaymentLink };
  }

  const result = await gateway.chargeOffSession({
    invoiceId,
    amount: balanceDue,
    cashDiscount,
    currency: invoice.currency,
    gatewayCustomerId: method.gateway_customer_id,
    gatewayMethodId: method.gateway_method_id,
    methodType: method.method_type,
    attemptNo,
  });

  // Only a soft failure with attempts left is non-terminal.
  const canRetry = result.status === "soft_failed" && attemptNo < MAX_ATTEMPTS;
  const nextRetryAt = canRetry ? isoDaysFromNow(RETRY_OFFSET_DAYS[attemptNo - 1]) : null;

  writeAttempt({
    invoiceId,
    recurringId: opts.recurringId,
    paymentMethodId: method.id,
    attemptNo,
    status: result.status,
    reference: result.reference,
    errorCode: result.errorCode,
    errorMessage: result.errorMessage,
    nextRetryAt,
  });

  if (result.status === "processing" && result.reference) {
    // A SEPA debit was accepted. The invoice shows it as processing and is
    // marked paid only when Stripe reports payment_intent.succeeded (see
    // settleAutoBillIntent); nobody is emailed now.
    markPaymentProcessing({
      reference: result.reference,
      invoice_id: invoiceId,
      gateway: gateway.id,
      method_type: method.method_type,
      amount: balanceDue,
      currency: invoice.currency,
      source: "auto_bill",
    });
    return { ...result, emailedPaymentLink: false };
  }

  if (result.status === "succeeded" && result.reference) {
    // This exact charge (same gateway reference) may already sit in the
    // payments table if a concurrent tick on the same attempt got here first,
    // that is a harmless re-observation of the one real charge, not a second
    // collection. Only check for a genuine double collection, the invoice
    // settled by a DIFFERENT reference while this charge was in flight, when
    // this reference is still new.
    const alreadyRecorded = paymentAlreadyRecorded(invoiceId, result.reference);

    if (!alreadyRecorded) {
      const fresh = getInvoice(invoiceId);
      const freshBalance = fresh ? fresh.open_amount : balanceDue;
      if (freshBalance <= 0) {
        // The invoice was paid through another channel (for example the
        // customer paying the public invoice page) during the round trip to
        // the gateway. The card has genuinely been charged a second time:
        // REFUND REQUIRED at the gateway. Do not record this as a payment,
        // that would only hide the duplicate collection.
        logger.error(
          { invoiceId, reference: result.reference },
          `REFUND REQUIRED: auto-bill charged ${result.reference} for invoice ${invoiceId}, but the invoice was already settled through another channel. Refund this reference at the gateway, do not record it as a payment.`,
        );
        await notifyFailure(
          invoiceId,
          invoice.invoice_number,
          { reason: "already_settled", reference: result.reference },
          "capture_unrecorded",
        );
        return { ...result, emailedPaymentLink: false };
      }
    }

    let recorded: RecordPaymentResult;
    try {
      recorded = recordGatewayPayment(
        invoiceId,
        {
          // Record what the card was charged, which can be a fraction below the
          // balance in a currency without decimals.
          amount: result.amountCharged ?? balanceDue,
          payment_date: todayIso(),
          method: method.method_type === "sepa_debit" ? "direct_debit" : "card",
          reference: result.reference,
          notes: "Auto-billed via Stripe",
        },
        cashDiscount,
      );
    } catch (err) {
      if (!isUniqueConstraintViolation(err)) throw err;
      // ux_payments_invoice_reference rejected a duplicate (invoice_id,
      // reference). A concurrent tick already recorded this exact charge:
      // a no-op, not a fault.
      return { ...result, emailedPaymentLink: false };
    }

    if (recorded.success) {
      paymentMade({ invoiceId, payment: recorded.data, settled: recorded.settled }, BY_SYSTEM);
    } else {
      // The card was charged but the invoice cannot take the payment. Give
      // this at least as much visibility as a decline: money actually left
      // the customer's card and needs reconciling, so notify the merchant
      // as well as logging it.
      logger.error(
        { invoiceId, reference: result.reference, error: recorded.error },
        "Auto-bill charge captured but not recorded",
      );
      await notifyFailure(
        invoiceId,
        invoice.invoice_number,
        {
          reason: "not_recorded",
          reference: result.reference,
          error: recorded.error ?? "unknown error",
        },
        "capture_unrecorded",
      );
    }
    return { ...result, emailedPaymentLink: false };
  }

  // Terminal failure: hand the customer a way to pay, and tell the merchant
  // the truth about whether that actually happened.
  let emailedPaymentLink = false;
  if (!canRetry) {
    emailedPaymentLink = await emailPaymentLinkAndNotify(invoiceId, invoice.invoice_number, {
      reason: result.errorCode ?? result.status,
    });
  }

  return { ...result, emailedPaymentLink };
}

/**
 * Re-run every attempt whose retry time has passed. The hourly scheduler means
 * a "+1 day" retry fires within an hour of its due time, which is ample for
 * dunning. Retrying the highest logged attempt number keeps the sequence and
 * the idempotency key monotonic.
 */
export async function processAutoBillRetries(): Promise<{
  retried: number;
  succeeded: number;
}> {
  const db = getDb();
  const now = new Date().toISOString();
  const due = db
    .query(
      `SELECT invoice_id, recurring_id, MAX(attempt_no) AS attempt_no
       FROM auto_bill_attempts
       WHERE next_retry_at IS NOT NULL AND next_retry_at <= ?
         -- A retry that comes due during a dispute waits for its end.
         AND invoice_id NOT IN (SELECT id FROM invoices WHERE disputed_at IS NOT NULL)
       GROUP BY invoice_id`,
    )
    .all(now) as { invoice_id: string; recurring_id: string | null; attempt_no: number }[];

  let retried = 0;
  let succeeded = 0;

  for (const row of due) {
    try {
      const result = await attemptAutoBill(row.invoice_id, {
        recurringId: row.recurring_id ?? undefined,
        attemptNo: row.attempt_no + 1,
      });
      retried++;
      if (result.status === "succeeded") succeeded++;

      // The old row is settled either way: its successor now owns the schedule.
      db.run(
        `UPDATE auto_bill_attempts SET next_retry_at = NULL
         WHERE invoice_id = ? AND attempt_no = ?`,
        [row.invoice_id, row.attempt_no],
      );
    } catch (err) {
      logger.error({ err, invoiceId: row.invoice_id }, "Auto-bill retry threw");
      db.run(
        `UPDATE auto_bill_attempts SET next_retry_at = NULL
         WHERE invoice_id = ? AND attempt_no = ?`,
        [row.invoice_id, row.attempt_no],
      );
    }
  }

  return { retried, succeeded };
}

/** The SEPA failure code for a mandate the customer revoked at their bank. */
export const MANDATE_REVOKED_CODES = new Set(["debit_not_authorized"]);

/**
 * Stripe repeats a message for three days, and the owner can send one again
 * weeks later. `failedAt` is when the debit failed, in seconds.
 */
const isOldFailure = (failedAt: number | undefined) =>
  failedAt !== undefined && failedAt < Date.now() / 1000 - 86400;

/**
 * A bank debit failed after it was accepted. A revoked mandate is forgotten
 * and the customer is asked to set up a new one (never retried); any other
 * failure leaves the invoice open for the customer and tells the merchant.
 * Of a failure from days ago only the merchant hears, and nobody does once
 * the invoice is settled in another way.
 */
export async function reportDebitFailure(
  invoiceId: string,
  intent: Stripe.PaymentIntent,
  code: string,
  failedAt?: number,
): Promise<{ emailed: boolean }> {
  const invoice = getInvoice(invoiceId);
  if (!invoice) return { emailed: false };
  const methodId =
    typeof intent.payment_method === "string" ? intent.payment_method : intent.payment_method?.id;
  const revoked = MANDATE_REVOKED_CODES.has(code);
  if (revoked && methodId) forgetRevokedMethod("stripe", methodId);
  if (!["sent", "partially_paid", "overdue"].includes(invoice.status)) return { emailed: false };

  let emailed = false;
  let error: string | undefined;
  if (!isOldFailure(failedAt)) {
    try {
      const sent = await sendInvoiceEmail(invoiceId, {
        attachEinvoice: true,
        skipInvalidEinvoice: true,
        ...(revoked
          ? { message: mandateRevokedNote(emailFormats(invoice, getAllSettings()).locale) }
          : {}),
      });
      emailed = sent.success;
      if (!sent.success) error = sent.error;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      logger.warn({ err, invoiceId }, "Could not email the customer after a failed debit");
    }
  }
  await notifyFailure(
    invoiceId,
    invoice.invoice_number,
    revoked ? { reason: "mandate_revoked" } : { reason: "debit_failed", error: code },
    "declined",
    { emailed, error },
  );
  return { emailed };
}

/**
 * Stripe reported how an auto-bill debit that was processing ended. Success
 * records the payment; a revoked mandate stops the dunning and asks the
 * customer for a new one; any other failure is retried on the usual schedule
 * while attempts remain, unless it is days old. Returns whether a payment was
 * recorded.
 */
export async function settleAutoBillIntent(
  type: "payment_intent.succeeded" | "payment_intent.payment_failed",
  intent: Stripe.PaymentIntent,
  happenedAt?: number,
): Promise<boolean> {
  const invoiceId = intent.metadata?.invoice_id;
  if (!invoiceId) return false;
  const db = getDb();
  const attempt = db
    .query(
      `SELECT attempt_no, recurring_id, payment_method_id, status FROM auto_bill_attempts
       WHERE invoice_id = ? AND gateway_reference = ? ORDER BY attempt_no DESC LIMIT 1`,
    )
    .get(invoiceId, intent.id) as {
    attempt_no: number;
    recurring_id: string | null;
    payment_method_id: string | null;
    status: string;
  } | null;
  const pending = getProcessingByReference(intent.id);
  // Only a charge that was left processing settles here. A card charge that
  // succeeded at once was already recorded by attemptAutoBill.
  if (!pending && attempt?.status !== "processing") return false;
  clearPaymentProcessing(intent.id);

  if (type === "payment_intent.succeeded") {
    if (attempt) {
      db.run(
        "UPDATE auto_bill_attempts SET status = 'succeeded', settled_at = datetime('now') WHERE invoice_id = ? AND attempt_no = ?",
        [invoiceId, attempt.attempt_no],
      );
    }
    if (paymentAlreadyRecorded(invoiceId, intent.id)) return false;
    const currency = intent.currency?.toUpperCase() || pending?.currency || "EUR";
    const { agreedDiscount, enteredFrom, fromStripeAmount, stripeDay } = await import(
      "./stripe.service"
    );
    const amount = fromStripeAmount(intent.amount_received || intent.amount, currency);
    let recorded: RecordPaymentResult;
    try {
      recorded = recordGatewayPayment(
        invoiceId,
        {
          amount,
          payment_date: stripeDay(happenedAt),
          method: pending?.method_type === "card" ? "card" : "direct_debit",
          reference: intent.id,
          notes: "Auto-billed via Stripe",
        },
        agreedDiscount(intent.metadata),
        enteredFrom(intent.created),
      );
    } catch (err) {
      if (!isUniqueConstraintViolation(err)) throw err;
      return false;
    }
    if (!recorded.success) {
      const invoice = getInvoice(invoiceId);
      await notifyFailure(
        invoiceId,
        invoice?.invoice_number ?? invoiceId,
        {
          reason: "debit_not_recorded",
          reference: intent.id,
          error: recorded.error ?? "unknown error",
        },
        "capture_unrecorded",
      );
      return false;
    }
    paymentMade({ invoiceId, payment: recorded.data, settled: recorded.settled }, BY_SYSTEM);
    return true;
  }

  const code =
    intent.last_payment_error?.code ?? intent.last_payment_error?.decline_code ?? "payment_failed";
  const revoked = MANDATE_REVOKED_CODES.has(code);
  const attemptNo = attempt?.attempt_no ?? 1;
  const canRetry = !revoked && attemptNo < MAX_ATTEMPTS && !isOldFailure(happenedAt);
  if (attempt) {
    db.run(
      `UPDATE auto_bill_attempts SET status = ?, error_code = ?, error_message = ?, next_retry_at = ?
       WHERE invoice_id = ? AND attempt_no = ?`,
      [
        revoked || !canRetry ? "hard_failed" : "soft_failed",
        code,
        intent.last_payment_error?.message?.slice(0, 500) ?? null,
        canRetry ? isoDaysFromNow(RETRY_OFFSET_DAYS[attemptNo - 1]) : null,
        invoiceId,
        attemptNo,
      ],
    );
  }
  if (canRetry) return false;
  await reportDebitFailure(invoiceId, intent, code, happenedAt);
  return false;
}
