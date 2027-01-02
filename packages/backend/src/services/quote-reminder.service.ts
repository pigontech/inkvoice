import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { formatCurrency } from "../utils/currency";
import { earliestToday, formatDateStr, todayIso } from "../utils/date";
import { parseAddressList } from "../utils/email-address";
import { documentLanguage } from "./document-words";
import { isEmailConfigured, type OutgoingEmail, sendEmail } from "./email.service";
import { quoteReminderEmail } from "./email-templates";
import { bccForSend, oneLine } from "./invoice-send.service";
import { quotePublicUrl } from "./quote-send.service";
import { fillPlaceholders } from "./reminder.service";
import { closeInterruptedSends, INTERRUPTED, MAX_ATTEMPTS, sendLogged } from "./send-log";
import { getAllSettings } from "./settings.service";

// Reminders about quotes the customer has not answered yet, sent by the active
// rules whose target is "quote": some days after the quote went out, or some
// days before it expires.

/** The most emails one scheduler run sends. The rest go out on the next runs. */
const MAX_EMAILS_PER_RUN = 100;

/** After this many failures in a row the mail server is the likely cause, so the run stops. */
const MAX_FAILURES_IN_A_ROW = 3;

/** One reminder about a quote, or one that was tried. */
interface QuoteReminder {
  id: string;
  rule_id: string;
  rule_name: string;
  /** The day it was sent on, or the last valid day it was about. */
  for_date: string;
  /** The To and CC addresses, separated by commas. */
  sent_to: string;
  status: "sending" | "sent" | "failed";
  attempts: number;
  /** What the mail server said, or `INTERRUPTED`. */
  error: string | null;
  created_at: string;
  sent_at: string | null;
}

/** The reminders sent about a quote, newest first. */
export function listQuoteReminders(quoteId: string): QuoteReminder[] {
  return getDb()
    .query(
      `SELECT l.id, l.rule_id, r.name AS rule_name, l.for_date, l.sent_to, l.status, l.attempts,
              l.error, l.created_at, l.sent_at
       FROM quote_reminder_log l JOIN reminder_rules r ON r.id = l.rule_id
       WHERE l.quote_id = ?
       ORDER BY COALESCE(l.sent_at, l.created_at) DESC, l.rowid DESC`,
    )
    .all(quoteId) as QuoteReminder[];
}

interface DueReminder {
  quote_id: string;
  rule_id: string;
  for_date: string;
  email_subject: string;
  email_body: string;
  quote_number: string;
  total: number;
  currency: string;
  valid_until: string | null;
  share_token: string | null;
  locale: string | null;
  sent_to: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_language: string | null;
}

/** SQL for a `quote_reminder_log` row `l` that may be tried again. */
const MAY_RETRY = `(l.status = 'failed' AND l.error IS NOT '${INTERRUPTED}' AND l.attempts < ${MAX_ATTEMPTS})`;

/**
 * A rule sends once for each of these: the day itself for a rule that counts
 * from the sending, so it sends again after the quote was sent again, and the
 * last valid day for one that counts down to it.
 */
const FOR_DATE = "CASE r.type WHEN 'before_expiry' THEN q.valid_until ELSE $today END";

/**
 * The reminders that are due today and did not go out yet, or only this one if
 * it still is. Like an invoice rule, a rule sends on its exact day and does not
 * catch up. A pro forma invoice gets none: the rules speak of an offer. A quote that went out today gets none: its customer has just read
 * the same. Reminders not tried yet come first, so a wrong address holds nobody up.
 */
function dueReminders(only?: Pick<DueReminder, "quote_id" | "rule_id">): DueReminder[] {
  const params = { $today: todayIso(), $earliest: earliestToday() };
  return getDb()
    .query(
      `SELECT q.id AS quote_id, r.id AS rule_id, ${FOR_DATE} AS for_date,
              r.email_subject, r.email_body, q.quote_number, q.total, q.currency, q.valid_until,
              q.share_token, q.locale, q.sent_to, c.name AS customer_name,
              c.email AS customer_email, c.language AS customer_language
       FROM reminder_rules r
       JOIN quotes q ON CASE r.type
         WHEN 'after_sent' THEN date(q.sent_at) = date($today, '-' || r.days_offset || ' days')
         WHEN 'before_expiry' THEN q.valid_until = date($today, '+' || r.days_offset || ' days')
       END
       LEFT JOIN customers c ON c.id = q.customer_id
       LEFT JOIN quote_reminder_log l
         ON l.quote_id = q.id AND l.rule_id = r.id AND l.for_date = ${FOR_DATE}
       WHERE r.target = 'quote' AND r.is_active = 1 AND q.kind = 'quote'
         AND q.status = 'sent' AND q.is_published = 1 AND q.deleted_at IS NULL
         AND (q.valid_until IS NULL OR q.valid_until >= $earliest)
         AND (q.sent_at IS NULL OR date(q.sent_at) < $today)
         AND COALESCE(q.sent_to, NULLIF(c.email, '')) IS NOT NULL
         AND (l.id IS NULL OR ${MAY_RETRY})
         ${only ? "AND q.id = $quote AND r.id = $rule" : ""}
       ORDER BY l.id IS NOT NULL, r.days_offset, q.sent_at, q.id`,
    )
    .all(
      only ? { ...params, $quote: only.quote_id, $rule: only.rule_id } : params,
    ) as DueReminder[];
}

