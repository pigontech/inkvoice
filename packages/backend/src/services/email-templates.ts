import Mustache from "mustache";
import type { QuoteKind } from "../types/quote";
import type { CardFeeCards } from "../utils/card-fee-places";
import { escapeHtml } from "../utils/html";
import { configuredPublicOrigin } from "../utils/public-origin";
import type { DocumentLanguage } from "../utils/tax-name";
import { DOCUMENT_WORDS, type DocumentKind, documentLanguage, fill } from "./document-words";
import {
  amountPanel,
  businessHeader,
  button,
  callout,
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
  rowsList,
  sectionLabel,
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

/**
 * HTML for an email written as plain text, such as a saved template or text
 * edited in the send dialog: escaped, line breaks kept, and web addresses
 * turned into links, in the business's frame. `lang` is the language the text
 * is in; left out, it is the workspace's.
 */
export function plainTextEmailHtml(text: string, lang = workspaceLanguage()): string {
  const linked = escapeHtml(text).replace(
    /https?:\/\/(?:(?!&lt;|&gt;|&quot;|&#39;)[^\s<])+/g,
    (match) => {
      // Punctuation that ends a sentence stays out of the link.
      const url = match.replace(/[.,;:!?)\]]+$/, "");
      return `<a href="${url}">${url}</a>${match.slice(url.length)}`;
    },
  );
  const fromName = getSetting("email_from_name") || getSetting("company_name") || "Inkvoice";
  return emailDocument({
    lang,
    title: fromName,
    preheader: previewLine(text),
    header: businessHeader(esc(fromName)),
    body: `<div style="margin:0 0 16px;font-size:15px;line-height:24px;white-space:pre-wrap;">${linked.replace(/\n/g, "<br>")}</div>`,
  });
}

/** The words of the bundled invoice, credit note, quote and pro forma emails, with {number} and the like to fill in. */
interface DocumentTexts {
  subject: string;
  title: string;
  greeting: string;
  intro: string;
  /** The plain-text part's own words for `intro`, where they differ. */
  intro_text?: string;
  number: string;
  /** English's own spelling of the label that DETAIL_LABELS names. */
  detail?: string;
  view: string;
  /** The line inbox lists show after the subject: the amount, the detail and the link. */
  preheader: { detail: string; view: string };
}

/** The word for a due or valid-until date, or for the invoice a credit note corrects. */
const DETAIL_LABELS = {
  invoice: "due_date",
  credit_note: "corrected_invoice",
  quote: "valid_until",
  proforma: "valid_until",
} as const;

const DOCUMENT_TEXTS: Record<string, Record<DocumentKind, DocumentTexts>> = {
  en: {
    invoice: {
      subject: "Invoice {number} from {from}",
      title: "Invoice {number}",
      greeting: "Dear {customer},",
      intro: "Please find the details of your invoice below:",
      intro_text: "Please find the details of your invoice:",
      number: "Invoice Number",
      detail: "Due Date",
      view: "View invoice",
      preheader: { detail: "due {detail}", view: "View it online." },
    },
    credit_note: {
      subject: "Credit note {number} from {from}",
      title: "Credit note {number}",
      greeting: "Dear {customer},",
      intro: "Please find the details of your credit note below:",
      intro_text: "Please find the details of your credit note:",
      number: "Credit Note Number",
      detail: "For Invoice",
      view: "View credit note",
      preheader: { detail: "for invoice {detail}", view: "View it online." },
    },
    quote: {
      subject: "Quote {number} from {from}",
      title: "Quote {number}",
      greeting: "Dear {customer},",
      intro: "Please find the details of your quote below:",
      intro_text: "Please find the details of your quote:",
      number: "Quote Number",
      detail: "Valid Until",
      view: "View quote",
      preheader: { detail: "valid until {detail}", view: "View it online." },
    },
    proforma: {
      subject: "Pro forma invoice {number} from {from}",
      title: "Pro forma invoice {number}",
      greeting: "Dear {customer},",
      intro: "Please find the details of your pro forma invoice below:",
      intro_text: "Please find the details of your pro forma invoice:",
      number: "Pro Forma Number",
      detail: "Valid Until",
      view: "View pro forma invoice",
      preheader: { detail: "valid until {detail}", view: "View it online." },
    },
  },
  tr: {
    invoice: {
      subject: "{from}: {number} numaralı faturanız",
      title: "Fatura {number}",
      greeting: "Merhaba {customer},",
      intro: "Faturanızın ayrıntıları aşağıdadır:",
      number: "Fatura numarası",
      view: "Faturayı görüntüle",
      preheader: { detail: "son ödeme tarihi {detail}", view: "Çevrimiçi görüntüleyin." },
    },
    credit_note: {
      subject: "{from}: {number} numaralı alacak dekontunuz",
      title: "Alacak dekontu {number}",
      greeting: "Merhaba {customer},",
      intro: "Alacak dekontunuzun ayrıntıları aşağıdadır:",
      number: "Alacak dekontu numarası",
      view: "Alacak dekontunu görüntüle",
      preheader: { detail: "ilgili fatura {detail}", view: "Çevrimiçi görüntüleyin." },
    },
    quote: {
      subject: "{from}: {number} numaralı teklifimiz",
      title: "Teklif {number}",
      greeting: "Merhaba {customer},",
      intro: "Teklifimizin ayrıntıları aşağıdadır:",
      number: "Teklif numarası",
      view: "Teklifi görüntüle",
      preheader: { detail: "{detail} tarihine kadar geçerli", view: "Çevrimiçi görüntüleyin." },
    },
    proforma: {
      subject: "{from}: {number} numaralı proforma faturanız",
      title: "Proforma fatura {number}",
      greeting: "Merhaba {customer},",
      intro: "Proforma faturanızın ayrıntıları aşağıdadır:",
      number: "Proforma numarası",
      view: "Proforma faturayı görüntüle",
      preheader: { detail: "{detail} tarihine kadar geçerli", view: "Çevrimiçi görüntüleyin." },
    },
  },
  de: {
    invoice: {
      subject: "Rechnung {number} von {from}",
      title: "Rechnung {number}",
      greeting: "Hallo {customer},",
      intro: "nachfolgend finden Sie die Details zu Ihrer Rechnung:",
      number: "Rechnungsnummer",
      view: "Rechnung ansehen",
      preheader: { detail: "fällig am {detail}", view: "Online ansehen." },
    },
    credit_note: {
      subject: "Rechnungskorrektur {number} von {from}",
      title: "Rechnungskorrektur {number}",
      greeting: "Hallo {customer},",
      intro: "nachfolgend finden Sie die Details zu unserer Rechnungskorrektur:",
      number: "Belegnummer",
      view: "Rechnungskorrektur ansehen",
      preheader: { detail: "zur Rechnung {detail}", view: "Online ansehen." },
    },
    quote: {
      subject: "Angebot {number} von {from}",
      title: "Angebot {number}",
      greeting: "Hallo {customer},",
      intro: "nachfolgend finden Sie die Details zu unserem Angebot:",
      number: "Angebotsnummer",
      view: "Angebot ansehen",
      preheader: { detail: "gültig bis {detail}", view: "Online ansehen." },
    },
    proforma: {
      subject: "Proforma-Rechnung {number} von {from}",
      title: "Proforma-Rechnung {number}",
      greeting: "Hallo {customer},",
      intro: "nachfolgend finden Sie die Details zu Ihrer Proforma-Rechnung:",
      number: "Proforma-Nummer",
      view: "Proforma-Rechnung ansehen",
      preheader: { detail: "gültig bis {detail}", view: "Online ansehen." },
    },
  },
  es: {
    invoice: {
      subject: "Factura {number} de {from}",
      title: "Factura {number}",
      greeting: "Hola, {customer}:",
      intro: "Estos son los datos de su factura:",
      number: "Número de factura",
      view: "Ver factura",
      preheader: { detail: "con vencimiento el {detail}", view: "Puede verla en línea." },
    },
    credit_note: {
      subject: "Nota de crédito {number} de {from}",
      title: "Nota de crédito {number}",
      greeting: "Hola, {customer}:",
      intro: "Estos son los datos de su nota de crédito:",
      number: "Número de nota de crédito",
      view: "Ver nota de crédito",
      preheader: { detail: "de la factura {detail}", view: "Puede verla en línea." },
    },
    quote: {
      subject: "Presupuesto {number} de {from}",
      title: "Presupuesto {number}",
      greeting: "Hola, {customer}:",
      intro: "Estos son los datos de nuestro presupuesto:",
      number: "Número de presupuesto",
      view: "Ver presupuesto",
      preheader: { detail: "válido hasta el {detail}", view: "Puede verlo en línea." },
    },
    proforma: {
      subject: "Factura proforma {number} de {from}",
      title: "Factura proforma {number}",
      greeting: "Hola, {customer}:",
      intro: "Estos son los datos de su factura proforma:",
      number: "Número de proforma",
      view: "Ver factura proforma",
      preheader: { detail: "válida hasta el {detail}", view: "Puede verla en línea." },
    },
  },
  fr: {
    invoice: {
      subject: "{from} : votre facture {number}",
      title: "Facture {number}",
      greeting: "Bonjour {customer},",
      intro: "Voici le détail de votre facture :",
      number: "Numéro de facture",
      view: "Voir la facture",
      preheader: { detail: "échéance le {detail}", view: "À consulter en ligne." },
    },
    credit_note: {
      subject: "{from} : votre avoir {number}",
      title: "Avoir {number}",
      greeting: "Bonjour {customer},",
      intro: "Voici le détail de votre avoir :",
      number: "Numéro d'avoir",
      view: "Voir l'avoir",
      preheader: { detail: "sur la facture {detail}", view: "À consulter en ligne." },
    },
    quote: {
      subject: "{from} : notre devis {number}",
      title: "Devis {number}",
      greeting: "Bonjour {customer},",
      intro: "Voici le détail de notre devis :",
      number: "Numéro de devis",
      view: "Voir le devis",
      preheader: { detail: "valable jusqu'au {detail}", view: "À consulter en ligne." },
    },
    proforma: {
      subject: "{from} : votre facture pro forma {number}",
      title: "Facture pro forma {number}",
      greeting: "Bonjour {customer},",
      intro: "Voici le détail de votre facture pro forma :",
      number: "Numéro de pro forma",
      view: "Voir la facture pro forma",
      preheader: { detail: "valable jusqu'au {detail}", view: "À consulter en ligne." },
    },
  },
};

/**
 * "Hallo Ann,", or "Hallo," for a customer without a name. English keeps its
 * stand-in, "Dear Customer,", which no other language can greet with.
 */
function greet(pattern: string, customer: string | null, lang: string): string {
  if (customer) return fill(pattern, { customer });
  return lang === "en"
    ? fill(pattern, { customer: "Customer" })
    : pattern.replace(/,? \{customer\}/, "");
}

interface DocumentEmail {
  number: string;
  /** Null when the customer has no name. */
  customer_name: string | null;
  /** Formatted. */
  total: string;
  currency: string;
  /** The due or valid-until date, formatted, or the invoice a credit note corrects. */
  detail: string | null;
  /** The early-payment discount on an invoice while it is offered, or that it is paid. */
  offer?: string | null;
  public_url: string | null;
  custom_message?: string;
  from_name: string;
  footer: string;
}

/** The bundled email for a document: greeting, the total with its details, and a link. */
function documentEmail(
  kind: DocumentKind,
  lang: DocumentLanguage,
  e: DocumentEmail,
): RenderedEmail {
  const L = DOCUMENT_TEXTS[lang][kind];
  const words = DOCUMENT_WORDS[lang];
  const title = fill(L.title, { number: e.number });
  const greeting = greet(L.greeting, e.customer_name, lang);
  // The total comes with its currency. The code after it is what the English
  // email always had, to say which dollar it is; the others leave it out, and
  // so does English when the amount names the code already: "TRY 1,250.00".
  const currency = lang === "en" && !e.total.includes(e.currency) ? e.currency : "";
  const amount = currency ? `${e.total} ${currency}` : e.total;
  const rows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: L.number, value: e.number, mono: true },
  ];
  if (e.detail) {
    rows.push({ label: L.detail ?? words[DETAIL_LABELS[kind]], value: e.detail });
  }
  const body = [
    eyebrow(esc(words.kinds[kind])),
    heading(esc(title)),
    e.custom_message ? paragraph(escLines(e.custom_message)) : "",
    paragraph(esc(greeting)),
    paragraph(esc(L.intro)),
    amountPanel(
      esc(words.total),
      esc(e.total),
      esc(currency),
      rows.map((r) => [esc(r.label), r.mono ? mono(esc(r.value)) : esc(r.value)]),
      e.public_url || e.offer ? 24 : 8,
    ),
    e.offer ? paragraph(esc(e.offer)) : "",
    button(esc(L.view), e.public_url, { top: 0, space: 8 }),
  ].join("");
  const detail = e.detail ? `, ${fill(L.preheader.detail, { detail: e.detail })}` : "";
  const html = emailDocument({
    lang,
    title,
    preheader: `${amount}${detail}.${e.public_url ? ` ${L.preheader.view}` : ""}`,
    header: businessHeader(esc(e.from_name)),
    body,
    footer: businessFooter(e.footer),
  });

  const text = [
    title,
    e.custom_message,
    greeting,
    [
      L.intro_text ?? L.intro,
      `- ${words.total}: ${amount}`,
      ...rows.map((r) => `- ${r.label}: ${r.value}`),
    ].join("\n"),
    e.offer,
    e.public_url ? `${L.view}: ${e.public_url}` : "",
    e.footer ? `---\n${e.footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject: fill(L.subject, { number: e.number, from: e.from_name }), html, text };
}

type EmailKind = "invoice" | "quote" | "payment";
type RenderedEmail = { subject: string; html: string; text: string };
/** An email with the language its body is in, for text edited before it goes out. */
type CustomerEmail = RenderedEmail & { lang: string };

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
 * The bundled English text writes the total as "{{total}} {{currency}}", and a
 * saved one keeps that. A total that names its code already, as "TRY 1,250.00"
 * does, goes without the second one.
 */
function withCurrencyOnce(template: string, { total, currency }: Record<string, unknown>): string {
  if (!String(total).includes(String(currency))) return template;
  return template.replace(/(\{\{\s*total\s*\}\})\s+\{\{\s*currency\s*\}\}/g, "$1");
}

/** Where a text for a customer names the early-payment discount an invoice offers. */
export const OFFER_PLACEHOLDER = /\{\{\s*early_payment_offer\s*\}\}/;

/** A text that names the offer on a line of its own, without that line when there is none. */
export function withOfferLine(template: string, offer: unknown): string {
  if (offer) return template;
  return template.replace(/(\r?\n)*^[ \t]*\{\{\s*early_payment_offer\s*\}\}[ \t]*$/gm, "");
}

/**
 * The bundled email with a saved subject or body in its place. Each is
 * rendered through Mustache with the email's own values, and each left blank
 * keeps the bundled text, in `lang`. A saved body counts as written in the
 * workspace's language.
 */
function withSavedTemplate(
  kind: EmailKind,
  lang: string,
  bundled: RenderedEmail,
  view: Record<string, unknown>,
): CustomerEmail {
  const subject = (getSetting(`${kind}_email_subject`) || "").trim();
  const body = (getSetting(`${kind}_email_body`) || "").trim();
  const result = { ...bundled, lang };
  const render = (template: string) =>
    Mustache.render(
      withOfferLine(withCurrencyOnce(template, view), view.early_payment_offer),
      view,
      undefined,
      PLAIN,
    );
  if (subject) result.subject = render(subject);
  if (body) {
    result.text = render(body);
    result.lang = workspaceLanguage();
    result.html = plainTextEmailHtml(result.text, result.lang);
  }
  return result;
}

/** What the bundled emails call the business, and the lines under them. */
function businessFrame(companyName: string): { from_name: string; footer: string } {
  return {
    from_name: getSetting("email_from_name") || companyName || "Inkvoice",
    footer: getSetting("email_footer_text") || "",
  };
}

interface InvoiceEmailContext {
  company_name: string;
  /** Null when the customer has no name. */
  customer_name: string | null;
  invoice_number: string;
  /** Formatted with its currency. */
  total: string;
  currency: string;
  due_date: string | null;
  /** The early-payment discount it offers, in one line, while that runs. */
  early_payment_offer?: string | null;
  /** Paid in full before it goes out, as after a pro forma invoice. */
  paid?: boolean;
  public_url: string | null;
  custom_message?: string;
  /** The invoice's, the customer's or the workspace's language. */
  locale?: string | null;
}

/**
 * Render an invoice delivery email: the bundled one in the customer's
 * language, or the subject and body saved under Settings > Email
 * (`invoice_email_subject`, `invoice_email_body`).
 */
export function invoiceDeliveryEmail(ctx: InvoiceEmailContext): CustomerEmail {
  const frame = businessFrame(ctx.company_name);
  const lang = documentLanguage(ctx.locale);
  const bundled = documentEmail("invoice", lang, {
    ...ctx,
    ...frame,
    number: ctx.invoice_number,
    // Paid already, so it names no date to pay by.
    detail: ctx.paid ? null : ctx.due_date,
    offer: ctx.paid ? PAYMENT_TEXTS[lang].settled : ctx.early_payment_offer,
  });
  return withSavedTemplate("invoice", lang, bundled, templateValues(ctx, frame));
}

interface CreditNoteEmailContext extends Omit<InvoiceEmailContext, "invoice_number" | "due_date"> {
  credit_note_number: string;
  /** The number and date of the invoice it corrects, null when it names none. */
  corrected_invoice: string | null;
}

/**
 * Render a credit note's delivery email. It is always the bundled one: the
 * text saved under Settings > Email is written for invoices, and asks for money.
 */
export function creditNoteDeliveryEmail(ctx: CreditNoteEmailContext): CustomerEmail {
  const lang = documentLanguage(ctx.locale);
  const email = documentEmail("credit_note", lang, {
    ...ctx,
    ...businessFrame(ctx.company_name),
    number: ctx.credit_note_number,
    detail: ctx.corrected_invoice,
  });
  return { ...email, lang };
}

interface QuoteEmailContext {
  kind?: QuoteKind;
  company_name: string;
  /** Null when the customer has no name. */
  customer_name: string | null;
  quote_number: string;
  /** Formatted with its currency. */
  total: string;
  currency: string;
  valid_until: string | null;
  public_url: string | null;
  custom_message?: string;
  /** The quote's, the customer's or the workspace's language. */
  locale?: string | null;
}

/**
 * Render a quote delivery email, laid out like the bundled invoice email, or
 * the subject and body saved as `quote_email_subject` and `quote_email_body`.
 * Those speak of an offer, so a pro forma invoice always has the bundled one.
 */
export function quoteDeliveryEmail(ctx: QuoteEmailContext): CustomerEmail {
  const frame = businessFrame(ctx.company_name);
  const lang = documentLanguage(ctx.locale);
  const kind = ctx.kind ?? "quote";
  const bundled = documentEmail(kind, lang, {
    ...ctx,
    ...frame,
    number: ctx.quote_number,
    detail: ctx.valid_until,
  });
  if (kind === "proforma") return { ...bundled, lang };
  return withSavedTemplate("quote", lang, bundled, templateValues(ctx, frame));
}

/** The values a saved template fills in. */
function templateValues(
  ctx: { customer_name: string | null },
  more: Record<string, unknown>,
): Record<string, unknown> {
  return { ...ctx, ...more, customer_name: ctx.customer_name || "Customer" };
}

/** The workspace's language, when the emails speak it: for mail to the people who sign in. */
export function accountEmailLanguage(): string {
  return documentLanguage(getSetting("locale"));
}

/** The two-letter language of the workspace. */
function workspaceLanguage(): string {
  return (getSetting("locale") || "en").slice(0, 2).toLowerCase();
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
  /** The early-payment discount on an invoice while it is offered. */
  offer?: string | null;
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
  const lang = documentLanguage(ctx.locale);
  const words = DOCUMENT_WORDS[lang];
  // The rule's own text has no card, so its labels are the document's.
  const L = {
    amount: kind === "invoice" ? words.amount_due : words.total,
    date: words[DETAIL_LABELS[kind]],
    view: DOCUMENT_TEXTS[lang][kind].view,
  };
  const rows: Array<[string, string]> = ctx.date ? [[esc(L.date), esc(ctx.date)]] : [];
  const body = [
    eyebrow(esc(ctx.number)),
    textParagraphs(ctx.body),
    `<div style="height:8px;line-height:8px;font-size:8px;">&nbsp;</div>`,
    amountPanel(esc(L.amount), esc(ctx.amount), "", rows, ctx.public_url || ctx.offer ? 24 : 8),
    ctx.offer ? paragraph(esc(ctx.offer)) : "",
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
    ctx.offer,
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
  /** The early-payment discount, unless the body has it. */
  early_payment_offer?: string | null;
  public_url: string | null;
  /** The invoice's or the customer's language. */
  locale?: string | null;
}

/** A payment reminder, with the invoice's open amount and its due date. */
export function reminderEmail(ctx: ReminderEmailContext): RenderedEmail {
  const { invoice_number: number, amount_due: amount, due_date: date } = ctx;
  const offer = ctx.early_payment_offer;
  return documentReminder("invoice", { ...ctx, number, amount, date, offer });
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
    /** For a quote with options, with {options} to fill in. */
    chosen: string;
    none_chosen: string;
    unconfirmed: string;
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
    chosen: "Options taken: {options}.",
    none_chosen: "No option was taken.",
    unconfirmed: "Your customer got no confirmation by email. Please send them the accepted quote.",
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
    chosen: "Seçilen seçenekler: {options}.",
    none_chosen: "Hiçbir seçenek seçilmedi.",
    unconfirmed:
      "Müşterinize e-posta ile onay gönderilemedi. Lütfen kabul edilen teklifi kendisine gönderin.",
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
    chosen: "Gewählte Optionen: {options}.",
    none_chosen: "Es wurde keine Option gewählt.",
    unconfirmed:
      "Ihr Kunde hat keine Bestätigung per E-Mail erhalten. Bitte senden Sie ihm das angenommene Angebot.",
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
    chosen: "Opciones elegidas: {options}.",
    none_chosen: "No se ha elegido ninguna opción.",
    unconfirmed:
      "Su cliente no ha recibido ninguna confirmación por correo. Envíele el presupuesto aceptado.",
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
    chosen: "Options retenues : {options}.",
    none_chosen: "Aucune option n'a été retenue.",
    unconfirmed:
      "Votre client n'a pas reçu de confirmation par e-mail. Veuillez lui envoyer le devis accepté.",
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
  /** What the customer took of a quote with options; null for one without. */
  chosen_options?: string[] | null;
  /** The customer got no email that confirms what they accepted. */
  unconfirmed?: boolean;
  /** The quote in the app, when the server knows its public address. */
  quote_url: string | null;
  /** The workspace's language. */
  locale?: string | null;
}

/** Tells the business, in its own language, that a customer accepted or rejected a quote. */
export function quoteAnsweredEmail(ctx: QuoteAnsweredContext): RenderedEmail {
  const lang = documentLanguage(ctx.locale);
  const L = QUOTE_ANSWER_TEXTS[lang];
  const words = L[ctx.answer];
  const values = { customer: ctx.customer_name, number: ctx.quote_number, total: ctx.total };
  const subject = fill(words.subject, values);
  const sentence = fill(words.body, values);
  const options = ctx.chosen_options?.length
    ? fill(L.chosen, { options: ctx.chosen_options.join(", ") })
    : ctx.chosen_options
      ? L.none_chosen
      : "";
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
      options ? paragraph(esc(options)) : "",
      ctx.unconfirmed ? callout("warn", esc(L.unconfirmed)) : "",
      button(esc(L.open), ctx.quote_url),
      note(esc(L.reason), { space: 0 }),
    ].join(""),
  });
  const text = [
    words.heading,
    sentence,
    options,
    ctx.unconfirmed ? L.unconfirmed : "",
    ctx.quote_url ? `${L.open}: ${ctx.quote_url}` : "",
    L.reason,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}

interface QuoteConfirmationTexts {
  subject: string;
  heading: string;
  body: string;
  options: string;
  no_options: string;
  attached: string;
}

/** What a customer gets who accepted a quote on its page, with {number}, {company} and {date} to fill in. */
const QUOTE_CONFIRMATION_TEXTS: Record<string, QuoteConfirmationTexts> = {
  en: {
    subject: "You accepted quote {number} from {company}",
    heading: "Quote accepted",
    body: "You accepted quote {number} from {company} on {date}. This email confirms what you accepted.",
    options: "Options you chose",
    no_options: "You chose no options.",
    attached: "The accepted quote is attached.",
  },
  tr: {
    subject: "{company} firmasının {number} numaralı teklifini kabul ettiniz",
    heading: "Teklif kabul edildi",
    body: "{company} firmasının {number} numaralı teklifini {date} tarihinde kabul ettiniz. Bu e-posta, kabul ettiklerinizi onaylar.",
    options: "Seçtiğiniz seçenekler",
    no_options: "Hiçbir seçenek seçmediniz.",
    attached: "Kabul ettiğiniz teklif ektedir.",
  },
  de: {
    subject: "Sie haben das Angebot {number} von {company} angenommen",
    heading: "Angebot angenommen",
    body: "Sie haben das Angebot {number} von {company} am {date} angenommen. Mit dieser E-Mail bestätigen wir, was Sie angenommen haben.",
    options: "Gewählte Optionen",
    no_options: "Sie haben keine Option gewählt.",
    attached: "Das angenommene Angebot liegt dieser E-Mail bei.",
  },
  es: {
    subject: "Ha aceptado el presupuesto {number} de {company}",
    heading: "Presupuesto aceptado",
    body: "Ha aceptado el presupuesto {number} de {company} el {date}. Este correo confirma lo que ha aceptado.",
    options: "Opciones elegidas",
    no_options: "No ha elegido ninguna opción.",
    attached: "Adjuntamos el presupuesto aceptado.",
  },
  fr: {
    subject: "Vous avez accepté le devis {number} de {company}",
    heading: "Devis accepté",
    body: "Vous avez accepté le devis {number} de {company} le {date}. Cet e-mail confirme ce que vous avez accepté.",
    options: "Options retenues",
    no_options: "Vous n'avez retenu aucune option.",
    attached: "Le devis accepté est joint à cet e-mail.",
  },
};

interface QuoteConfirmationContext {
  company_name: string;
  /** Null when the customer has no name. */
  customer_name: string | null;
  quote_number: string;
  /** When they accepted. Dates and amounts are formatted. */
  date: string;
  /** What they accepted, without the options. */
  lines: { text: string; value: string }[];
  /** The options they chose; null for a quote that has none. */
  options: { text: string; value: string }[] | null;
  /** From the lines to the total: the discount and each tax. */
  rows: [label: string, value: string][];
  total: string;
  /** The email carries the quote. */
  attached: boolean;
  public_url: string | null;
  /** The quote's, the customer's or the workspace's language. */
  locale?: string | null;
}

/** Confirms to a customer what they accepted: the lines, the options they chose and the total. */
export function quoteConfirmationEmail(ctx: QuoteConfirmationContext): RenderedEmail {
  const { from_name: fromName, footer } = businessFrame(ctx.company_name);
  const lang = documentLanguage(ctx.locale);
  const L = QUOTE_CONFIRMATION_TEXTS[lang];
  const labels = DOCUMENT_WORDS[lang];
  const quote = DOCUMENT_TEXTS[lang].quote;
  const values = { number: ctx.quote_number, company: fromName, date: ctx.date };
  const subject = fill(L.subject, values);
  const words = [
    greet(PAYMENT_TEXTS[lang].greeting, ctx.customer_name, lang),
    ctx.attached ? `${fill(L.body, values)} ${L.attached}` : fill(L.body, values),
  ];
  const list = (rows: { text: string; value: string }[]) =>
    rows.length ? rowsList(rows.map((r) => ({ text: escLines(r.text), value: esc(r.value) }))) : "";
  const listText = (rows: { text: string; value: string }[]) =>
    rows.map((r) => `- ${r.text.replaceAll("\n", "\n  ")}: ${r.value}`).join("\n");

  const html = emailDocument({
    lang,
    title: subject,
    preheader: `${labels.total}: ${ctx.total}`,
    header: businessHeader(esc(fromName)),
    body: [
      eyebrow(esc(ctx.quote_number)),
      heading(esc(L.heading)),
      ...words.map((text) => paragraph(esc(text))),
      list(ctx.lines),
      ctx.options?.length ? sectionLabel(esc(L.options)) + list(ctx.options) : "",
      ctx.options?.length === 0 ? paragraph(esc(L.no_options)) : "",
      amountPanel(
        esc(labels.total),
        esc(ctx.total),
        "",
        ctx.rows.map(([label, value]) => [esc(label), esc(value)]),
      ),
      button(esc(quote.view), ctx.public_url, { top: 0, space: 8 }),
    ].join(""),
    footer: businessFooter(footer),
  });
  const text = [
    L.heading,
    ...words,
    listText(ctx.lines),
    ctx.options?.length ? `${L.options}:\n${listText(ctx.options)}` : "",
    ctx.options?.length === 0 ? L.no_options : "",
    [...ctx.rows, [labels.total, ctx.total]]
      .map(([label, value]) => `${label}: ${value}`)
      .join("\n"),
    ctx.public_url ? `${quote.view}: ${ctx.public_url}` : "",
    footer ? `---\n${footer}` : "",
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
  total: string;
  received: string;
  open: string;
  settled: string;
  view_invoice: string;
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
    total: "Invoice total",
    received: "Received so far, this payment included",
    open: "Still open",
    settled: "The invoice is paid in full.",
    view_invoice: "View invoice",
  },
  tr: {
    subject: "{number} numaralı faturanın ödemesi alındı",
    heading: "Ödemeniz alındı",
    greeting: "Merhaba {customer},",
    thanks: "Teşekkür ederiz. {number} numaralı fatura için ödemenizi aldık.",
    attached: "Fatura ektedir.",
    amount: "Alınan tutar",
    total: "Fatura toplamı",
    received: "Bu ödeme dahil şimdiye kadar alınan",
    open: "Kalan tutar",
    settled: "Faturanın tamamı ödendi.",
    view_invoice: "Faturayı görüntüle",
  },
  de: {
    subject: "Ihre Zahlung zur Rechnung {number} ist eingegangen",
    heading: "Zahlung eingegangen",
    greeting: "Hallo {customer},",
    thanks: "vielen Dank. Wir haben Ihre Zahlung zur Rechnung {number} erhalten.",
    attached: "Die Rechnung liegt dieser E-Mail bei.",
    amount: "Erhaltener Betrag",
    total: "Rechnungsbetrag",
    received: "Bisher erhalten, einschließlich dieser Zahlung",
    open: "Noch offen",
    settled: "Die Rechnung ist vollständig bezahlt.",
    view_invoice: "Rechnung ansehen",
  },
  es: {
    subject: "Hemos recibido su pago de la factura {number}",
    heading: "Pago recibido",
    greeting: "Hola, {customer}:",
    thanks: "Gracias. Hemos recibido su pago de la factura {number}.",
    attached: "Adjuntamos la factura.",
    amount: "Importe recibido",
    total: "Total de la factura",
    received: "Recibido hasta ahora, incluido este pago",
    open: "Pendiente",
    settled: "La factura está pagada por completo.",
    view_invoice: "Ver factura",
  },
  fr: {
    subject: "Nous avons bien reçu votre paiement de la facture {number}",
    heading: "Paiement reçu",
    greeting: "Bonjour {customer},",
    thanks: "Merci. Nous avons bien reçu votre paiement pour la facture {number}.",
    attached: "La facture est jointe à cet e-mail.",
    amount: "Montant reçu",
    total: "Total de la facture",
    received: "Reçu à ce jour, ce paiement compris",
    open: "Reste à payer",
    settled: "La facture est entièrement réglée.",
    view_invoice: "Voir la facture",
  },
};

interface CardFeeTexts {
  fee: string;
  total: string;
  note: string;
}

/**
 * What the confirmation of a payment with a card fee says about it, where only
 * credit cards have one and where all cards do. The rules of the card networks
 * decide what it has to say, so it uses the words of the page where they paid.
 */
const CARD_FEE_TEXTS: Record<DocumentLanguage, Record<CardFeeCards, CardFeeTexts>> = {
  en: {
    credit: {
      fee: "Credit card fee",
      total: "Total by credit card",
      note: "{business} charged the card fee because you paid by credit card. It is not part of the amount of invoice {number}.",
    },
    all: {
      fee: "Card fee",
      total: "Total by card",
      note: "{business} charged the card fee because you paid by card. It is not part of the amount of invoice {number}.",
    },
  },
  tr: {
    credit: {
      fee: "Kredi kartı ücreti",
      total: "Kredi kartıyla toplam",
      note: "Kredi kartıyla ödediğiniz için {business} bu ücreti aldı. Ücret, {number} numaralı faturanın tutarına dahil değildir.",
    },
    all: {
      fee: "Kart ücreti",
      total: "Kartla toplam",
      note: "Kartla ödediğiniz için {business} bu ücreti aldı. Ücret, {number} numaralı faturanın tutarına dahil değildir.",
    },
  },
  de: {
    credit: {
      fee: "Kreditkartengebühr",
      total: "Gesamtbetrag mit Kreditkarte",
      note: "{business} hat diese Gebühr berechnet, weil Sie mit Kreditkarte bezahlt haben. Sie gehört nicht zum Betrag der Rechnung {number}.",
    },
    all: {
      fee: "Kartengebühr",
      total: "Gesamtbetrag mit Karte",
      note: "{business} hat diese Gebühr berechnet, weil Sie mit Karte bezahlt haben. Sie gehört nicht zum Betrag der Rechnung {number}.",
    },
  },
  es: {
    credit: {
      fee: "Recargo por tarjeta de crédito",
      total: "Total con tarjeta de crédito",
      note: "{business} ha cobrado este recargo porque usted ha pagado con tarjeta de crédito. No forma parte del importe de la factura {number}.",
    },
    all: {
      fee: "Recargo por tarjeta",
      total: "Total con tarjeta",
      note: "{business} ha cobrado este recargo porque usted ha pagado con tarjeta. No forma parte del importe de la factura {number}.",
    },
  },
  fr: {
    credit: {
      fee: "Frais de carte de crédit",
      total: "Total par carte de crédit",
      note: "{business} a ajouté ces frais parce que vous avez payé par carte de crédit. Ils ne font pas partie du montant de la facture {number}.",
    },
    all: {
      fee: "Frais de carte",
      total: "Total par carte",
      note: "{business} a ajouté ces frais parce que vous avez payé par carte. Ils ne font pas partie du montant de la facture {number}.",
    },
  },
};

interface PaymentConfirmationEmailContext {
  company_name: string;
  /** Null when the customer has no name. */
  customer_name: string | null;
  invoice_number: string;
  /** Amounts and the date are formatted; an amount carries its currency. */
  amount_paid: string;
  payment_date: string;
  /** A key of `PaymentTexts.methods`. */
  method: string;
  /** The card fee paid on top, and both together; null for a payment without one. */
  card_fee?: string | null;
  card_total?: string | null;
  card_fee_cards?: CardFeeCards | null;
  total: string;
  /** What credit notes and the early-payment discount took off, with a minus; null for none. */
  credited: string | null;
  discount: string | null;
  /** All payments so far, with a minus, when the rows need them to add up to what is open. */
  received: string | null;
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
export function paymentConfirmationEmail(ctx: PaymentConfirmationEmailContext): CustomerEmail {
  const frame = businessFrame(ctx.company_name);
  const lang = documentLanguage(ctx.locale);
  // "Other" says nothing, so it is left out, as one the list doesn't know.
  const method = ctx.method === "other" ? "" : (DOCUMENT_WORDS[lang].methods[ctx.method] ?? "");
  return withSavedTemplate(
    "payment",
    lang,
    bundledPaymentEmail(lang, { ...ctx, ...frame, method }),
    templateValues(ctx, { ...frame, payment_method: method }),
  );
}

/** The bundled payment confirmation; `method` is what the email calls the way it was paid. */
function bundledPaymentEmail(
  lang: DocumentLanguage,
  ctx: PaymentConfirmationEmailContext & { from_name: string; footer: string },
): RenderedEmail {
  const { from_name: fromName, footer, method } = ctx;
  const L = PAYMENT_TEXTS[lang];
  const labels = DOCUMENT_WORDS[lang];
  const values = { number: ctx.invoice_number };
  const subject = fill(L.subject, values);
  const feeTexts = ctx.card_fee ? CARD_FEE_TEXTS[lang][ctx.card_fee_cards ?? "credit"] : null;
  const feeNote = feeTexts ? fill(feeTexts.note, { ...values, business: ctx.company_name }) : "";
  const rows = [
    [feeTexts?.fee, ctx.card_fee],
    [feeTexts?.total, ctx.card_total],
    [labels.date, ctx.payment_date],
    [labels.method, method],
    [L.total, ctx.total],
    [labels.credit_notes, ctx.credited],
    [labels.early_payment_discount, ctx.discount],
    [L.received, ctx.received],
    [L.open, ctx.settled && !ctx.received ? "" : ctx.amount_due],
  ].filter((row): row is [string, string] => Boolean(row[1]));
  const outcome = ctx.settled ? L.settled : `${L.open}: ${ctx.amount_due}.`;
  const thanks = fill(L.thanks, values);
  const words = [
    greet(L.greeting, ctx.customer_name, lang),
    ctx.attached ? `${thanks} ${L.attached}` : thanks,
  ];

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
      feeNote ? paragraph(esc(feeNote)) : "",
      ctx.settled ? paragraph(esc(L.settled)) : "",
      button(esc(L.view_invoice), ctx.public_url, { top: 0, space: 8 }),
    ].join(""),
    footer: businessFooter(footer),
  });
  const text = [
    ...words,
    [[L.amount, ctx.amount_paid], ...rows].map(([label, value]) => `${label}: ${value}`).join("\n"),
    feeNote,
    ctx.settled ? L.settled : "",
    ctx.public_url ? `${L.view_invoice}: ${ctx.public_url}` : "",
    footer ? `---\n${footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject, html, text };
}

