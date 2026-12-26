import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { todayIso } from "../utils/date";
import { invoiceRecipients } from "../utils/email-address";
import { HttpError } from "../utils/http-error";
import { configuredPublicOrigin } from "../utils/public-origin";
import { offerLine } from "./discount-offer";
import { isEmailConfigured, sendEmail } from "./email.service";
import { OFFER_PLACEHOLDER, reminderEmail, withOfferLine } from "./email-templates";
import { bccForSend, emailFormats } from "./invoice-send.service";
import { OPEN_AMOUNT } from "./open-amount";
import { advanceDate } from "./recurring.service";
import { getAllSettings, getSetting, updateSettings } from "./settings.service";

export interface ReminderRule {
  id: string;
  name: string;
  /** What the rule reminds about. It stays as created. */
  target: ReminderTarget;
  days_offset: number;
  type: string;
  view_condition: ReminderViewCondition;
  email_subject: string;
  email_body: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

/** When a rule sends, for each kind of document it can remind about. */
export const REMINDER_TYPES = {
  invoice: ["before_due", "on_due", "after_due"],
  quote: ["after_sent", "before_expiry"],
} as const;
export type ReminderTarget = keyof typeof REMINDER_TYPES;

/**
 * Which invoices a rule reminds about, by read receipt: every unpaid invoice,
 * only those the client has not opened yet, or only those they have opened.
 */
export const REMINDER_VIEW_CONDITIONS = ["any", "not_viewed", "viewed"] as const;
export type ReminderViewCondition = (typeof REMINDER_VIEW_CONDITIONS)[number];

const VIEW_FILTER: Record<ReminderViewCondition, string> = {
  any: "",
  not_viewed: "AND i.first_viewed_at IS NULL",
  viewed: "AND i.first_viewed_at IS NOT NULL",
};

function viewFilter(condition: string): string {
  return VIEW_FILTER[condition as ReminderViewCondition] ?? "";
}

export function listRules(): ReminderRule[] {
  const db = getDb();
  return db.query("SELECT * FROM reminder_rules ORDER BY days_offset ASC").all() as ReminderRule[];
}

export function getRule(id: string): ReminderRule | null {
  const db = getDb();
  return db.query("SELECT * FROM reminder_rules WHERE id = ?").get(id) as ReminderRule | null;
}

export interface ReminderRuleInput {
  name: string;
  /** Left out, the rule is for invoices. */
  target?: ReminderTarget;
  days_offset: number;
  type: string;
  view_condition?: ReminderViewCondition;
  email_subject: string;
  email_body: string;
  is_active?: boolean;
}

/** Refuses a rule whose timing or condition does not go with what it reminds about. */
function checkRule(
  rule: Pick<ReminderRule, "target" | "type" | "days_offset" | "view_condition">,
): void {
  const types: readonly string[] = REMINDER_TYPES[rule.target];
  if (!types.includes(rule.type)) {
    throw new HttpError(
      400,
      `The type of a rule for ${rule.target}s must be one of: ${types.join(", ")}`,
    );
  }
  if (rule.target !== "quote") return;
  if (rule.days_offset < 1) {
    throw new HttpError(400, "A rule for quotes needs days_offset to be 1 or more");
  }
  if (rule.view_condition !== "any") {
    throw new HttpError(400, "view_condition is only for rules about invoices");
  }
}

export function createRule(data: ReminderRuleInput): ReminderRule {
  const { target = "invoice", view_condition = "any" } = data;
  checkRule({ ...data, target, view_condition });
  const db = getDb();
  const id = crypto.randomBytes(16).toString("hex");
  db.run(
    "INSERT INTO reminder_rules (id, name, target, days_offset, type, view_condition, email_subject, email_body, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      id,
      data.name,
      target,
      data.days_offset,
      data.type,
      view_condition,
      data.email_subject,
      data.email_body,
      data.is_active ? 1 : 0,
    ],
  );
  const created = getRule(id);
  if (!created) throw new Error("Failed to create reminder rule");
  return created;
}