/** Writes the row for a reminder that is about to go out, or null when another run holds it. */
function openLogRow(reminder: DueReminder, sentTo: string): string | null {
  const row = getDb()
    .query(
      `INSERT INTO quote_reminder_log AS l (id, quote_id, rule_id, for_date, sent_to, status)
       VALUES (?, ?, ?, ?, ?, 'sending')
       ON CONFLICT (quote_id, rule_id, for_date)
       DO UPDATE SET status = 'sending', attempts = l.attempts + 1, error = NULL,
         sent_to = excluded.sent_to
       WHERE ${MAY_RETRY}
       RETURNING id`,
    )
    .get(
      crypto.randomBytes(16).toString("hex"),
      reminder.quote_id,
      reminder.rule_id,
      reminder.for_date,
      sentTo,
    ) as { id: string } | null;
  return row?.id ?? null;
}

/**
 * The reminder with the rule's words. The total and the date read as they do
 * on the quote: in its own or the customer's language when one is set, else in
 * the workspace's formats.
 */
function reminderFor(quote: DueReminder): Pick<OutgoingEmail, "subject" | "html" | "text"> {
  const settings = getAllSettings();
  const numberFormat = settings.number_format || undefined;
  const own = quote.locale || quote.customer_language || undefined;
  const locale = own || settings.locale || undefined;
  const values: Record<string, string> = {
    customer_name: quote.customer_name || "",
    quote_number: quote.quote_number,
    total: formatCurrency(
      quote.total,
      quote.currency || settings.currency || "USD",
      numberFormat,
      own || (numberFormat ? undefined : locale),
    ),
    valid_until: quote.valid_until
      ? formatDateStr(
          quote.valid_until,
          settings.date_format || undefined,
          locale,
          documentLanguage(locale),
        )
      : "",
  };

  return quoteReminderEmail({
    company_name: settings.company_name || "Inkvoice",
    quote_number: quote.quote_number,
    subject: oneLine(fillPlaceholders(quote.email_subject, values)),
    body: fillPlaceholders(quote.email_body, values),
    total: values.total,
    valid_until: values.valid_until || null,
    public_url: quotePublicUrl(quote.share_token),
    locale,
  });
}

/**
 * Sends the reminders for quotes that are due today. Called on every scheduler
 * run: what the limits above or `budgetMs` leave over goes out on the next one.
 */
export async function processQuoteReminders(
  budgetMs = Number.POSITIVE_INFINITY,
): Promise<{ sent: number; errors: number }> {
  const result = { sent: 0, errors: 0 };
  closeInterruptedSends("quote_reminder_log");

  const started = Date.now();
  let failuresInARow = 0;
  for (const due of dueReminders()) {
    if (
      result.sent + result.errors >= MAX_EMAILS_PER_RUN ||
      failuresInARow >= MAX_FAILURES_IN_A_ROW ||
      Date.now() - started >= budgetMs ||
      !(await isEmailConfigured())
    ) {
      break;
    }
    // Answered, changed or deleted since the list was made, or the rule was.
    const [reminder] = dueReminders(due);
    if (!reminder) continue;
    // The people the quote went to, or the customer when that is not known.
    const wentTo = parseAddressList(reminder.sent_to ?? "") ?? [];
    const recipients = wentTo.length
      ? wentTo
      : (parseAddressList(reminder.customer_email ?? "") ?? []);
    const [to, ...cc] = recipients;
    if (!to) continue;
    const logId = openLogRow(reminder, recipients.join(", "));
    if (!logId) continue;

    const sent = await sendLogged("quote_reminder_log", logId, () =>
      sendEmail({ to, cc, bcc: bccForSend(), ...reminderFor(reminder) }),
    );
    if (sent.success) {
      result.sent++;
      failuresInARow = 0;
    } else if (sent.status === 502) {
      result.errors++;
      failuresInARow++;
    }
  }
  return result;
}