/**
 * The bundled subject and body of the emails that can be rewritten, in one
 * language and with their variables instead of values: what goes out while no
 * template is saved, and what Settings shows in an empty field.
 */
export function builtInEmailTemplates(
  language: string | null | undefined,
): Record<EmailKind, { subject: string; body: string }> {
  const lang = documentLanguage(language);
  const shared = {
    company_name: "{{company_name}}",
    customer_name: "{{customer_name}}",
    total: "{{total}}",
    currency: "{{currency}}",
    public_url: "{{public_url}}",
    from_name: "{{from_name}}",
    // Without a footer of its own the email has no such line.
    footer: getSetting("email_footer_text") ? "{{footer}}" : "",
  };
  const invoice = documentEmail("invoice", lang, {
    ...shared,
    number: "{{invoice_number}}",
    detail: "{{due_date}}",
    offer: "{{early_payment_offer}}",
  });
  const quote = documentEmail("quote", lang, {
    ...shared,
    number: "{{quote_number}}",
    detail: "{{valid_until}}",
  });
  const payment = bundledPaymentEmail(lang, {
    ...shared,
    invoice_number: "{{invoice_number}}",
    amount_paid: "{{amount_paid}}",
    payment_date: "{{payment_date}}",
    method: "{{payment_method}}",
    credited: null,
    discount: null,
    received: null,
    amount_due: "{{amount_due}}",
    settled: false,
    attached: false,
  });
  const template = ({ subject, text }: RenderedEmail) => ({ subject, body: text });
  return { invoice: template(invoice), quote: template(quote), payment: template(payment) };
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
  /** How amounts in other currencies were converted; empty when there are none. */
  converted_note?: string;
  labels: Record<string, string>;
  /** The statement's language, such as "de". */
  lang?: string;
  custom_message?: string;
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
      ctx.converted_note ? 12 : 8,
    ),
    ctx.converted_note ? note(esc(ctx.converted_note), { space: 8 }) : "",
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

