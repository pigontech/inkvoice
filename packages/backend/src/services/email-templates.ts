import Mustache from "mustache";
import { escapeHtml, escapeMultiline } from "../utils/html";
import { getSetting } from "./settings.service";

// Every value below can come from a customer record, an invoice line, a staff
// member's message or a setting, so the HTML bodies escape each one (`h`,
// `hm` for text with line breaks) and only link to http(s) URLs (`href`).
// The plain-text bodies are not HTML and stay as typed.
const h = (value: string | null | undefined) => escapeHtml(String(value ?? ""));
const hm = (value: string | null | undefined) => escapeMultiline(String(value ?? ""));

/** An http(s) URL ready for an href attribute, or "" for anything else. */
function href(url: string | null | undefined): string {
  if (!url) return "";
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:" ? escapeHtml(url) : "";
  } catch {
    return "";
  }
}

/**
 * HTML for an email written as plain text, such as a saved template or text
 * edited in the send dialog: escaped, line breaks kept, and web addresses
 * turned into links.
 */
export function plainTextEmailHtml(text: string): string {
  const linked = escapeHtml(text).replace(
    /https?:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s<])+/g,
    (match) => {
      // Punctuation that ends a sentence stays out of the link.
      const url = match.replace(/[.,;:!?)\]]+$/, "");
      return `<a href="${url}">${url}</a>${match.slice(url.length)}`;
    },
  );
  return `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;white-space:pre-wrap;">${linked.replace(/\n/g, "<br>")}</div>`;
}

interface DocumentEmail {
  /** The heading, such as "Invoice INV-1". */
  title: string;
  customer_name: string;
  /** What the details belong to, as in "your invoice". */
  noun: string;
  rows: Array<{ label: string; value: string; strong?: boolean }>;
  public_url: string | null;
  /** The button text; the plain-text body writes it in sentence case. */
  link_label: string;
  custom_message?: string;
  footer: string;
}

