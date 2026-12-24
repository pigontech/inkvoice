import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { Customer } from "../types/customer";
import { statementRecipients } from "../utils/email-address";
import { logger } from "../utils/logger";
import { logActivity } from "./activity.service";
import { isEmailConfigured, type OutgoingEmail, sendEmail } from "./email.service";
import { statementDeliveryEmail } from "./email-templates";
import { documentPdfFileName, htmlToPdf, isPdfRendererConfigured } from "./html-pdf.service";
import { bccForSend, oneLine } from "./invoice-send.service";
import { INTERRUPTED, MAX_ATTEMPTS, sendLogged } from "./send-log";
import { buildStatementData, renderStatementHtml } from "./statement.service";

export interface SendStatementOptions {
  /** The period, both days included (YYYY-MM-DD). */
  from: string;
  to: string;
  /** Left out, the email goes to the customer's addresses picked for statements: the first as To, the others as CC. */
  toEmail?: string;
  subject?: string;
  /** A note above the figures. */
  message?: string;
  /** "auto" is the schedule, which sends a customer each period once. */
  kind?: "manual" | "auto";
  /** Who pressed send, for the activity log. */
  user?: { id?: string | null; name?: string | null };
}

export type SendStatementResult =
  | { success: true }
  | { success: false; error: string; status: 400 | 404 | 409 | 502 };

/** One emailed statement, or one that was tried. */
export interface SentStatement {
  id: string;
  kind: "manual" | "auto";
  period_from: string;
  period_to: string;
  /** The To and CC addresses, separated by commas. */
  sent_to: string;
  status: "sending" | "sent" | "failed";
  attempts: number;
  /** What the mail server said, or `INTERRUPTED`. */
  error: string | null;
  created_at: string;
  sent_at: string | null;
}

/**
 * SQL for a `statement_log` row `l` the schedule may try again. Any other row
 * for the period means the customer has the statement, is getting it, or may
 * have it, so the schedule leaves them alone.
 */
export const MAY_RETRY = `(l.status = 'failed' AND l.error IS NOT '${INTERRUPTED}'
  AND (l.kind = 'manual' OR l.attempts < ${MAX_ATTEMPTS}))`;

/** The latest statements emailed to a customer, newest first. */
export function listSentStatements(customerId: string): SentStatement[] {
  return getDb()
    .query(
      `SELECT id, kind, period_from, period_to, sent_to, status, attempts, error, created_at, sent_at
       FROM statement_log WHERE customer_id = ?
       ORDER BY COALESCE(sent_at, created_at) DESC, rowid DESC LIMIT 20`,
    )
    .all(customerId) as SentStatement[];
}

/**
 * Writes the row for a send that is about to start and returns its id. For the
 * schedule this is the claim on the customer's period: null when another run
 * holds it, or when it must not be tried again.
 */
function openLogRow(
  customerId: string,
  kind: "manual" | "auto",
  from: string,
  to: string,
  sentTo: string,
): string | null {
  const row = getDb()
    .query(
      `INSERT INTO statement_log AS l (id, customer_id, kind, period_from, period_to, sent_to, status)
       VALUES (?, ?, ?, ?, ?, ?, 'sending')
       ON CONFLICT (customer_id, period_from, period_to) WHERE kind = 'auto'
       DO UPDATE SET status = 'sending', attempts = l.attempts + 1, error = NULL,
         sent_to = excluded.sent_to
       WHERE ${MAY_RETRY}
       RETURNING id`,
    )
    .get(crypto.randomBytes(16).toString("hex"), customerId, kind, from, to, sentTo) as {
    id: string;
  } | null;
  return row?.id ?? null;
}

/** The statement's email, with the PDF when a renderer is set up and works. */
async function statementEmail(
  customerId: string,
  opts: SendStatementOptions,
): Promise<Pick<OutgoingEmail, "subject" | "html" | "text" | "attachments">> {
  const { from, to } = opts;
  const data = buildStatementData(customerId, from, to);
  if (!data) throw new Error("Customer not found");
  const email = statementDeliveryEmail({
    company_name: data.company.name || "Inkvoice",
    customer_name: data.customer.name,
    period_from: data.period.from,
    period_to: data.period.to,
    closing_balance: data.closing_balance,
    opening_balance: data.opening_balance,
    currency: data.currency,
    lines: data.lines,
    converted_note: data.converted_note,
    labels: data.i18n,
    lang: data.lang,
    custom_message: opts.message,
  });

  const attachments: OutgoingEmail["attachments"] = [];
  if (isPdfRendererConfigured()) {
    try {
      const html = renderStatementHtml(customerId, from, to);
      if (!html) throw new Error("Customer not found");
      attachments.push({
        filename: documentPdfFileName(`${data.i18n.statement} ${from} ${to}`),
        content: await htmlToPdf(html),
        contentType: "application/pdf",
      });
    } catch (err) {
      // The email holds the same figures, so it goes out without the file.
      logger.warn({ err, customerId }, "The statement PDF could not be made");
    }
  }

  const subject = oneLine(opts.subject || "") || oneLine(email.subject);
  return { subject, html: email.html, text: email.text, attachments };
}

/** Emails a customer their account statement and keeps a record of it. */
export async function sendStatement(
  customerId: string,
  opts: SendStatementOptions,
): Promise<SendStatementResult> {
  const { from, to, kind = "manual" } = opts;
  const customer = getDb()
    .query("SELECT name, email, extra_emails, statement_to FROM customers WHERE id = ?")
    .get(customerId) as Pick<Customer, "name" | "email" | "extra_emails" | "statement_to"> | null;
  if (!customer) return { success: false, error: "Customer not found", status: 404 };

  const recipients = opts.toEmail ? [opts.toEmail] : statementRecipients(customer);
  const [first, ...cc] = recipients;
  if (!first) return { success: false, error: "No recipient email address", status: 400 };

  if (!(await isEmailConfigured())) {
    return { success: false, error: "Email is not configured", status: 400 };
  }

  const logId = openLogRow(customerId, kind, from, to, recipients.join(", "));
  if (!logId) {
    return { success: false, error: "This statement has already been sent", status: 409 };
  }
  const result = await sendLogged("statement_log", logId, async () => {
    const email = await statementEmail(customerId, opts);
    return sendEmail({ to: first, cc, bcc: bccForSend(), ...email });
  });
  if (!result.success) return result;

  logActivity({
    user_id: opts.user?.id,
    user_name: opts.user?.name ?? "System",
    action: "statement_sent",
    resource_type: "customer",
    resource_id: customerId,
    metadata: { customer_name: customer.name, period_from: from, period_to: to, kind },
  });
  return { success: true };
}