/** The emails about signing in, with {inviter}, {company}, {username}, {name} and {email} to fill in. */
const ACCOUNT_TEXTS: Record<
  string,
  {
    /** Over the address, for a mail program that shows no button. */
    fallback: string;
    invite: {
      subject: string;
      preheader: string;
      kind: string;
      heading: string;
      body: string;
      username: string;
      button: string;
      note: string;
    };
    reset: {
      subject: string;
      preheader: string;
      kind: string;
      heading: string;
      body: string;
      button: string;
      note: string;
    };
  }
> = {
  en: {
    fallback: "If the button doesn't work, copy this link into your browser:",
    invite: {
      subject: "{inviter} invited you to {company} on Inkvoice",
      preheader: "Choose a password to sign in as {username}.",
      kind: "Invitation",
      heading: "You're invited to {company}",
      body: "{inviter} added you to {company} on Inkvoice. Choose a password to sign in.",
      username: "Username",
      button: "Choose a password",
      note: "This link works for 7 days. If you weren't expecting this invitation, you can ignore this email.",
    },
    reset: {
      subject: "Reset your {name} password",
      preheader: "Choose a new password for {email}. The link works for 1 hour.",
      kind: "Account",
      heading: "Password reset",
      body: "A password reset was requested for {email}.",
      button: "Reset password",
      note: "This link expires in 1 hour. If you didn't request a reset, you can safely ignore this email.",
    },
  },
  tr: {
    fallback: "Düğme çalışmazsa bu bağlantıyı tarayıcınıza kopyalayın:",
    invite: {
      subject: "{inviter} sizi Inkvoice'ta {company} ekibine davet etti",
      preheader: "{username} olarak giriş yapmak için bir şifre belirleyin.",
      kind: "Davet",
      heading: "{company} ekibine davet edildiniz",
      body: "{inviter} sizi Inkvoice'ta {company} ekibine ekledi. Giriş yapmak için bir şifre belirleyin.",
      username: "Kullanıcı adı",
      button: "Şifre belirle",
      note: "Bu bağlantı 7 gün geçerlidir. Bu daveti beklemiyorsanız e-postayı dikkate almayın.",
    },
    reset: {
      subject: "{name} şifrenizi sıfırlayın",
      preheader: "{email} için yeni bir şifre belirleyin. Bağlantı 1 saat geçerlidir.",
      kind: "Hesap",
      heading: "Şifre sıfırlama",
      body: "{email} için şifre sıfırlama istendi.",
      button: "Şifreyi sıfırla",
      note: "Bu bağlantı 1 saat geçerlidir. Sıfırlamayı siz istemediyseniz e-postayı dikkate almayın.",
    },
  },
  de: {
    fallback:
      "Falls die Schaltfläche nicht funktioniert, kopieren Sie diesen Link in Ihren Browser:",
    invite: {
      subject: "{inviter} hat Sie zu {company} auf Inkvoice eingeladen",
      preheader: "Legen Sie ein Passwort fest, um sich als {username} anzumelden.",
      kind: "Einladung",
      heading: "Sie sind zu {company} eingeladen",
      body: "{inviter} hat Sie bei {company} auf Inkvoice hinzugefügt. Legen Sie ein Passwort fest, um sich anzumelden.",
      username: "Benutzername",
      button: "Passwort festlegen",
      note: "Dieser Link ist 7 Tage gültig. Wenn Sie diese Einladung nicht erwartet haben, können Sie diese E-Mail ignorieren.",
    },
    reset: {
      subject: "Setzen Sie Ihr Passwort für {name} zurück",
      preheader: "Legen Sie ein neues Passwort für {email} fest. Der Link ist 1 Stunde gültig.",
      kind: "Konto",
      heading: "Passwort zurücksetzen",
      body: "Für {email} wurde angefordert, das Passwort zurückzusetzen.",
      button: "Passwort zurücksetzen",
      note: "Dieser Link ist 1 Stunde gültig. Wenn Sie das nicht angefordert haben, können Sie diese E-Mail ignorieren.",
    },
  },
  es: {
    fallback: "Si el botón no funciona, copie este enlace en su navegador:",
    invite: {
      subject: "{inviter} le ha invitado a {company} en Inkvoice",
      preheader: "Elija una contraseña para iniciar sesión como {username}.",
      kind: "Invitación",
      heading: "Invitación a {company}",
      body: "{inviter} le ha añadido a {company} en Inkvoice. Elija una contraseña para iniciar sesión.",
      username: "Nombre de usuario",
      button: "Elegir contraseña",
      note: "Este enlace es válido durante 7 días. Si no esperaba esta invitación, puede ignorar este correo.",
    },
    reset: {
      subject: "Restablezca su contraseña de {name}",
      preheader: "Elija una nueva contraseña para {email}. El enlace es válido durante 1 hora.",
      kind: "Cuenta",
      heading: "Restablecer la contraseña",
      body: "Se ha solicitado restablecer la contraseña de {email}.",
      button: "Restablecer contraseña",
      note: "Este enlace caduca en 1 hora. Si no lo ha solicitado, puede ignorar este correo.",
    },
  },
  fr: {
    fallback: "Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :",
    invite: {
      subject: "{inviter} vous invite à rejoindre {company} sur Inkvoice",
      preheader: "Choisissez un mot de passe pour vous connecter en tant que {username}.",
      kind: "Invitation",
      heading: "Invitation à rejoindre {company}",
      body: "{inviter} vous a ajouté à {company} sur Inkvoice. Choisissez un mot de passe pour vous connecter.",
      username: "Nom d'utilisateur",
      button: "Choisir un mot de passe",
      note: "Ce lien est valable 7 jours. Si vous n'attendiez pas cette invitation, vous pouvez ignorer cet e-mail.",
    },
    reset: {
      subject: "Réinitialisez votre mot de passe {name}",
      preheader: "Choisissez un nouveau mot de passe pour {email}. Le lien est valable 1 heure.",
      kind: "Compte",
      heading: "Réinitialisation du mot de passe",
      body: "Une réinitialisation du mot de passe a été demandée pour {email}.",
      button: "Réinitialiser le mot de passe",
      note: "Ce lien expire dans 1 heure. Si vous n'avez rien demandé, vous pouvez ignorer cet e-mail.",
    },
  },
};