export function updateRule(id: string, data: Partial<ReminderRuleInput>): ReminderRule | null {
  const existing = getRule(id);
  if (!existing) return null;
  if (data.target && data.target !== existing.target) {
    throw new HttpError(400, "What a rule reminds about cannot be changed. Create a new rule.");
  }
  const type = data.type ?? existing.type;
  const days_offset = data.days_offset ?? existing.days_offset;
  const view_condition = data.view_condition ?? existing.view_condition;
  checkRule({ target: existing.target, type, days_offset, view_condition });
  const db = getDb();
  db.run(
    `UPDATE reminder_rules SET name = ?, days_offset = ?, type = ?, view_condition = ?, email_subject = ?, email_body = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`,
    [
      data.name ?? existing.name,
      days_offset,
      type,
      view_condition,
      data.email_subject ?? existing.email_subject,
      data.email_body ?? existing.email_body,
      data.is_active !== undefined ? (data.is_active ? 1 : 0) : existing.is_active,
      id,
    ],
  );
  return getRule(id);
}

export function deleteRule(id: string): boolean {
  const db = getDb();
  // reminder_log references the rule, so a rule that has sent reminders could
  // not be deleted (foreign key). Its log rows go with it.
  return db.transaction(() => {
    db.run("DELETE FROM reminder_log WHERE rule_id = ?", [id]);
    return db.run("DELETE FROM reminder_rules WHERE id = ?", [id]).changes > 0;
  })();
}

/**
 * The rule a new workspace starts with: one reminder a week after the due
 * date, late enough for a bank transfer made on the last day to have arrived.
 * The words match what the rule editor offers for an overdue rule, in the
 * languages the app speaks.
 */
const DEFAULT_RULE = { type: "after_due", days_offset: 7, view_condition: "any" } as const;

const DEFAULT_RULE_TEXT: Record<string, { name: string; subject: string; body: string }> = {
  en: {
    name: "Overdue reminder",
    subject: "Overdue: invoice {{invoice_number}}",
    body: "Hi {{customer_name}},\n\nInvoice {{invoice_number}} for {{amount_due}} was due on {{due_date}} and is still open. If you have already paid, please ignore this email.\n\nThanks!",
  },
  tr: {
    name: "Vadesi geçen fatura hatırlatması",
    subject: "Vadesi geçti: {{invoice_number}} numaralı fatura",
    body: "Merhaba {{customer_name}},\n\n{{amount_due}} tutarındaki {{invoice_number}} numaralı faturanın son ödeme tarihi {{due_date}} idi ve fatura hâlâ açık. Ödemeyi yaptıysanız bu e-postayı dikkate almayın.\n\nTeşekkürler!",
  },
  de: {
    name: "Zahlungserinnerung",
    subject: "Überfällig: Rechnung {{invoice_number}}",
    body: "Hallo {{customer_name}},\n\ndie Rechnung {{invoice_number}} über {{amount_due}} war am {{due_date}} fällig und ist noch offen. Falls Sie bereits bezahlt haben, betrachten Sie diese E-Mail bitte als gegenstandslos.\n\nVielen Dank!",
  },
  es: {
    name: "Recordatorio de factura vencida",
    subject: "Vencida: factura {{invoice_number}}",
    body: "Hola, {{customer_name}}:\n\nLa factura {{invoice_number}} por {{amount_due}} venció el {{due_date}} y sigue pendiente. Si ya la ha pagado, ignore este correo.\n\n¡Gracias!",
  },
  fr: {
    name: "Rappel de facture en retard",
    subject: "En retard : facture {{invoice_number}}",
    body: "Bonjour {{customer_name}},\n\nLa facture {{invoice_number}} d'un montant de {{amount_due}} était due le {{due_date}} et reste impayée. Si vous l'avez déjà réglée, vous pouvez ignorer cet e-mail.\n\nMerci !",
  },
};

/**
 * Gives a workspace its first reminder rule, worded in the language of
 * `locale` (such as "de-DE"; English for a language the app does not speak).
 * Does nothing once any rule exists, so it never adds to a schedule somebody
 * set up. Called when the first-run setup finishes, which is when the
 * language is known.
 */
export function createDefaultRule(locale?: string | null): ReminderRule | null {
  if (getDb().query("SELECT 1 FROM reminder_rules LIMIT 1").get()) return null;
  const lang = (locale || "en").slice(0, 2).toLowerCase();
  const text = DEFAULT_RULE_TEXT[lang] ?? DEFAULT_RULE_TEXT.en;
  return createRule({
    ...DEFAULT_RULE,
    name: text.name,
    email_subject: text.subject,
    email_body: text.body,
    is_active: true,
  });
}

