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

type EmailKind = "invoice" | "quote" | "payment";
type RenderedEmail = { subject: string; html: string; text: string };

/** The settings that hold a saved email template for each kind of email. */
export const EMAIL_TEMPLATE_KEYS = [
  "invoice_email_subject",
  "invoice_email_body",
  "quote_email_subject",
  "quote_email_body",
  "payment_email_subject",
  "payment_email_body",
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

interface ReminderLabels {
  /** The label over the amount. */
  amount: string;
  /** The label of the day under it. */
  date: string;
  /** The button text. */
  view: string;
}

/** Reminder labels in the document's language: the rule's own text has no card. */
const REMINDER_LABELS: Record<string, { invoice: ReminderLabels; quote: ReminderLabels }> = {
  en: {
    invoice: { amount: "Amount due", date: "Due date", view: "View invoice" },
    quote: { amount: "Total", date: "Valid until", view: "View quote" },
  },
  tr: {
    invoice: { amount: "Ödenecek tutar", date: "Son ödeme tarihi", view: "Faturayı görüntüle" },
    quote: { amount: "Toplam", date: "Geçerlilik tarihi", view: "Teklifi görüntüle" },
  },
  de: {
    invoice: { amount: "Offener Betrag", date: "Fällig am", view: "Rechnung ansehen" },
    quote: { amount: "Gesamtbetrag", date: "Gültig bis", view: "Angebot ansehen" },
  },
  es: {
    invoice: { amount: "Importe pendiente", date: "Fecha de vencimiento", view: "Ver factura" },
    quote: { amount: "Total", date: "Válido hasta", view: "Ver presupuesto" },
  },
  fr: {
    invoice: { amount: "Montant dû", date: "Date d'échéance", view: "Voir la facture" },
    quote: { amount: "Total", date: "Valable jusqu'au", view: "Voir le devis" },
  },
};

/** The two-letter language of a locale such as "de-DE", when the emails speak it. */
function emailLanguage(locale: string | null | undefined): string {
  const lang = (locale || "en").slice(0, 2).toLowerCase();
  return lang in REMINDER_LABELS ? lang : "en";
}

interface DocumentReminder {
  company_name: string;
  number: string;
  /** The rule's subject and body with the document's values filled in. */
  subject: string;
  body: string;
  /** Formatted with its currency. */
  amount: string;
  date: string | null;
  public_url: string | null;
  /** The document's or the customer's language. */
  locale?: string | null;
}

/**
 * A reminder about a document: the rule's own words, then the amount, the day
 * it is due or valid until and a link to it, labelled in its language.
 */
function documentReminder(kind: "invoice" | "quote", ctx: DocumentReminder): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const lang = emailLanguage(ctx.locale);
  const L = REMINDER_LABELS[lang][kind];
  const rows: Array<[string, string]> = ctx.date ? [[esc(L.date), esc(ctx.date)]] : [];
  const body = [
    eyebrow(esc(ctx.number)),
    textParagraphs(ctx.body),
    `<div style="height:8px;line-height:8px;font-size:8px;">&nbsp;</div>`,
    amountPanel(esc(L.amount), esc(ctx.amount), "", rows, ctx.public_url ? 24 : 8),
    button(esc(L.view), ctx.public_url, { top: 0, space: 8 }),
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
    [`${L.amount}: ${ctx.amount}`, ctx.date ? `${L.date}: ${ctx.date}` : ""]
      .filter(Boolean)
      .join("\n"),
    ctx.public_url ? `${L.view}: ${ctx.public_url}` : "",
    footer ? `---\n${footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject: ctx.subject, html, text };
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

/** A payment reminder, with the invoice's open amount and its due date. */
export function reminderEmail(ctx: ReminderEmailContext): RenderedEmail {
  const { invoice_number: number, amount_due: amount, due_date: date } = ctx;
  return documentReminder("invoice", { ...ctx, number, amount, date });
}

interface QuoteReminderEmailContext {
  company_name: string;
  quote_number: string;
  /** The rule's subject and body with the quote's values filled in. */
  subject: string;
  body: string;
  /** Formatted with its currency. */
  total: string;
  valid_until: string | null;
  public_url: string | null;
  /** The quote's, the customer's or the workspace's language. */
  locale?: string | null;
}

/** A reminder about a quote nobody answered yet, with its total and last valid day. */
export function quoteReminderEmail(ctx: QuoteReminderEmailContext): RenderedEmail {
  const { quote_number: number, total: amount, valid_until: date } = ctx;
  return documentReminder("quote", { ...ctx, number, amount, date });
}

/** The email about an answered quote, with {customer}, {number} and {total} to fill in. */
const QUOTE_ANSWER_TEXTS: Record<
  string,
  Record<"accepted" | "rejected", { subject: string; heading: string; body: string }> & {
    quote: string;
    open: string;
    reason: string;
  }
> = {
  en: {
    accepted: {
      subject: "{customer} accepted quote {number}",
      heading: "Quote accepted",
      body: "{customer} accepted quote {number} for {total}.",
    },
    rejected: {
      subject: "{customer} rejected quote {number}",
      heading: "Quote rejected",
      body: "{customer} rejected quote {number} for {total}.",
    },
    quote: "Quote",
    open: "Open quote",
    reason: "You're receiving this because emails about answered quotes are on in your settings.",
  },
  tr: {
    accepted: {
      subject: "{customer}, {number} numaralı teklifi kabul etti",
      heading: "Teklif kabul edildi",
      body: "{customer}, {total} tutarındaki {number} numaralı teklifi kabul etti.",
    },
    rejected: {
      subject: "{customer}, {number} numaralı teklifi reddetti",
      heading: "Teklif reddedildi",
      body: "{customer}, {total} tutarındaki {number} numaralı teklifi reddetti.",
    },
    quote: "Teklif",
    open: "Teklifi aç",
    reason:
      "Bu e-postayı, ayarlarınızda yanıtlanan teklifler için e-posta bildirimi açık olduğu için alıyorsunuz.",
  },
  de: {
    accepted: {
      subject: "{customer} hat das Angebot {number} angenommen",
      heading: "Angebot angenommen",
      body: "{customer} hat das Angebot {number} über {total} angenommen.",
    },
    rejected: {
      subject: "{customer} hat das Angebot {number} abgelehnt",
      heading: "Angebot abgelehnt",
      body: "{customer} hat das Angebot {number} über {total} abgelehnt.",
    },
    quote: "Angebot",
    open: "Angebot öffnen",
    reason:
      "Sie erhalten diese E-Mail, weil E-Mails zu beantworteten Angeboten in Ihren Einstellungen eingeschaltet sind.",
  },
  es: {
    accepted: {
      subject: "{customer} ha aceptado el presupuesto {number}",
      heading: "Presupuesto aceptado",
      body: "{customer} ha aceptado el presupuesto {number} por {total}.",
    },
    rejected: {
      subject: "{customer} ha rechazado el presupuesto {number}",
      heading: "Presupuesto rechazado",
      body: "{customer} ha rechazado el presupuesto {number} por {total}.",
    },
    quote: "Presupuesto",
    open: "Abrir presupuesto",
    reason:
      "Recibe este correo porque los avisos sobre presupuestos respondidos están activados en su configuración.",
  },
  fr: {
    accepted: {
      subject: "{customer} a accepté le devis {number}",
      heading: "Devis accepté",
      body: "{customer} a accepté le devis {number} d'un montant de {total}.",
    },
    rejected: {
      subject: "{customer} a refusé le devis {number}",
      heading: "Devis refusé",
      body: "{customer} a refusé le devis {number} d'un montant de {total}.",
    },
    quote: "Devis",
    open: "Ouvrir le devis",
    reason:
      "Vous recevez cet e-mail parce que les e-mails sur les réponses aux devis sont activés dans vos paramètres.",
  },
};

interface QuoteAnsweredContext {
  answer: "accepted" | "rejected";
  company_name: string;
  quote_number: string;
  customer_name: string;
  /** Formatted with its currency. */
  total: string;
  /** The quote in the app, when the server knows its public address. */
  quote_url: string | null;
  /** The workspace's language. */
  locale?: string | null;
}

/** Tells the business, in its own language, that a customer accepted or rejected a quote. */
export function quoteAnsweredEmail(ctx: QuoteAnsweredContext): RenderedEmail {
  const lang = emailLanguage(ctx.locale);
  const L = QUOTE_ANSWER_TEXTS[lang];
  const words = L[ctx.answer];
  const values = { customer: ctx.customer_name, number: ctx.quote_number, total: ctx.total };
  const subject = fill(words.subject, values);
  const sentence = fill(words.body, values);
  const html = emailDocument({
    lang,
    title: subject,
    preheader: sentence,
    header: inkvoiceHeader({ context: esc(ctx.company_name), mark: mark() }),
    body: [
      eyebrow(esc(L.quote)),
      heading(esc(words.heading)),
      paragraph(
        fill(esc(words.body), {
          customer: strong(esc(ctx.customer_name)),
          number: strong(esc(ctx.quote_number)),
          total: strong(esc(ctx.total)),
        }),
      ),
      button(esc(L.open), ctx.quote_url),
      note(esc(L.reason), { space: 0 }),
    ].join(""),
  });
  const text = [
    words.heading,
    sentence,
    ctx.quote_url ? `${L.open}: ${ctx.quote_url}` : "",
    L.reason,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}

interface PaymentTexts {
  subject: string;
  heading: string;
  greeting: string;
  thanks: string;
  attached: string;
  amount: string;
  date: string;
  method: string;
  total: string;
  discount: string;
  open: string;
  settled: string;
  view_invoice: string;
  /** The ways to pay, in the app's own words. One that says nothing, such as "other", is left out. */
  methods: Record<string, string>;
}

/** The payment confirmation in each language, with {number} and {customer} to fill in. */
export const PAYMENT_TEXTS: Record<string, PaymentTexts> = {
  en: {
    subject: "We received your payment for invoice {number}",
    heading: "Payment received",
    greeting: "Hi {customer},",
    thanks: "Thank you. We received your payment for invoice {number}.",
    attached: "The invoice is attached.",
    amount: "Amount received",
    date: "Date",
    method: "Method",
    total: "Invoice total",
    discount: "Early payment discount",
    open: "Still open",
    settled: "The invoice is paid in full.",
    view_invoice: "View invoice",
    methods: {
      bank_transfer: "Bank transfer",
      cash: "Cash",
      card: "Card",
      check: "Check",
      direct_debit: "Direct debit",
      credit: "Customer credit",
      paypal: "PayPal",
    },
  },
  tr: {
    subject: "{number} numaralı faturanın ödemesi alındı",
    heading: "Ödemeniz alındı",
    greeting: "Merhaba {customer},",
    thanks: "Teşekkür ederiz. {number} numaralı fatura için ödemenizi aldık.",
    attached: "Fatura ektedir.",
    amount: "Alınan tutar",
    date: "Tarih",
    method: "Ödeme yöntemi",
    total: "Fatura toplamı",
    discount: "Erken ödeme indirimi",
    open: "Kalan tutar",
    settled: "Faturanın tamamı ödendi.",
    view_invoice: "Faturayı görüntüle",
    methods: {
      bank_transfer: "Banka transferi",
      cash: "Nakit",
      card: "Kredi kartı",
      check: "Çek",
      direct_debit: "Otomatik ödeme",
      credit: "Alacak bakiyesi",
      paypal: "PayPal",
    },
  },
  de: {
    subject: "Ihre Zahlung zur Rechnung {number} ist eingegangen",
    heading: "Zahlung eingegangen",
    greeting: "Hallo {customer},",
    thanks: "vielen Dank. Wir haben Ihre Zahlung zur Rechnung {number} erhalten.",
    attached: "Die Rechnung liegt dieser E-Mail bei.",
    amount: "Erhaltener Betrag",
    date: "Datum",
    method: "Zahlungsart",
    total: "Rechnungsbetrag",
    discount: "Skonto",
    open: "Noch offen",
    settled: "Die Rechnung ist vollständig bezahlt.",
    view_invoice: "Rechnung ansehen",
    methods: {
      bank_transfer: "Überweisung",
      cash: "Bar",
      card: "Karte",
      check: "Scheck",
      direct_debit: "Lastschrift",
      credit: "Guthaben",
      paypal: "PayPal",
    },
  },
  es: {
    subject: "Hemos recibido su pago de la factura {number}",
    heading: "Pago recibido",
    greeting: "Hola, {customer}:",
    thanks: "Gracias. Hemos recibido su pago de la factura {number}.",
    attached: "Adjuntamos la factura.",
    amount: "Importe recibido",
    date: "Fecha",
    method: "Forma de pago",
    total: "Total de la factura",
    discount: "Descuento por pronto pago",
    open: "Pendiente",
    settled: "La factura está pagada por completo.",
    view_invoice: "Ver factura",
    methods: {
      bank_transfer: "Transferencia bancaria",
      cash: "Efectivo",
      card: "Tarjeta",
      check: "Cheque",
      direct_debit: "Adeudo directo",
      credit: "Saldo a favor",
      paypal: "PayPal",
    },
  },
  fr: {
    subject: "Nous avons bien reçu votre paiement de la facture {number}",
    heading: "Paiement reçu",
    greeting: "Bonjour {customer},",
    thanks: "Merci. Nous avons bien reçu votre paiement pour la facture {number}.",
    attached: "La facture est jointe à cet e-mail.",
    amount: "Montant reçu",
    date: "Date",
    method: "Mode de paiement",
    total: "Total de la facture",
    discount: "Remise pour paiement anticipé",
    open: "Reste à payer",
    settled: "La facture est entièrement réglée.",
    view_invoice: "Voir la facture",
    methods: {
      bank_transfer: "Virement bancaire",
      cash: "Espèces",
      card: "Carte",
      check: "Chèque",
      direct_debit: "Prélèvement",
      credit: "Crédit client",
      paypal: "PayPal",
    },
  },
};

interface PaymentConfirmationEmailContext {
  company_name: string;
  customer_name: string;
  invoice_number: string;
  /** Amounts and the date are formatted; an amount carries its currency. */
  amount_paid: string;
  payment_date: string;
  /** A key of `PaymentTexts.methods`. */
  method: string;
  total: string;
  /** The early-payment discount, when one was given. */
  discount: string | null;
  amount_due: string;
  /** Nothing is left open. */
  settled: boolean;
  /** The email carries the invoice. */
  attached: boolean;
  currency: string;
  public_url: string | null;
  /** The invoice's, the customer's or the workspace's language. */
  locale?: string | null;
}

/**
 * The email that tells a customer their payment arrived: the amount, when and
 * how it came in, and what is still open. A subject and body saved as
 * `payment_email_subject` and `payment_email_body` take its place.
 */
export function paymentConfirmationEmail(ctx: PaymentConfirmationEmailContext): RenderedEmail {
  const fromName = getSetting("email_from_name") || ctx.company_name || "Inkvoice";
  const footer = getSetting("email_footer_text") || "";
  const lang = emailLanguage(ctx.locale);
  const L = PAYMENT_TEXTS[lang];
  const values = { number: ctx.invoice_number, customer: ctx.customer_name };
  const subject = fill(L.subject, values);
  const method = L.methods[ctx.method] ?? "";
  const rows = [
    [L.date, ctx.payment_date],
    [L.method, method],
    [L.total, ctx.total],
    [L.discount, ctx.discount],
    [L.open, ctx.settled ? "" : ctx.amount_due],
  ].filter((row): row is [string, string] => Boolean(row[1]));
  const outcome = ctx.settled ? L.settled : `${L.open}: ${ctx.amount_due}.`;
  const thanks = fill(L.thanks, values);
  const words = [fill(L.greeting, values), ctx.attached ? `${thanks} ${L.attached}` : thanks];

  const html = emailDocument({
    lang,
    title: subject,
    preheader: `${L.amount}: ${ctx.amount_paid}. ${outcome}`,
    header: businessHeader(esc(fromName)),
    body: [
      eyebrow(esc(ctx.invoice_number)),
      heading(esc(L.heading)),
      ...words.map((text) => paragraph(esc(text))),
      amountPanel(
        esc(L.amount),
        esc(ctx.amount_paid),
        "",
        rows.map(([label, value]) => [esc(label), esc(value)]),
      ),
      ctx.settled ? paragraph(esc(L.settled)) : "",
      button(esc(L.view_invoice), ctx.public_url, { top: 0, space: 8 }),
    ].join(""),
    footer: businessFooter(footer),
  });
  const text = [
    ...words,
    [[L.amount, ctx.amount_paid], ...rows].map(([label, value]) => `${label}: ${value}`).join("\n"),
    ctx.settled ? L.settled : "",
    ctx.public_url ? `${L.view_invoice}: ${ctx.public_url}` : "",
    footer ? `---\n${footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return withSavedTemplate(
    "payment",
    { subject, html, text },
    { ...ctx, payment_method: method, from_name: fromName, footer },
  );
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