interface PasswordResetEmailContext {
  email: string;
  reset_url: string;
  /** The workspace's language. */
  locale?: string | null;
}

interface UserInviteEmailContext {
  /** Who sent the invitation. */
  inviter: string;
  /** The business the invitation is to. */
  company: string;
  /** The name to sign in with. */
  username: string;
  url: string;
  /** The workspace's language. */
  locale?: string | null;
}

/**
 * Built-in invitation for standalone installs: a link to choose a password,
 * good for a week. A hosting deployment's registered sender replaces it.
 */
export function userInviteEmail(ctx: UserInviteEmailContext): RenderedEmail {
  const lang = documentLanguage(ctx.locale);
  const { fallback, invite: L } = ACCOUNT_TEXTS[lang];
  const { inviter, company, username } = ctx;
  const subject = fill(L.subject, { inviter, company });
  const title = fill(L.heading, { company });

  const html = emailDocument({
    lang,
    title: subject,
    preheader: fill(L.preheader, { username }),
    header: inkvoiceHeader({ context: esc(company), mark: mark() }),
    body: [
      eyebrow(esc(L.kind)),
      heading(esc(title)),
      paragraph(
        fill(esc(L.body), { inviter: strong(esc(inviter)), company: strong(esc(company)) }),
      ),
      facts([[esc(L.username), mono(esc(username), 14)]]),
      button(esc(L.button), ctx.url, { top: 0, fallback: esc(fallback) }),
      note(esc(L.note), { space: 0 }),
    ].join(""),
  });

  const text = [
    title,
    fill(L.body, { inviter, company }),
    `${L.username}: ${username}`,
    `${L.button}: ${ctx.url}`,
    L.note,
  ].join("\n\n");

  return { subject, html, text };
}

