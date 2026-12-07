import Mustache from "mustache";
import { escapeHtml } from "../utils/html";
import { configuredPublicOrigin } from "../utils/public-origin";
import {
  amountPanel,
  businessHeader,
  button,
  emailDocument,
  emailMarkUrls,
  esc,
  eyebrow,
  facts,
  footerLine,
  heading,
  inkvoiceHeader,
  mono,
  note,
  paragraph,
  statementTable,
  strong,
} from "./email-layout";
import { getSetting } from "./settings.service";

// Every value below can come from a customer record, an invoice line, a staff
// member's message or a setting, so the HTML bodies escape each one (`esc`,
// `escLines` for text with line breaks) and the layout only links to http(s)
// URLs. The plain-text bodies are not HTML and stay as typed.
const escLines = (value: string | null | undefined) => esc(value).replace(/\r?\n/g, "<br>");

/** Text with blank lines between paragraphs, as layout paragraphs. */
function textParagraphs(text: string): string {
  return text
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .map((part) => paragraph(escLines(part.trim())))
    .join("");
}

/** The words of a text, on one line and cut short, for an inbox preview. */
function previewLine(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** The business footer under the card, when the business wrote one. */
function businessFooter(footer: string): string[] {
  return footer ? [footerLine(escLines(footer))] : [];
}

/** The Inkvoice mark, from this server's public address when one is set. */
function mark() {
  return emailMarkUrls(configuredPublicOrigin() || null);
}

const FALLBACK = "If the button doesn't work, copy this link into your browser:";

/**
 * HTML for an email written as plain text, such as a saved template or text
 * edited in the send dialog: escaped, line breaks kept, and web addresses
 * turned into links, in the business's frame.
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
  const fromName = getSetting("email_from_name") || getSetting("company_name") || "Inkvoice";
  const lang = (getSetting("locale") || "en").slice(0, 2).toLowerCase();
  return emailDocument({
    lang,
    title: fromName,
    preheader: previewLine(text),
    header: businessHeader(esc(fromName)),
    body: `<div style="margin:0 0 16px;font-size:15px;line-height:24px;white-space:pre-wrap;">${linked.replace(/\n/g, "<br>")}</div>`,
  });
}

interface DocumentEmail {
  /** "Invoice" or "Quote": the label above the headline. */
  kind: string;
  /** The heading, such as "Invoice INV-1". */
  title: string;
  customer_name: string;
  /** What the details belong to, as in "your invoice". */
  noun: string;
  total: string;
  currency: string;
  /** Rows under the total: the number, then the due or valid-until date. */
  rows: Array<{ label: string; value: string; mono?: boolean }>;
  public_url: string | null;
  /** The button text, such as "View invoice". */
  link_label: string;
  custom_message?: string;
  from_name: string;
  footer: string;
  /** The line inbox lists show after the subject. */
  preheader: string;
}