/**
 * Removes the default rule while it is still as created and has sent
 * nothing. The sample data brings a fuller schedule, and the two together
 * would remind about the same invoice twice on one day.
 */
export function removeUntouchedDefaultRule(): void {
  const db = getDb();
  const texts = Object.values(DEFAULT_RULE_TEXT);
  for (const rule of listRules()) {
    const untouched =
      rule.type === DEFAULT_RULE.type &&
      rule.days_offset === DEFAULT_RULE.days_offset &&
      rule.view_condition === DEFAULT_RULE.view_condition &&
      texts.some(
        (t) =>
          t.name === rule.name && t.subject === rule.email_subject && t.body === rule.email_body,
      );
    if (!untouched) continue;
    if (db.query("SELECT 1 FROM reminder_log WHERE rule_id = ? LIMIT 1").get(rule.id)) continue;
    db.run("DELETE FROM reminder_rules WHERE id = ?", [rule.id]);
  }
}

export function getReminderLog(invoiceId: string) {
  const db = getDb();
  return db
    .query(
      `SELECT rl.*, rr.name as rule_name FROM reminder_log rl
       LEFT JOIN reminder_rules rr ON rl.rule_id = rr.id
       WHERE rl.invoice_id = ? ORDER BY rl.sent_at DESC`,
    )
    .all(invoiceId);
}

/**
 * A rule's text with its placeholders filled in, all at once, so a customer's
 * name that looks like one stays as it is. An unknown placeholder stays too.
 */