/**
 * Built-in password-reset email for standalone installs, delivered through
 * the configured SMTP server. A hosting deployment typically bypasses this by
 * registering a branded sender via setSystemMailSender().
 */
export function passwordResetEmail(ctx: PasswordResetEmailContext): RenderedEmail {
  const lang = documentLanguage(ctx.locale);
  const { fallback, reset: L } = ACCOUNT_TEXTS[lang];
  const { email } = ctx;
  const subject = fill(L.subject, { name: getSetting("email_from_name") || "Inkvoice" });

  const html = emailDocument({
    lang,
    title: subject,
    preheader: fill(L.preheader, { email }),
    header: inkvoiceHeader({ mark: mark() }),
    body: [
      eyebrow(esc(L.kind)),
      heading(esc(L.heading)),
      paragraph(fill(esc(L.body), { email: strong(esc(email)) })),
      button(esc(L.button), ctx.reset_url, { fallback: esc(fallback) }),
      note(esc(L.note), { space: 0 }),
    ].join(""),
  });

  const text = [L.heading, fill(L.body, { email }), `${L.button}: ${ctx.reset_url}`, L.note].join(
    "\n\n",
  );

  return { subject, html, text };
}

/** The email about an opened invoice, with {customer} and {number} to fill in. */
const VIEWED_TEXTS: Record<
  string,
  {
    subject: string;
    kind: string;
    heading: string;
    body: string;
    /** Who opened it, for a customer without a name. */
    somebody: string;
    open: string;
    reason: string;
  }