/** The bundled email for a document: greeting, a details table and a link. */
function documentEmail(e: DocumentEmail): { html: string; text: string } {
  const link = href(e.public_url);
  const rowsHtml = e.rows
    .map(
      (r) =>
        `<tr><td style="padding:8px 0;color:#666;">${h(r.label)}</td><td style="padding:8px 0;${r.strong ? "font-weight:600;" : ""}">${h(r.value)}</td></tr>`,
    )
    .join("\n    ");
  const html = `
<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;">
  <h2>${h(e.title)}</h2>
  ${e.custom_message ? `<p>${hm(e.custom_message)}</p>` : ""}
  <p>Dear ${h(e.customer_name)},</p>
  <p>Please find the details of ${h(e.noun)} below:</p>
  <table style="width:100%;border-collapse:collapse;margin:20px 0;">
    ${rowsHtml}
  </table>
  ${link ? `<p><a href="${link}" style="display:inline-block;padding:10px 20px;background:#2571ec;color:#fff;text-decoration:none;border-radius:6px;">${h(e.link_label)}</a></p>` : ""}
  ${e.footer ? `<hr style="margin:20px 0;border:none;border-top:1px solid #eee;"><p style="color:#999;font-size:12px;">${hm(e.footer)}</p>` : ""}
</div>`.trim();

  const linkText = e.link_label.charAt(0) + e.link_label.slice(1).toLowerCase();
  const text = [
    e.title,
    e.custom_message,
    `Dear ${e.customer_name},`,
    [
      `Please find the details of ${e.noun}:`,
      ...e.rows.map((r) => `- ${r.label}: ${r.value}`),
    ].join("\n"),
    e.public_url ? `${linkText}: ${e.public_url}` : "",
    e.footer ? `---\n${e.footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return { html, text };
}

type EmailKind = "invoice" | "quote";
type RenderedEmail = { subject: string; html: string; text: string };

/** The settings that hold a saved email template for each kind of email. */
export const EMAIL_TEMPLATE_KEYS = [
  "invoice_email_subject",
  "invoice_email_body",
  "quote_email_subject",
  "quote_email_body",
] as const;

// Saved subjects and bodies are plain-text templates: no HTML escaper (which
// turns `/` into `&#x2F;` and would double-escape `&` in the HTML below).
const PLAIN = { escape: (v: unknown) => String(v ?? "") };

/**
 * The bundled email with a saved subject or body in its place. Each is
 * rendered through Mustache with the email's own values, and each left blank
 * keeps the bundled text.
 */
function withSavedTemplate(
  kind: EmailKind,
  bundled: RenderedEmail,
  view: Record<string, unknown>,
): RenderedEmail {
  const subject = (getSetting(`${kind}_email_subject`) || "").trim();
  const body = (getSetting(`${kind}_email_body`) || "").trim();
  const result = { ...bundled };
  if (subject) result.subject = Mustache.render(subject, view, undefined, PLAIN);
  if (body) {
    result.text = Mustache.render(body, view, undefined, PLAIN);
    result.html = plainTextEmailHtml(result.text);
  }
  return result;
}

interface InvoiceEmailContext {
  company_name: string;
  customer_name: string;
  invoice_number: string;
  total: string;
  currency: string;
  due_date: string | null;
  public_url: string | null;
  custom_message?: string;
}

/**
 * Render an invoice delivery email: the bundled one, or the subject and body
 * saved under Settings > Email (`invoice_email_subject`, `invoice_email_body`).
 */
export function invoiceDeliveryEmail(ctx: InvoiceEmailContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const rows = [
    { label: "Invoice Number", value: ctx.invoice_number, strong: true },
    { label: "Total", value: `${ctx.total} ${ctx.currency}`, strong: true },
  ];
  if (ctx.due_date) rows.push({ label: "Due Date", value: ctx.due_date, strong: false });
  const bundled = {
    subject: `Invoice ${ctx.invoice_number} from ${fromName}`,
    ...documentEmail({
      title: `Invoice ${ctx.invoice_number}`,
      customer_name: ctx.customer_name,
      noun: "your invoice",
      rows,
      public_url: ctx.public_url,
      link_label: "View Invoice",
      custom_message: ctx.custom_message,
      footer,
    }),
  };
  return withSavedTemplate("invoice", bundled, { ...ctx, from_name: fromName, footer });
}

interface QuoteEmailContext {
  company_name: string;
  customer_name: string;
  quote_number: string;
  total: string;
  currency: string;
  valid_until: string | null;
  public_url: string | null;
  custom_message?: string;
}

/**
 * Render a quote delivery email, laid out like the bundled invoice email, or
 * the subject and body saved as `quote_email_subject` and `quote_email_body`.
 */
export function quoteDeliveryEmail(ctx: QuoteEmailContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const rows = [
    { label: "Quote Number", value: ctx.quote_number, strong: true },
    { label: "Total", value: `${ctx.total} ${ctx.currency}`, strong: true },
  ];
  if (ctx.valid_until) rows.push({ label: "Valid Until", value: ctx.valid_until, strong: false });
  const bundled = {
    subject: `Quote ${ctx.quote_number} from ${fromName}`,
    ...documentEmail({
      title: `Quote ${ctx.quote_number}`,
      customer_name: ctx.customer_name,
      noun: "your quote",
      rows,
      public_url: ctx.public_url,
      link_label: "View Quote",
      custom_message: ctx.custom_message,
      footer,
    }),
  };
  return withSavedTemplate("quote", bundled, { ...ctx, from_name: fromName, footer });
}

interface StatementEmailContext {
  company_name: string;
  customer_name: string;
  period_from: string;
  period_to: string;
  closing_balance: string;
  opening_balance: string;
  currency: string;
  lines: Array<{
    date: string;
    reference: string;
    description: string;
    charge: string;
    credit: string;
    balance: string;
  }>;
  labels: Record<string, string>;
  custom_message?: string;
}

/** Render an account-statement delivery email with the statement table inline. */
export function statementDeliveryEmail(ctx: StatementEmailContext): {
  subject: string;
  html: string;
  text: string;
} {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const L = ctx.labels;
  const subject = `${L.statement} — ${fromName} (${ctx.period_from} – ${ctx.period_to})`;

  const messageHtml = ctx.custom_message ? `<p>${hm(ctx.custom_message)}</p>` : "";

  const rowsHtml = ctx.lines
    .map(
      (l) =>
        `<tr><td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;">${h(l.date)}</td><td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;">${h(l.reference)}</td><td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;">${h(l.description)}</td><td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;text-align:right;">${h(l.charge)}</td><td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;text-align:right;">${h(l.credit)}</td><td style="padding:6px 8px;border-bottom:1px solid #f0f0f0;text-align:right;">${h(l.balance)}</td></tr>`,
    )
    .join("");

  const html = `
<div style="font-family:sans-serif;max-width:680px;margin:0 auto;padding:20px;color:#1a1a1a;">
  <h2>${h(L.statement)}</h2>
  ${messageHtml}
  <p>${h(L.bill_to)}: <strong>${h(ctx.customer_name)}</strong><br>
  <span style="color:#666;">${h(L.period)}: ${h(ctx.period_from)} – ${h(ctx.period_to)}</span></p>
  <p style="font-size:16px;">${h(L.balance_due)}: <strong>${h(ctx.closing_balance)}</strong></p>
  <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px;">
    <thead>
      <tr style="color:#888;text-transform:uppercase;font-size:11px;">
        <th style="text-align:left;padding:6px 8px;border-bottom:2px solid #e5e5e5;">${h(L.date)}</th>
        <th style="text-align:left;padding:6px 8px;border-bottom:2px solid #e5e5e5;">${h(L.reference)}</th>
        <th style="text-align:left;padding:6px 8px;border-bottom:2px solid #e5e5e5;">${h(L.description)}</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #e5e5e5;">${h(L.charges)}</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #e5e5e5;">${h(L.payments_credits)}</th>
        <th style="text-align:right;padding:6px 8px;border-bottom:2px solid #e5e5e5;">${h(L.balance)}</th>
      </tr>
    </thead>
    <tbody>
      <tr><td colspan="5" style="padding:6px 8px;font-weight:600;background:#fafafa;">${h(L.opening_balance)}</td><td style="padding:6px 8px;text-align:right;font-weight:600;background:#fafafa;">${h(ctx.opening_balance)}</td></tr>
      ${rowsHtml}
      <tr><td colspan="5" style="padding:6px 8px;font-weight:700;border-top:2px solid #e5e5e5;">${h(L.closing_balance)}</td><td style="padding:6px 8px;text-align:right;font-weight:700;border-top:2px solid #e5e5e5;">${h(ctx.closing_balance)}</td></tr>
    </tbody>
  </table>
  ${footer ? `<hr style="margin:20px 0;border:none;border-top:1px solid #eee;"><p style="color:#999;font-size:12px;">${hm(footer)}</p>` : ""}
</div>`.trim();

  const text = `${L.statement} — ${fromName}
${L.bill_to}: ${ctx.customer_name}
${L.period}: ${ctx.period_from} – ${ctx.period_to}
${L.balance_due}: ${ctx.closing_balance}
${footer ? `\n---\n${footer}` : ""}`.trim();

  return { subject, html, text };
}

interface PasswordResetEmailContext {
  email: string;
  reset_url: string;
}

interface UserInviteEmailContext {
  /** Who sent the invitation. */
  inviter: string;
  /** The business the invitation is to. */
  company: string;
  /** The name to sign in with. */
  username: string;
  url: string;
}

/**
 * Built-in invitation for standalone installs: a link to choose a password,
 * good for a week. A hosting deployment's registered sender replaces it.
 */
export function userInviteEmail(ctx: UserInviteEmailContext): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `${ctx.inviter} invited you to ${ctx.company} on Inkvoice`;

  const html = `
<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#1a1a1a;">
  <h2>You're invited to ${h(ctx.company)}</h2>
  <p>${h(ctx.inviter)} added you to <strong>${h(ctx.company)}</strong> on Inkvoice. Choose a password to sign in.</p>
  <p><a href="${href(ctx.url)}" style="display:inline-block;padding:10px 20px;background:#2571ec;color:#fff;text-decoration:none;border-radius:6px;">Choose a password</a></p>
  <p>Your username is <strong>${h(ctx.username)}</strong>.</p>
  <p style="color:#666;">This link works for 7 days. If you weren't expecting this invitation, you can ignore this email.</p>
</div>`.trim();

  const text = `You're invited to ${ctx.company}

${ctx.inviter} added you to ${ctx.company} on Inkvoice. Choose a password to sign in:
${ctx.url}

Your username is ${ctx.username}.

This link works for 7 days. If you weren't expecting this invitation, you can ignore this email.`;

  return { subject, html, text };
}

/**
 * Built-in password-reset email for standalone installs, delivered through
 * the configured SMTP server. A hosting deployment typically bypasses this by
 * registering a branded sender via setSystemMailSender().
 */
export function passwordResetEmail(ctx: PasswordResetEmailContext): {
  subject: string;
  html: string;
  text: string;
} {
  const fromName = getSetting("email_from_name") || "Inkvoice";
  const subject = `Reset your ${fromName} password`;

  const html = `
<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#1a1a1a;">
  <h2>Password reset</h2>
  <p>A password reset was requested for <strong>${h(ctx.email)}</strong>.</p>
  <p><a href="${href(ctx.reset_url)}" style="display:inline-block;padding:10px 20px;background:#2571ec;color:#fff;text-decoration:none;border-radius:6px;">Reset password</a></p>
  <p style="color:#666;">This link expires in 1 hour. If you didn't request a reset, you can safely ignore this email.</p>
</div>`.trim();

  const text = `Password reset

A password reset was requested for ${ctx.email}.

Reset your password: ${ctx.reset_url}

This link expires in 1 hour. If you didn't request a reset, you can safely ignore this email.`;

  return { subject, html, text };
}

interface InvoiceViewedContext {
  company_name: string;
  invoice_number: string;
  customer_name: string;
}

/** Notify the business that a client opened an invoice's public link. */
export function invoiceViewedEmail(ctx: InvoiceViewedContext): {
  subject: string;
  html: string;
  text: string;
} {
  const footer = getSetting("email_footer_text") || "";
  const subject = `Invoice ${ctx.invoice_number} was viewed by ${ctx.customer_name}`;

  const html = `
<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;">
  <h2>Invoice viewed</h2>
  <p><strong>${h(ctx.customer_name)}</strong> just opened invoice <strong>${h(ctx.invoice_number)}</strong>.</p>
  <p style="color:#666;">You're receiving this because "notify on invoice view" is enabled in your settings.</p>
  ${footer ? `<hr style="margin:20px 0;border:none;border-top:1px solid #eee;"><p style="color:#999;font-size:12px;">${hm(footer)}</p>` : ""}
</div>`.trim();

  const text = `Invoice viewed
${ctx.customer_name} just opened invoice ${ctx.invoice_number}.

You're receiving this because "notify on invoice view" is enabled in your settings.
${footer ? `\n---\n${footer}` : ""}`.trim();

  return { subject, html, text };
}

interface PortalWelcomeContext {
  company_name: string;
  customer_name: string;
  portal_url: string;
}

export function portalWelcomeEmail(ctx: PortalWelcomeContext): {
  subject: string;
  html: string;
  text: string;
} {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const subject = `Your invoice portal at ${fromName}`;

  const html = `
<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:20px;">
  <h2>Welcome, ${h(ctx.customer_name)}</h2>
  <p>${h(fromName)} has enabled a private portal where you can view all your invoices in one place, download copies, and message us if anything looks off.</p>
  <p><a href="${href(ctx.portal_url)}" style="display:inline-block;padding:10px 20px;background:#2571ec;color:#fff;text-decoration:none;border-radius:6px;">Open my portal</a></p>
  <p style="color:#666;font-size:13px;">Bookmark this link — it doesn't require a password and will remain valid as long as portal access is on.</p>
  ${footer ? `<hr style="margin:20px 0;border:none;border-top:1px solid #eee;"><p style="color:#999;font-size:12px;">${hm(footer)}</p>` : ""}
</div>`.trim();

  const text = `Welcome, ${ctx.customer_name}
${fromName} has enabled a private portal where you can view all your invoices, download copies, and message us.

Open your portal: ${ctx.portal_url}

This link doesn't require a password and remains valid as long as portal access is on.
${footer ? `\n---\n${footer}` : ""}`.trim();

  return { subject, html, text };
}