/** The bundled email for a document: greeting, the total with its details, and a link. */
function documentEmail(e: DocumentEmail): { html: string; text: string } {
  const body = [
    eyebrow(esc(e.kind)),
    heading(esc(e.title)),
    e.custom_message ? paragraph(escLines(e.custom_message)) : "",
    paragraph(`Dear ${esc(e.customer_name)},`),
    paragraph(`Please find the details of ${esc(e.noun)} below:`),
    amountPanel(
      "Total",
      esc(e.total),
      esc(e.currency),
      e.rows.map((r) => [esc(r.label), r.mono ? mono(esc(r.value)) : esc(r.value)]),
      e.public_url ? 24 : 8,
    ),
    button(esc(e.link_label), e.public_url, { top: 0, space: 8 }),
  ].join("");
  const html = emailDocument({
    title: e.title,
    preheader: e.preheader,
    header: businessHeader(esc(e.from_name)),
    body,
    footer: businessFooter(e.footer),
  });

  const text = [
    e.title,
    e.custom_message,
    `Dear ${e.customer_name},`,
    [
      `Please find the details of ${e.noun}:`,
      `- Total: ${e.total} ${e.currency}`,
      ...e.rows.map((r) => `- ${r.label}: ${r.value}`),
    ].join("\n"),
    e.public_url ? `${e.link_label}: ${e.public_url}` : "",
    e.footer ? `---\n${e.footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return { html, text };
}

/** "1,200.00 EUR, due 2026-12-21. View it online." */
function documentPreheader(
  total: string,
  currency: string,
  dateWords: string | null,
  link: boolean,
): string {
  return `${total} ${currency}${dateWords ? `, ${dateWords}` : ""}.${link ? " View it online." : ""}`;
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
  const rows = [{ label: "Invoice Number", value: ctx.invoice_number, mono: true }];
  if (ctx.due_date) rows.push({ label: "Due Date", value: ctx.due_date, mono: false });
  const bundled = {
    subject: `Invoice ${ctx.invoice_number} from ${fromName}`,
    ...documentEmail({
      kind: "Invoice",
      title: `Invoice ${ctx.invoice_number}`,
      customer_name: ctx.customer_name,
      noun: "your invoice",
      total: ctx.total,
      currency: ctx.currency,
      rows,
      public_url: ctx.public_url,
      link_label: "View invoice",
      custom_message: ctx.custom_message,
      from_name: fromName,
      footer,
      preheader: documentPreheader(
        ctx.total,
        ctx.currency,
        ctx.due_date ? `due ${ctx.due_date}` : null,
        Boolean(ctx.public_url),
      ),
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
  const rows = [{ label: "Quote Number", value: ctx.quote_number, mono: true }];
  if (ctx.valid_until) rows.push({ label: "Valid Until", value: ctx.valid_until, mono: false });
  const bundled = {
    subject: `Quote ${ctx.quote_number} from ${fromName}`,
    ...documentEmail({
      kind: "Quote",
      title: `Quote ${ctx.quote_number}`,
      customer_name: ctx.customer_name,
      noun: "your quote",
      total: ctx.total,
      currency: ctx.currency,
      rows,
      public_url: ctx.public_url,
      link_label: "View quote",
      custom_message: ctx.custom_message,
      from_name: fromName,
      footer,
      preheader: documentPreheader(
        ctx.total,
        ctx.currency,
        ctx.valid_until ? `valid until ${ctx.valid_until}` : null,
        Boolean(ctx.public_url),
      ),
    }),
  };
  return withSavedTemplate("quote", bundled, { ...ctx, from_name: fromName, footer });
}

/** Reminder labels in the invoice's language: the rule's own text has no card. */
const REMINDER_LABELS: Record<
  string,
  { amount_due: string; due_date: string; view_invoice: string }
> = {
  en: { amount_due: "Amount due", due_date: "Due date", view_invoice: "View invoice" },
  tr: {
    amount_due: "Ödenecek tutar",
    due_date: "Son ödeme tarihi",
    view_invoice: "Faturayı görüntüle",
  },
  de: { amount_due: "Offener Betrag", due_date: "Fällig am", view_invoice: "Rechnung ansehen" },
  es: {
    amount_due: "Importe pendiente",
    due_date: "Fecha de vencimiento",
    view_invoice: "Ver factura",
  },
  fr: { amount_due: "Montant dû", due_date: "Date d'échéance", view_invoice: "Voir la facture" },
};

/** The two-letter language of a locale such as "de-DE", when the emails speak it. */
function emailLanguage(locale: string | null | undefined): string {
  const lang = (locale || "en").slice(0, 2).toLowerCase();
  return lang in REMINDER_LABELS ? lang : "en";
}

interface ReminderEmailContext {
  company_name: string;
  invoice_number: string;
  /** The rule's subject and body with the invoice's values filled in. */
  subject: string;
  body: string;
  /** What is still open, formatted with its currency. */
  amount_due: string;
  due_date: string | null;
  public_url: string | null;
  /** The invoice's or the customer's language. */
  locale?: string | null;
}

/**
 * A payment reminder: the rule's own words, then the invoice's open amount,
 * its due date and a link to it, labelled in the invoice's language.
 */
export function reminderEmail(ctx: ReminderEmailContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const lang = emailLanguage(ctx.locale);
  const L = REMINDER_LABELS[lang];
  const rows: Array<[string, string]> = ctx.due_date ? [[esc(L.due_date), esc(ctx.due_date)]] : [];
  const body = [
    eyebrow(esc(ctx.invoice_number)),
    textParagraphs(ctx.body),
    `<div style="height:8px;line-height:8px;font-size:8px;">&nbsp;</div>`,
    amountPanel(esc(L.amount_due), esc(ctx.amount_due), "", rows, ctx.public_url ? 24 : 8),
    button(esc(L.view_invoice), ctx.public_url, { top: 0, space: 8 }),
  ].join("");
  const html = emailDocument({
    lang,
    title: ctx.subject,
    preheader: previewLine(ctx.body),
    header: businessHeader(esc(fromName)),
    body,
    footer: businessFooter(footer),
  });
  const text = [
    ctx.body.trim(),
    [`${L.amount_due}: ${ctx.amount_due}`, ctx.due_date ? `${L.due_date}: ${ctx.due_date}` : ""]
      .filter(Boolean)
      .join("\n"),
    ctx.public_url ? `${L.view_invoice}: ${ctx.public_url}` : "",
    footer ? `---\n${footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject: ctx.subject, html, text };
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
  /** The statement's language, such as "de". */
  lang?: string;
  custom_message?: string;
}

/** "{a} to {b}" with the values in place; the pattern comes from the statement's labels. */
function fill(pattern: string, values: Record<string, string>): string {
  return pattern.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
}

/** Render an account-statement delivery email with the statement table inline. */
export function statementDeliveryEmail(ctx: StatementEmailContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const L = ctx.labels;
  const subjectPattern = L.email_subject || "{statement} from {company}, {from} to {to}";
  const rangePattern = L.period_range || "{from} to {to}";
  const subject = fill(subjectPattern, {
    statement: L.statement,
    company: fromName,
    from: ctx.period_from,
    to: ctx.period_to,
  });
  const rangeText = fill(rangePattern, { from: ctx.period_from, to: ctx.period_to });
  const rangeHtml = fill(esc(rangePattern), {
    from: mono(esc(ctx.period_from), 14),
    to: mono(esc(ctx.period_to), 14),
  });

  const body = [
    eyebrow(esc(L.statement)),
    heading(esc(ctx.customer_name)),
    ctx.custom_message ? paragraph(escLines(ctx.custom_message)) : "",
    paragraph(`${esc(L.period)}: ${rangeHtml}`),
    amountPanel(esc(L.balance_due), esc(ctx.closing_balance), "", []),
    statementTable(
      [L.date, L.reference, L.description, L.charges, L.payments_credits, L.balance].map(esc) as [
        string,
        string,
        string,
        string,
        string,
        string,
      ],
      [esc(L.opening_balance), esc(ctx.opening_balance)],
      ctx.lines.map((l) => ({
        date: esc(l.date),
        reference: esc(l.reference),
        description: esc(l.description),
        charge: esc(l.charge),
        credit: esc(l.credit),
        balance: esc(l.balance),
      })),
      [esc(L.closing_balance), esc(ctx.closing_balance)],
      8,
    ),
  ].join("");
  const html = emailDocument({
    lang: ctx.lang,
    title: subject,
    preheader: `${L.balance_due}: ${ctx.closing_balance}.`,
    header: businessHeader(esc(fromName)),
    body,
    footer: businessFooter(footer),
  });

  const text = [
    `${L.statement}: ${fromName}`,
    ctx.custom_message,
    `${L.bill_to}: ${ctx.customer_name}\n${L.period}: ${rangeText}\n${L.balance_due}: ${ctx.closing_balance}`,
    footer ? `---\n${footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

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
export function userInviteEmail(ctx: UserInviteEmailContext): RenderedEmail {
  const subject = `${ctx.inviter} invited you to ${ctx.company} on Inkvoice`;

  const body = [
    eyebrow("Invitation"),
    heading(`You're invited to ${esc(ctx.company)}`),
    paragraph(
      `${strong(esc(ctx.inviter))} added you to ${strong(esc(ctx.company))} on Inkvoice. Choose a password to sign in.`,
    ),
    facts([["Username", mono(esc(ctx.username), 14)]]),
    button("Choose a password", ctx.url, { top: 0, fallback: FALLBACK }),
    note(
      "This link works for 7 days. If you weren't expecting this invitation, you can ignore this email.",
      {
        space: 0,
      },
    ),
  ].join("");
  const html = emailDocument({
    title: subject,
    preheader: `Choose a password to sign in as ${ctx.username}.`,
    header: inkvoiceHeader({ context: esc(ctx.company), mark: mark() }),
    body,
  });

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
export function passwordResetEmail(ctx: PasswordResetEmailContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || "Inkvoice";
  const subject = `Reset your ${fromName} password`;

  const body = [
    eyebrow("Account"),
    heading("Password reset"),
    paragraph(`A password reset was requested for ${strong(esc(ctx.email))}.`),
    button("Reset password", ctx.reset_url, { fallback: FALLBACK }),
    note(
      "This link expires in 1 hour. If you didn't request a reset, you can safely ignore this email.",
      {
        space: 0,
      },
    ),
  ].join("");
  const html = emailDocument({
    title: subject,
    preheader: `Choose a new password for ${ctx.email}. The link works for 1 hour.`,
    header: inkvoiceHeader({ mark: mark() }),
    body,
  });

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
  /** The invoice in the app, when the server knows its public address. */
  invoice_url?: string | null;
}

/** Notify the business that a client opened an invoice's public link. */
export function invoiceViewedEmail(ctx: InvoiceViewedContext): RenderedEmail {
  const subject = `Invoice ${ctx.invoice_number} was viewed by ${ctx.customer_name}`;
  const reason = `You're receiving this because "notify on invoice view" is enabled in your settings.`;

  const body = [
    eyebrow("Read receipt"),
    heading("Invoice viewed"),
    paragraph(
      `${strong(esc(ctx.customer_name))} just opened invoice ${strong(esc(ctx.invoice_number))}.`,
    ),
    button("Open invoice", ctx.invoice_url),
    note(esc(reason), { space: 0 }),
  ].join("");
  const html = emailDocument({
    title: subject,
    preheader: `${ctx.customer_name} just opened invoice ${ctx.invoice_number}.`,
    header: inkvoiceHeader({ context: esc(ctx.company_name), mark: mark() }),
    body,
  });

  const text = [
    "Invoice viewed",
    `${ctx.customer_name} just opened invoice ${ctx.invoice_number}.`,
    ctx.invoice_url ? `Open invoice: ${ctx.invoice_url}` : "",
    reason,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject, html, text };
}

interface PortalWelcomeContext {
  company_name: string;
  customer_name: string;
  portal_url: string;
}

export function portalWelcomeEmail(ctx: PortalWelcomeContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const subject = `Your invoice portal at ${fromName}`;

  const body = [
    eyebrow("Customer portal"),
    heading(`Welcome, ${esc(ctx.customer_name)}`),
    paragraph(
      `${esc(fromName)} has enabled a private portal where you can view all your invoices in one place, download copies, and message us if anything looks off.`,
    ),
    button("Open my portal", ctx.portal_url),
    note(
      "Bookmark this link. It doesn't require a password and will remain valid as long as portal access is on.",
      { space: 0 },
    ),
  ].join("");
  const html = emailDocument({
    title: subject,
    preheader: `View all your invoices from ${fromName} in one place.`,
    header: businessHeader(esc(fromName)),
    body,
    footer: businessFooter(footer),
  });

  const text = `Welcome, ${ctx.customer_name}
${fromName} has enabled a private portal where you can view all your invoices, download copies, and message us.

Open your portal: ${ctx.portal_url}

This link doesn't require a password and remains valid as long as portal access is on.
${footer ? `\n---\n${footer}` : ""}`.trim();

  return { subject, html, text };
}