> = {
  en: {
    subject: "Invoice {number} was viewed by {customer}",
    kind: "Read receipt",
    heading: "Invoice viewed",
    body: "{customer} just opened invoice {number}.",
    somebody: "your customer",
    open: "Open invoice",
    reason: `You're receiving this because "notify on invoice view" is enabled in your settings.`,
  },
  tr: {
    subject: "{customer}, {number} numaralı faturayı görüntüledi",
    kind: "Okundu bilgisi",
    heading: "Fatura görüntülendi",
    body: "{customer}, {number} numaralı faturayı az önce açtı.",
    somebody: "Müşteriniz",
    open: "Faturayı aç",
    reason:
      "Bu e-postayı, ayarlarınızda görüntülenen faturalar için e-posta bildirimi açık olduğu için alıyorsunuz.",
  },
  de: {
    subject: "{customer} hat die Rechnung {number} angesehen",
    kind: "Lesebestätigung",
    heading: "Rechnung angesehen",
    body: "{customer} hat gerade die Rechnung {number} geöffnet.",
    somebody: "Ihr Kunde",
    open: "Rechnung öffnen",
    reason:
      "Sie erhalten diese E-Mail, weil E-Mails zu angesehenen Rechnungen in Ihren Einstellungen eingeschaltet sind.",
  },
  es: {
    subject: "{customer} ha visto la factura {number}",
    kind: "Confirmación de lectura",
    heading: "Factura vista",
    body: "{customer} acaba de abrir la factura {number}.",
    somebody: "Su cliente",
    open: "Abrir factura",
    reason:
      "Recibe este correo porque los avisos sobre facturas vistas están activados en su configuración.",
  },
  fr: {
    subject: "{customer} a consulté la facture {number}",
    kind: "Accusé de lecture",
    heading: "Facture consultée",
    body: "{customer} vient d'ouvrir la facture {number}.",
    somebody: "Votre client",
    open: "Ouvrir la facture",
    reason:
      "Vous recevez cet e-mail parce que les e-mails sur les factures consultées sont activés dans vos paramètres.",
  },
};

interface InvoiceViewedContext {
  company_name: string;
  invoice_number: string;
  /** Null when the customer has no name. */
  customer_name: string | null;
  /** The invoice in the app, when the server knows its public address. */
  invoice_url?: string | null;
  /** The workspace's language. */
  locale?: string | null;
}

/** Tells the business, in its own language, that a client opened an invoice's public link. */
export function invoiceViewedEmail(ctx: InvoiceViewedContext): RenderedEmail {
  const lang = documentLanguage(ctx.locale);
  const L = VIEWED_TEXTS[lang];
  const values = { customer: ctx.customer_name || L.somebody, number: ctx.invoice_number };
  const subject = fill(L.subject, values);
  const sentence = fill(L.body, values);

  const html = emailDocument({
    lang,
    title: subject,
    preheader: sentence,
    header: inkvoiceHeader({ context: esc(ctx.company_name), mark: mark() }),
    body: [
      eyebrow(esc(L.kind)),
      heading(esc(L.heading)),
      paragraph(
        fill(esc(L.body), {
          customer: strong(esc(values.customer)),
          number: strong(esc(values.number)),
        }),
      ),
      button(esc(L.open), ctx.invoice_url),
      note(esc(L.reason), { space: 0 }),
    ].join(""),
  });

  const text = [
    L.heading,
    sentence,
    ctx.invoice_url ? `${L.open}: ${ctx.invoice_url}` : "",
    L.reason,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject, html, text };
}

/** Why an automatic charge went wrong, where the app itself knows the reason. */
export type AutoBillReason =
  | "no_saved_method"
  | "gateway_cannot_auto_bill"
  | "gateway_disabled"
  | "already_settled"
  | "not_recorded"
  | "mandate_revoked"
  | "debit_failed"
  | "debit_not_recorded";

/**
 * The email about an automatic charge that went wrong, with {number}, {reason},
 * {reference} and {error} to fill in. The reasons complete the sentence they
 * stand in, between brackets.
 */
const AUTO_BILL_TEXTS: Record<
  string,
  {
    kind: string;
    /** The card was not charged. */
    declined: { subject: string; heading: string; body: string };
    /** The customer got a payment link instead, or did not. */
    link_sent: string;
    link_failed: string;
    /** The card was charged, and the invoice does not show it. */
    unrecorded: { subject: string; heading: string; body: string; next: string };
    reasons: Record<AutoBillReason, string>;
    open: string;
    why: string;
  }
> = {
  en: {
    kind: "Auto-billing",
    declined: {
      subject: "Auto-billing failed for invoice {number}",
      heading: "Auto-billing failed",
      body: "The saved card for invoice {number} could not be charged ({reason}).",
    },
    link_sent: "The customer has been emailed a payment link.",
    link_failed:
      "The customer could NOT be emailed a payment link{error}, reach out to them directly.",
    unrecorded: {
      subject: "Auto-billing captured a payment that needs reconciliation, invoice {number}",
      heading: "Payment needs reconciliation",
      body: "The saved card for invoice {number} was charged ({reason}), but Inkvoice could not record the payment.",
      next: "Reconcile it at the payment provider manually, a refund may be required.",
    },
    reasons: {
      no_saved_method: "no saved payment method on file",
      gateway_cannot_auto_bill: "the saved payment gateway cannot auto-bill",
      gateway_disabled: "the payment gateway is disabled in Settings",
      already_settled:
        "refund required, reference {reference} charged after the invoice was already settled elsewhere",
      not_recorded: "charge captured but not recorded ({error}), reference {reference}",
      mandate_revoked: "the customer revoked their SEPA Direct Debit mandate",
      debit_failed: "the direct debit failed ({error})",
      debit_not_recorded: "debit collected but not recorded ({error}), reference {reference}",
    },
    open: "Open invoice",
    why: "You're receiving this because emails about failed automatic payments are on in your settings.",
  },
  tr: {
    kind: "Otomatik ödeme",
    declined: {
      subject: "{number} numaralı faturanın otomatik ödemesi başarısız oldu",
      heading: "Otomatik ödeme başarısız oldu",
      body: "{number} numaralı fatura için kayıtlı ödeme yönteminden tahsilat yapılamadı ({reason}).",
    },
    link_sent: "Müşteriye e-posta ile ödeme bağlantısı gönderildi.",
    link_failed:
      "Müşteriye ödeme bağlantısı GÖNDERİLEMEDİ{error}. Lütfen müşteriyle doğrudan iletişime geçin.",
    unrecorded: {
      subject: "{number} numaralı fatura: tahsil edilen ödeme faturaya kaydedilemedi",
      heading: "Ödemeyi kontrol etmeniz gerekiyor",
      body: "{number} numaralı fatura için kayıtlı ödeme yönteminden tahsilat yapıldı ({reason}), ancak Inkvoice ödemeyi kaydedemedi.",
      next: "Lütfen ödemeyi ödeme sağlayıcınızda kontrol edin. İade gerekebilir.",
    },
    reasons: {
      no_saved_method: "kayıtlı ödeme yöntemi yok",
      gateway_cannot_auto_bill: "kayıtlı ödeme sağlayıcısı otomatik tahsilatı desteklemiyor",
      gateway_disabled: "ödeme sağlayıcısı Ayarlar'da kapalı",
      already_settled:
        "iade gerekli, {reference} referanslı tahsilat fatura başka yoldan ödendikten sonra yapıldı",
      not_recorded: "tahsilat yapıldı ancak kaydedilmedi ({error}), referans {reference}",
      mandate_revoked: "müşteri SEPA otomatik ödeme yetkisini iptal etti",
      debit_failed: "banka hesabından tahsilat başarısız oldu ({error})",
      debit_not_recorded:
        "banka hesabından tahsilat yapıldı ancak kaydedilmedi ({error}), referans {reference}",
    },
    open: "Faturayı aç",
    why: "Bu e-postayı, ayarlarınızda başarısız otomatik ödemeler için e-posta bildirimi açık olduğu için alıyorsunuz.",
  },
  de: {
    kind: "Automatische Zahlung",
    declined: {
      subject: "Automatische Zahlung der Rechnung {number} fehlgeschlagen",
      heading: "Automatische Zahlung fehlgeschlagen",
      body: "Die Rechnung {number} konnte nicht über die gespeicherte Zahlungsart eingezogen werden ({reason}).",
    },
    link_sent: "Der Kunde hat per E-Mail einen Zahlungslink erhalten.",
    link_failed:
      "Dem Kunden konnte KEIN Zahlungslink per E-Mail geschickt werden{error}. Bitte wenden Sie sich direkt an ihn.",
    unrecorded: {
      subject: "Rechnung {number}: eingezogene Zahlung konnte nicht erfasst werden",
      heading: "Zahlung muss abgeglichen werden",
      body: "Die Rechnung {number} wurde über die gespeicherte Zahlungsart eingezogen ({reason}), aber Inkvoice konnte die Zahlung nicht erfassen.",
      next: "Bitte gleichen Sie die Zahlung bei Ihrem Zahlungsanbieter ab. Möglicherweise ist eine Rückerstattung nötig.",
    },
    reasons: {
      no_saved_method: "keine gespeicherte Zahlungsart vorhanden",
      gateway_cannot_auto_bill:
        "der gespeicherte Zahlungsanbieter unterstützt keine automatischen Zahlungen",
      gateway_disabled: "der Zahlungsanbieter ist in den Einstellungen ausgeschaltet",
      already_settled:
        "Rückerstattung nötig, Referenz {reference} wurde belastet, als die Rechnung schon auf anderem Weg bezahlt war",
      not_recorded: "Zahlung eingezogen, aber nicht erfasst ({error}), Referenz {reference}",
      mandate_revoked: "der Kunde hat sein SEPA-Lastschriftmandat widerrufen",
      debit_failed: "die Lastschrift ist fehlgeschlagen ({error})",
      debit_not_recorded:
        "Lastschrift eingezogen, aber nicht erfasst ({error}), Referenz {reference}",
    },
    open: "Rechnung öffnen",
    why: "Sie erhalten diese E-Mail, weil E-Mails zu fehlgeschlagenen automatischen Zahlungen in Ihren Einstellungen eingeschaltet sind.",
  },
  es: {
    kind: "Cobro automático",
    declined: {
      subject: "El cobro automático de la factura {number} ha fallado",
      heading: "Cobro automático fallido",
      body: "No se ha podido cobrar la factura {number} con la forma de pago guardada ({reason}).",
    },
    link_sent: "El cliente ha recibido por correo un enlace de pago.",
    link_failed:
      "NO se ha podido enviar al cliente un enlace de pago por correo{error}. Póngase en contacto con el cliente directamente.",
    unrecorded: {
      subject: "Factura {number}: un pago cobrado no se ha podido registrar",
      heading: "Hay que conciliar un pago",
      body: "Se ha cobrado la factura {number} con la forma de pago guardada ({reason}), pero Inkvoice no ha podido registrar el pago.",
      next: "Concilie el pago en su proveedor de pagos. Puede ser necesario un reembolso.",
    },
    reasons: {
      no_saved_method: "no hay ninguna forma de pago guardada",
      gateway_cannot_auto_bill: "la pasarela de pago guardada no admite cobros automáticos",
      gateway_disabled: "la pasarela de pago está desactivada en Configuración",
      already_settled:
        "reembolso necesario, la referencia {reference} se cobró cuando la factura ya estaba pagada por otra vía",
      not_recorded: "pago cobrado pero no registrado ({error}), referencia {reference}",
      mandate_revoked: "el cliente ha revocado su mandato de adeudo directo SEPA",
      debit_failed: "el adeudo directo ha fallado ({error})",
      debit_not_recorded: "adeudo cobrado pero no registrado ({error}), referencia {reference}",
    },
    open: "Abrir factura",
    why: "Recibe este correo porque los avisos sobre cobros automáticos fallidos están activados en su configuración.",
  },
  fr: {
    kind: "Prélèvement automatique",
    declined: {
      subject: "Échec du prélèvement automatique de la facture {number}",
      heading: "Échec du prélèvement automatique",
      body: "La facture {number} n'a pas pu être prélevée avec le moyen de paiement enregistré ({reason}).",
    },
    link_sent: "Un lien de paiement a été envoyé au client par e-mail.",
    link_failed:
      "Le lien de paiement n'a PAS pu être envoyé au client par e-mail{error}. Veuillez contacter le client directement.",
    unrecorded: {
      subject: "Facture {number} : un paiement encaissé n'a pas pu être enregistré",
      heading: "Un paiement est à rapprocher",
      body: "La facture {number} a été prélevée avec le moyen de paiement enregistré ({reason}), mais Inkvoice n'a pas pu enregistrer le paiement.",
      next: "Rapprochez ce paiement chez votre prestataire de paiement. Un remboursement peut être nécessaire.",
    },
    reasons: {
      no_saved_method: "aucun moyen de paiement enregistré",
      gateway_cannot_auto_bill:
        "le prestataire de paiement enregistré ne permet pas les prélèvements automatiques",
      gateway_disabled: "le prestataire de paiement est désactivé dans les paramètres",
      already_settled:
        "remboursement nécessaire, la référence {reference} a été débitée alors que la facture était déjà réglée par un autre moyen",
      not_recorded: "paiement encaissé mais non enregistré ({error}), référence {reference}",
      mandate_revoked: "le client a révoqué son mandat de prélèvement SEPA",
      debit_failed: "le prélèvement a échoué ({error})",
      debit_not_recorded:
        "prélèvement encaissé mais non enregistré ({error}), référence {reference}",
    },
    open: "Ouvrir la facture",
    why: "Vous recevez cet e-mail parce que les e-mails sur les échecs de prélèvement automatique sont activés dans vos paramètres.",
  },
};

