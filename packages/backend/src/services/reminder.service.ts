import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { formatCurrency } from "../utils/currency";
import { formatDateStr, toIsoDate } from "../utils/date";
import { configuredPublicOrigin } from "../utils/public-origin";
import { isEmailConfigured, sendEmail } from "./email.service";
import { reminderEmail } from "./email-templates";
import { getAllSettings } from "./settings.service";

export interface ReminderRule {
  id: string;
  name: string;
  days_offset: number;
  type: string;
  view_condition: ReminderViewCondition;
  email_subject: string;
  email_body: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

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
  days_offset: number;
  type: string;
  view_condition?: ReminderViewCondition;
  email_subject: string;
  email_body: string;
  is_active?: boolean;
}

export function createRule(data: ReminderRuleInput): ReminderRule {
  const db = getDb();
  const id = crypto.randomBytes(16).toString("hex");
  db.run(
    "INSERT INTO reminder_rules (id, name, days_offset, type, view_condition, email_subject, email_body, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [
      id,
      data.name,
      data.days_offset,
      data.type,
      data.view_condition ?? "any",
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
  const db = getDb();
  db.run(
    `UPDATE reminder_rules SET name = ?, days_offset = ?, type = ?, view_condition = ?, email_subject = ?, email_body = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`,
    [
      data.name ?? existing.name,
      data.days_offset ?? existing.days_offset,
      data.type ?? existing.type,
      data.view_condition ?? existing.view_condition,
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

export async function processAllReminders(): Promise<{ sent: number; errors: number }> {
  if (!(await isEmailConfigured())) return { sent: 0, errors: 0 };

  const db = getDb();
  const rules = db
    .query("SELECT * FROM reminder_rules WHERE is_active = 1")
    .all() as ReminderRule[];
  if (rules.length === 0) return { sent: 0, errors: 0 };

  // Amounts and dates read as they do on the invoice PDF: the workspace
  // formats, in the invoice's or the customer's language when one is set.
  const settings = getAllSettings();
  const dateFormat = settings.date_format || undefined;
  const numberFormat = settings.number_format || undefined;

  let sent = 0;
  let errors = 0;

  for (const rule of rules) {
    // Resolve which due_date the rule targets:
    //   before_due: today + days_offset  (e.g. fire 7 days before a due date)
    //   on_due:     today
    //   after_due:  today - days_offset  (e.g. fire 7 days after a due date)
    const targetDate = new Date();
    if (rule.type === "before_due") {
      targetDate.setDate(targetDate.getDate() + rule.days_offset);
    } else if (rule.type === "after_due") {
      targetDate.setDate(targetDate.getDate() - rule.days_offset);
    }
    const targetDateStr = toIsoDate(targetDate);

    // Find invoices that match this rule and haven't been reminded yet
    interface ReminderInvoiceRow {
      id: string;
      invoice_number: string;
      total: number;
      amount_paid: number | null;
      due_date: string | null;
      first_viewed_at: string | null;
      share_token: string | null;
      currency: string;
      locale: string | null;
      customer_name: string | null;
      customer_email: string;
      customer_language: string | null;
    }
    const invoices = db
      .query(
        `SELECT i.id, i.invoice_number, i.total, i.amount_paid, i.due_date, i.first_viewed_at, i.share_token, i.currency,
                i.locale, c.name as customer_name, c.email as customer_email, c.language as customer_language
         FROM invoices i
         LEFT JOIN customers c ON i.customer_id = c.id
         WHERE i.status IN ('sent', 'partially_paid', 'overdue')
           AND i.deleted_at IS NULL
           AND i.due_date = ?
           AND c.email IS NOT NULL
           ${viewFilter(rule.view_condition)}
           AND i.id NOT IN (SELECT invoice_id FROM reminder_log WHERE rule_id = ?)`,
      )
      .all(targetDateStr, rule.id) as ReminderInvoiceRow[];

    for (const inv of invoices) {
      try {
        // Simple template variable replacement
        let subject = rule.email_subject;
        let body = rule.email_body;
        const locale = inv.locale || inv.customer_language || undefined;
        const currency = inv.currency || settings.currency || "USD";
        const money = (n: number) => formatCurrency(n, currency, numberFormat, locale);
        const date = (d: string) => formatDateStr(d, dateFormat, locale);
        const vars: Record<string, string> = {
          "{{customer_name}}": inv.customer_name || "",
          "{{invoice_number}}": inv.invoice_number,
          "{{amount_due}}": money(inv.total - (inv.amount_paid || 0)),
          "{{due_date}}": inv.due_date ? date(inv.due_date) : "",
          "{{total}}": money(inv.total),
          "{{viewed_date}}": inv.first_viewed_at ? date(inv.first_viewed_at.slice(0, 10)) : "",
        };
        for (const [key, val] of Object.entries(vars)) {
          subject = subject.replaceAll(key, val);
          body = body.replaceAll(key, val);
        }

        // The rule body is plain text, and the customer name inside it is
        // customer data: the email escapes it all and keeps the line breaks.
        const origin = configuredPublicOrigin();
        const email = reminderEmail({
          company_name: settings.company_name || "Inkvoice",
          invoice_number: inv.invoice_number,
          subject,
          body,
          amount_due: vars["{{amount_due}}"],
          due_date: vars["{{due_date}}"] || null,
          public_url:
            inv.share_token && origin ? `${origin}/public/invoice/${inv.share_token}` : null,
          locale,
        });
        const result = await sendEmail({
          to: inv.customer_email,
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
  }

  return { sent, errors };
}