export function fillPlaceholders(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

/**
 * SQL for whether an import brought an invoice `i` within the last day. Only an
 * import blocks the late fees of an invoice from the start; one that got its
 * fee here has it among its lines. Automatic mail
 * passes over it, so that nobody hears of an old invoice before the people who
 * moved here have looked at what came across.
 */
export const JUST_IMPORTED = `(i.late_fee_blocked = 1 AND i.created_at > datetime('now', '-1 day')
  AND NOT EXISTS (SELECT 1 FROM invoice_items f WHERE f.invoice_id = i.id AND f.is_late_fee = 1))`;

/** The most days a run makes up for after the server was off. */
const MAX_CATCH_UP_DAYS = 3;

/**
 * Sends the reminders for invoices that are due today, and those of after-due
 * rules for days missed since the last run. The ones for quotes are in
 * quote-reminder.service.ts.
 */
export async function processAllReminders(): Promise<{ sent: number; errors: number }> {
  const today = todayIso();
  const lastRun = getSetting("reminder_last_run");
  let from = today;
  if (lastRun && lastRun < today) {
    const missed = advanceDate(lastRun, "daily", 1);
    const earliest = advanceDate(today, "daily", -MAX_CATCH_UP_DAYS);
    from = missed > earliest ? missed : earliest;
  }
  const result = await sendReminders(from, today);
  // Also without email or rules: a day the server ran is never made up for.
  // Written last, so a run cut short by a restart is caught up.
  updateSettings({ reminder_last_run: today });
  return result;
}

/** Sends for the days `from` to `today`. Only after-due rules look further back than today. */
async function sendReminders(from: string, today: string) {
  if (!(await isEmailConfigured())) return { sent: 0, errors: 0 };

  const db = getDb();
  const rules = db
    .query(
      "SELECT * FROM reminder_rules WHERE is_active = 1 AND target = 'invoice' ORDER BY days_offset, created_at",
    )
    .all() as ReminderRule[];
  if (rules.length === 0) return { sent: 0, errors: 0 };

  // Amounts and dates read as they do on the invoice PDF: in the invoice's or
  // the customer's language when one is set, else in the workspace's formats.
  const settings = getAllSettings();

  interface ReminderInvoiceRow {
    id: string;
    invoice_number: string;
    total: number;
    open_amount: number;
    due_date: string | null;
    first_viewed_at: string | null;
    share_token: string | null;
    currency: string;
    locale: string | null;
    customer_name: string | null;
    customer_email: string | null;
    customer_extra_emails: string | null;
    email_to: string | null;
    customer_language: string | null;
  }
  // One reminder for each invoice. Rules come by days_offset, so of several
  // that fit, the later one replaces the earlier.
  const due = new Map<string, { rule: ReminderRule; inv: ReminderInvoiceRow }>();
  for (const rule of rules) {
    // Resolve which due dates the rule targets:
    //   before_due: today + days_offset  (e.g. fire 7 days before a due date)
    //   on_due:     today
    //   after_due:  from - days_offset to today - days_offset
    const offset =
      rule.type === "before_due"
        ? rule.days_offset
        : rule.type === "after_due"
          ? -rule.days_offset
          : 0;
    const dueFrom = advanceDate(rule.type === "after_due" ? from : today, "daily", offset);
    const dueTo = advanceDate(today, "daily", offset);

    const invoices = db
      .query(
        `SELECT i.id, i.invoice_number, i.total, ${OPEN_AMOUNT} AS open_amount, i.due_date, i.first_viewed_at, i.share_token, i.currency,
                i.locale, i.email_to, c.name as customer_name, c.email as customer_email,
                c.extra_emails as customer_extra_emails, c.language as customer_language
         FROM invoices i
         LEFT JOIN customers c ON i.customer_id = c.id
         WHERE i.status IN ('sent', 'partially_paid', 'overdue')
           AND i.deleted_at IS NULL
           AND i.disputed_at IS NULL
           AND i.due_date BETWEEN ? AND ?
           AND NOT ${JUST_IMPORTED}
           AND ${OPEN_AMOUNT} > 0
           AND (c.email IS NOT NULL OR i.email_to IS NOT NULL)
           ${viewFilter(rule.view_condition)}`,
      )
      .all(dueFrom, dueTo) as ReminderInvoiceRow[];
    for (const inv of invoices) due.set(inv.id, { rule, inv });
  }

  let sent = 0;
  let errors = 0;

  // Checked here and not in the query above: one that went out must still
  // count, or an earlier rule of the same day would send on the next run.
  const reminded = db.query("SELECT 1 FROM reminder_log WHERE invoice_id = ? AND rule_id = ?");
  for (const { rule, inv } of due.values()) {
    if (reminded.get(inv.id, rule.id)) continue;
    try {
      const [to, ...cc] = invoiceRecipients(
        { email: inv.customer_email, extra_emails: inv.customer_extra_emails },
        inv.email_to,
      );
      if (!to) continue;

      const formats = emailFormats(
        {
          currency: inv.currency || settings.currency || "USD",
          locale: inv.locale,
          customer: { language: inv.customer_language },
        },
        settings,
      );
      const { locale, money, date } = formats;
      const offer = offerLine(inv.id, locale, formats);
      const values: Record<string, string> = {
        customer_name: inv.customer_name || "",
        invoice_number: inv.invoice_number,
        amount_due: money(inv.open_amount),
        due_date: inv.due_date ? date(inv.due_date) : "",
        total: money(inv.total),
        viewed_date: inv.first_viewed_at ? date(inv.first_viewed_at.slice(0, 10)) : "",
        early_payment_offer: offer ?? "",
      };

      // The rule body is plain text, and the customer name inside it is
      // customer data: the email escapes it all and keeps the line breaks.
      const origin = configuredPublicOrigin();
      const email = reminderEmail({
        company_name: settings.company_name || "Inkvoice",
        invoice_number: inv.invoice_number,
        subject: fillPlaceholders(rule.email_subject, values),
        body: fillPlaceholders(withOfferLine(rule.email_body, offer), values),
        // Under the amount, unless the rule's own words have it.
        early_payment_offer: OFFER_PLACEHOLDER.test(rule.email_body) ? null : offer,
        amount_due: values.amount_due,
        due_date: values.due_date || null,
        public_url:
          inv.share_token && origin ? `${origin}/public/invoice/${inv.share_token}` : null,
        locale,
      });
      const result = await sendEmail({
        to,
        cc,
        bcc: bccForSend(),
        subject: email.subject,
        html: email.html,
        text: email.text,
      });

      const logId = crypto.randomBytes(16).toString("hex");
      db.run(
        "INSERT OR IGNORE INTO reminder_log (id, invoice_id, rule_id, status, error_message) VALUES (?, ?, ?, ?, ?)",
        [
          logId,
          inv.id,
          rule.id,
          result.success ? "sent" : "failed",
          result.success ? null : result.error,
        ],
      );

      if (result.success) sent++;
      else errors++;
    } catch {
      errors++;
    }
  }

  return { sent, errors };
}