/** The note above the invoice email of a customer whose SEPA mandate ended at their bank. */
const MANDATE_REVOKED_NOTES: Record<string, string> = {
  en: "Your SEPA Direct Debit mandate was cancelled at your bank, so this invoice could not be collected. Please pay it with the link below. To have future invoices collected automatically again, tick the box to save your payment details when you pay.",
  tr: "SEPA otomatik ödeme yetkiniz bankanızda iptal edildiği için bu fatura tahsil edilemedi. Lütfen aşağıdaki bağlantıdan ödeyin. Sonraki faturaların yeniden otomatik tahsil edilmesi için ödeme sırasında ödeme bilgilerinizi kaydetme kutusunu işaretleyin.",
  de: "Ihr SEPA-Lastschriftmandat wurde bei Ihrer Bank widerrufen, deshalb konnte diese Rechnung nicht eingezogen werden. Bitte bezahlen Sie sie über den Link unten. Damit künftige Rechnungen wieder automatisch eingezogen werden, setzen Sie beim Bezahlen das Häkchen zum Speichern Ihrer Zahlungsdaten.",
  es: "Su mandato de adeudo directo SEPA se canceló en su banco, por lo que no se ha podido cobrar esta factura. Páguela con el enlace de abajo. Para que las próximas facturas se cobren de nuevo automáticamente, marque la casilla para guardar sus datos de pago al pagar.",
  fr: "Votre mandat de prélèvement SEPA a été annulé auprès de votre banque, cette facture n'a donc pas pu être prélevée. Veuillez la régler avec le lien ci-dessous. Pour que les prochaines factures soient de nouveau prélevées automatiquement, cochez la case d'enregistrement de vos données de paiement lors du règlement.",
};

export function mandateRevokedNote(locale: string | null | undefined): string {
  return MANDATE_REVOKED_NOTES[documentLanguage(locale)];
}

/** What went wrong with an automatic charge: one of the app's own reasons, or the provider's code. */
export interface AutoBillProblem {
  reason: AutoBillReason | (string & {});
  /** The charge at the provider. */
  reference?: string;
  /** What the provider said, or why the payment could not be recorded. */
  error?: string;
}

/** The problem in words; a provider's code, such as "card_declined", stays as it is. */
export function autoBillReason(problem: AutoBillProblem, locale?: string | null): string {
  const { reasons } = AUTO_BILL_TEXTS[documentLanguage(locale)];
  const words = Object.hasOwn(reasons, problem.reason)
    ? reasons[problem.reason as AutoBillReason]
    : problem.reason;
  return fill(words, { reference: problem.reference ?? "", error: problem.error ?? "" });
}

interface AutoBillFailedContext {
  company_name: string;
  invoice_number: string;
  problem: AutoBillProblem;
  /**
   * Whether the customer got the payment link that takes the charge's place,
   * and if not, why. Left out when the card was charged and only the payment
   * could not be recorded.
   */
  link?: { emailed: boolean; error?: string };
  /** The invoice in the app, when the server knows its public address. */
  invoice_url?: string | null;
  /** The workspace's language. */
  locale?: string | null;
}

/** Tells the business, in its own language, that an automatic charge needs its attention. */
export function autoBillFailedEmail(ctx: AutoBillFailedContext): RenderedEmail {
  const lang = documentLanguage(ctx.locale);
  const L = AUTO_BILL_TEXTS[lang];
  const words = ctx.link ? L.declined : L.unrecorded;
  const values = { number: ctx.invoice_number, reason: autoBillReason(ctx.problem, lang) };
  const next = !ctx.link
    ? L.unrecorded.next
    : ctx.link.emailed
      ? L.link_sent
      : fill(L.link_failed, { error: ctx.link.error ? ` (${ctx.link.error})` : "" });
  const subject = fill(words.subject, values);
  const sentence = fill(words.body, values);

  const html = emailDocument({
    lang,
    title: subject,
    preheader: sentence,
    header: inkvoiceHeader({ context: esc(ctx.company_name), mark: mark() }),
    body: [
      eyebrow(esc(L.kind)),
      heading(esc(words.heading)),
      paragraph(
        fill(esc(words.body), {
          number: strong(esc(values.number)),
          reason: esc(values.reason),
        }),
      ),
      paragraph(esc(next)),
      button(esc(L.open), ctx.invoice_url),
      note(esc(L.why), { space: 0 }),
    ].join(""),
  });
  const text = [
    words.heading,
    `${sentence} ${next}`,
    ctx.invoice_url ? `${L.open}: ${ctx.invoice_url}` : "",
    L.why,
  ]
    .filter(Boolean)
    .join("\n\n");

  return { subject, html, text };
}

/** The welcome email of the customer portal, with {customer} and {from} to fill in. */
const PORTAL_TEXTS: Record<
  string,
  {
    subject: string;
    kind: string;
    welcome: string;
    intro: string;
    open: string;
    note: string;
    preheader: string;
    /** The plain-text part's own words, where they differ. */
    text?: { intro: string; open: string; note: string };
  }
> = {
  en: {
    subject: "Your invoice portal at {from}",
    kind: "Customer portal",
    welcome: "Welcome, {customer}",
    intro:
      "{from} has enabled a private portal where you can view all your invoices in one place, download copies, and message us if anything looks off.",
    open: "Open my portal",
    note: "Bookmark this link. It doesn't require a password and will remain valid as long as portal access is on.",
    preheader: "View all your invoices from {from} in one place.",
    text: {
      intro:
        "{from} has enabled a private portal where you can view all your invoices, download copies, and message us.",
      open: "Open your portal",
      note: "This link doesn't require a password and remains valid as long as portal access is on.",
    },
  },
  tr: {
    subject: "{from}: fatura portalınız hazır",
    kind: "Müşteri portalı",
    welcome: "Hoş geldiniz, {customer}",
    intro:
      "{from} sizin için özel bir portal açtı. Tüm faturalarınızı tek yerde görüntüleyebilir, kopyalarını indirebilir ve bir sorun görürseniz bize yazabilirsiniz.",
    open: "Portalı aç",
    note: "Bu bağlantıyı yer imlerinize ekleyin. Şifre istemez ve portal erişimi açık olduğu sürece geçerlidir.",
    preheader: "{from} faturalarınızın tamamı tek yerde.",
  },
  de: {
    subject: "Ihr Rechnungsportal bei {from}",
    kind: "Kundenportal",
    welcome: "Willkommen, {customer}",
    intro:
      "{from} hat für Sie ein persönliches Portal eingerichtet. Dort sehen Sie alle Ihre Rechnungen an einem Ort, laden Kopien herunter und schreiben uns, wenn etwas nicht stimmt.",
    open: "Portal öffnen",
    note: "Speichern Sie diesen Link als Lesezeichen. Er funktioniert ohne Passwort und bleibt gültig, solange der Portalzugang eingeschaltet ist.",
    preheader: "Alle Ihre Rechnungen von {from} an einem Ort.",
  },
  es: {
    subject: "Su portal de facturas en {from}",
    kind: "Portal del cliente",
    welcome: "Le damos la bienvenida, {customer}",
    intro:
      "{from} ha activado un portal privado para usted. En él puede ver todas sus facturas en un solo lugar, descargar copias y escribirnos si algo no es correcto.",
    open: "Abrir mi portal",
    note: "Guarde este enlace en sus marcadores. No requiere contraseña y será válido mientras el acceso al portal esté activado.",
    preheader: "Vea todas sus facturas de {from} en un solo lugar.",
  },
  fr: {
    subject: "Votre portail de factures chez {from}",
    kind: "Portail client",
    welcome: "Bienvenue, {customer}",
    intro:
      "{from} a activé un portail privé pour vous. Vous pouvez y consulter toutes vos factures au même endroit, en télécharger des copies et nous écrire si quelque chose ne va pas.",
    open: "Ouvrir mon portail",
    note: "Ajoutez ce lien à vos favoris. Il ne demande pas de mot de passe et reste valable tant que l'accès au portail est activé.",
    preheader: "Toutes vos factures au même endroit, chez {from}.",
  },
};

interface PortalWelcomeContext {
  company_name: string;
  customer_name: string;
  portal_url: string;
  /** The customer's or the workspace's language. */
  locale?: string | null;
}

export function portalWelcomeEmail(ctx: PortalWelcomeContext): RenderedEmail {
  const { from_name: from, footer } = businessFrame(ctx.company_name);
  const lang = documentLanguage(ctx.locale);
  const L = PORTAL_TEXTS[lang];
  const plain = L.text ?? L;
  const welcome = fill(L.welcome, { customer: ctx.customer_name });
  const subject = fill(L.subject, { from });

  const html = emailDocument({
    lang,
    title: subject,
    preheader: fill(L.preheader, { from }),
    header: businessHeader(esc(from)),
    body: [
      eyebrow(esc(L.kind)),
      heading(esc(welcome)),
      paragraph(esc(fill(L.intro, { from }))),
      button(esc(L.open), ctx.portal_url),
      note(esc(L.note), { space: 0 }),
    ].join(""),
    footer: businessFooter(footer),
  });

  const text = `${welcome}
${fill(plain.intro, { from })}

${plain.open}: ${ctx.portal_url}

${plain.note}
${footer ? `\n---\n${footer}` : ""}`.trim();

  return { subject, html, text };
}

/** The two emails about a message in the customer portal, with {from}, {customer} and {document} to fill in. */
const MESSAGE_TEXTS: Record<
  string,
  {
    /** What the message is about, as it stands inside a sentence. */
    document: { invoice: string; credit_note: string };
    to_customer: {
      subject: string;
      heading: string;
      greeting: string;
      intro: string;
      open: string;
      note: string;
    };
    to_business: { subject: string; heading: string; intro: string; open: string; reason: string };
  }
> = {
  en: {
    document: { invoice: "invoice {number}", credit_note: "credit note {number}" },
    to_customer: {
      subject: "Message from {from} about {document}",
      heading: "A message for you",
      greeting: "Hi {customer},",
      intro: "{from} wrote to you about {document}:",
      open: "Read and answer in the portal",
      note: "The link opens your customer portal with all your invoices, without a password, so please don't share the link or forward this email.",
    },
    to_business: {
      subject: "{customer} wrote about {document}",
      heading: "Message from a customer",
      intro: "{customer} wrote in the customer portal about {document}:",
      open: "Read and answer",
      reason:
        "Please answer on the invoice's page: the customer doesn't get replies to this email. You're receiving it because emails about customers' messages are on in your settings.",
    },
  },
  tr: {
    document: {
      invoice: "{number} numaralı fatura",
      credit_note: "{number} numaralı alacak dekontu",
    },
    to_customer: {
      subject: "{from}: {document} hakkında mesaj",
      heading: "Size bir mesaj var",
      greeting: "Merhaba {customer},",
      intro: "{from}, {document} hakkında size yazdı:",
      open: "Portalda oku ve yanıtla",
      note: "Bağlantı, tüm faturalarınızın bulunduğu müşteri portalınızı şifre istemeden açar. Bu yüzden lütfen bağlantıyı paylaşmayın ve bu e-postayı başkasına iletmeyin.",
    },
    to_business: {
      subject: "{customer}, {document} hakkında yazdı",
      heading: "Müşteriden mesaj",
      intro: "{customer}, müşteri portalında {document} hakkında yazdı:",
      open: "Oku ve yanıtla",
      reason:
        "Lütfen faturanın sayfasından yanıtlayın: bu e-postaya verilen yanıtlar müşteriye ulaşmaz. Bu e-postayı, ayarlarınızda müşteri mesajları için e-posta bildirimi açık olduğu için alıyorsunuz.",
    },
  },
  de: {
    document: { invoice: "Rechnung {number}", credit_note: "Rechnungskorrektur {number}" },
    to_customer: {
      subject: "Nachricht von {from} zu {document}",
      heading: "Eine Nachricht für Sie",
      greeting: "Hallo {customer},",
      intro: "{from} hat Ihnen zu {document} geschrieben:",
      open: "Im Portal lesen und antworten",
      note: "Der Link öffnet Ihr Kundenportal mit allen Ihren Rechnungen, ohne Passwort. Bitte geben Sie deshalb weder den Link noch diese E-Mail weiter.",
    },
    to_business: {
      subject: "{customer} hat zu {document} geschrieben",
      heading: "Nachricht von einem Kunden",
      intro: "{customer} hat im Kundenportal zu {document} geschrieben:",
      open: "Lesen und antworten",
      reason:
        "Bitte antworten Sie auf der Seite der Rechnung: Antworten auf diese E-Mail erreichen den Kunden nicht. Sie erhalten sie, weil E-Mails zu Nachrichten von Kunden in Ihren Einstellungen eingeschaltet sind.",
    },
  },
  es: {
    document: { invoice: "la factura {number}", credit_note: "la nota de crédito {number}" },
    to_customer: {
      subject: "Mensaje de {from} sobre {document}",
      heading: "Tiene un mensaje",
      greeting: "Hola, {customer}:",
      intro: "{from} le ha escrito sobre {document}:",
      open: "Leer y responder en el portal",
      note: "El enlace abre su portal del cliente, con todas sus facturas, sin contraseña. Por eso, no comparta el enlace ni reenvíe este correo.",
    },
    to_business: {
      subject: "{customer} ha escrito sobre {document}",
      heading: "Mensaje de un cliente",
      intro: "{customer} ha escrito en el portal del cliente sobre {document}:",
      open: "Leer y responder",
      reason:
        "Responda en la página de la factura: las respuestas a este correo no llegan al cliente. Lo recibe porque los avisos sobre mensajes de clientes están activados en su configuración.",
    },
  },
  fr: {
    document: { invoice: "la facture {number}", credit_note: "l'avoir {number}" },
    to_customer: {
      subject: "Message de {from} concernant {document}",
      heading: "Un message pour vous",
      greeting: "Bonjour {customer},",
      intro: "{from} vous a écrit au sujet de {document} :",
      open: "Lire et répondre sur le portail",
      note: "Ce lien ouvre votre portail client, avec toutes vos factures, sans mot de passe. Merci de ne transmettre ni ce lien ni cet e-mail.",
    },
    to_business: {
      subject: "{customer} a écrit concernant {document}",
      heading: "Message d'un client",
      intro: "{customer} a écrit sur le portail client au sujet de {document} :",
      open: "Lire et répondre",
      reason:
        "Merci de répondre sur la page de la facture : les réponses à cet e-mail ne parviennent pas au client. Vous le recevez parce que les e-mails sur les messages des clients sont activés dans vos paramètres.",
    },
  },
};

interface MessageContext {
  company_name: string;
  type: "invoice" | "credit_note";
  invoice_number: string;
  /** As it was typed. */
  message: string;
}

interface InvoiceMessageContext extends MessageContext {
  /** Null when the customer has no name. */
  customer_name: string | null;
  /** The portal, at the messages of this invoice. */
  portal_url: string;
  /** The invoice's, the customer's or the workspace's language. */
  locale?: string | null;
}

/** Tells a customer what the business wrote to them about an invoice. */
export function invoiceMessageEmail(ctx: InvoiceMessageContext): RenderedEmail {
  const { from_name: from, footer } = businessFrame(ctx.company_name);
  const lang = documentLanguage(ctx.locale);
  const L = MESSAGE_TEXTS[lang];
  const words = L.to_customer;
  const document = fill(L.document[ctx.type], { number: ctx.invoice_number });
  const subject = fill(words.subject, { from, document });
  const greeting = greet(words.greeting, ctx.customer_name, lang);
  const html = emailDocument({
    lang,
    title: subject,
    preheader: previewLine(ctx.message),
    header: businessHeader(esc(from)),
    body: [
      eyebrow(esc(ctx.invoice_number)),
      heading(esc(words.heading)),
      paragraph(esc(greeting)),
      paragraph(
        fill(esc(words.intro), { from: strong(esc(from)), document: strong(esc(document)) }),
      ),
      callout("info", escLines(ctx.message)),
      button(esc(words.open), ctx.portal_url),
      note(esc(words.note), { space: 0 }),
    ].join(""),
    footer: businessFooter(footer),
  });
  const text = [
    greeting,
    fill(words.intro, { from, document }),
    ctx.message,
    `${words.open}: ${ctx.portal_url}`,
    words.note,
    footer ? `---\n${footer}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}

interface CustomerMessageContext extends MessageContext {
  customer_name: string;
  /** The invoice in the app, when the server knows its public address. */
  invoice_url: string | null;
  /** The workspace's language. */
  locale?: string | null;
}

/** Tells the business, in its own language, what a customer wrote in the portal. */
export function customerMessageEmail(ctx: CustomerMessageContext): RenderedEmail {
  const lang = documentLanguage(ctx.locale);
  const L = MESSAGE_TEXTS[lang];
  const words = L.to_business;
  const document = fill(L.document[ctx.type], { number: ctx.invoice_number });
  const values = { customer: ctx.customer_name, document };
  const subject = fill(words.subject, values);
  const html = emailDocument({
    lang,
    title: subject,
    preheader: previewLine(ctx.message),
    header: inkvoiceHeader({ context: esc(ctx.company_name), mark: mark() }),
    body: [
      eyebrow(esc(ctx.invoice_number)),
      heading(esc(words.heading)),
      paragraph(
        fill(esc(words.intro), {
          customer: strong(esc(ctx.customer_name)),
          document: strong(esc(document)),
        }),
      ),
      callout("info", escLines(ctx.message)),
      button(esc(words.open), ctx.invoice_url),
      note(esc(words.reason), { space: 0 }),
    ].join(""),
  });
  const text = [
    fill(words.intro, values),
    ctx.message,
    ctx.invoice_url ? `${words.open}: ${ctx.invoice_url}` : "",
    words.reason,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}
