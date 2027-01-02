import { formatCurrency, formatNumber } from "../utils/currency";
import { formatDateStr } from "../utils/date";
import { parseAddressList } from "../utils/email-address";
import { generateInvoiceNumber, isDraftNumber } from "../utils/invoice-number";
import { logger } from "../utils/logger";
import { configuredPublicOrigin } from "../utils/public-origin";
import { missingFields } from "./custom-fields.service";
import { offerLine } from "./discount-offer";
import { documentLanguage } from "./document-words";
import { checkEinvoice, emitEinvoice } from "./einvoice.service";
import { isEmailConfigured, type OutgoingEmail, sendEmail } from "./email.service";
import {
  creditNoteDeliveryEmail,
  invoiceDeliveryEmail,
  plainTextEmailHtml,
} from "./email-templates";
import { documentPdfFileName, htmlToPdf, isPdfRendererConfigured } from "./html-pdf.service";
import * as invoiceService from "./invoice.service";
import { getAttachmentContent, listCustomerFiles } from "./invoice-attachment.service";
import { dispatchEvent } from "./outgoing-webhooks.service";
import { renderInvoiceHtml } from "./pdf.service";
import { getAllSettings } from "./settings.service";

export interface SendInvoiceOptions {
  /** Left out, the email goes to the invoice's `recipients`: the first as To, the others as CC. */
  to?: string;
  /** Copy recipients, already checked (see `readCc`). */
  cc?: string[];
  /** Hidden copy recipients, already checked (see `readBcc`). */
  bcc?: string[];
  subject?: string;
  /** A note the bundled template puts above the greeting. */
  message?: string;
  /**
   * The whole plain-text body, as edited in the send dialog. It takes the
   * template's place, and `message` is left out.
   */
  body?: string;
  /**
   * The invoice number the send dialog showed: a draft's expected number. If
   * sending assigns another, the edited subject and body get the real one.
   */
  previewNumber?: string;
  from?: string;
  replyTo?: string;
  attachEinvoice?: boolean;
  /**
   * Scheduled sends (recurring, auto-bill): leave out an e-invoice that has
   * errors instead of attaching it. Manual sends warn in the send dialog.
   */
  skipInvalidEinvoice?: boolean;
  /**
   * Attach the invoice as a PDF, made by the renderer PDF_RENDERER_URL names.
   * Left out, it goes along unless the ZUGFeRD PDF already does, and a renderer
   * failure only drops it. Asked for with true, a failure stops the send.
   */
  attachPdf?: boolean;
  /**
   * The invoice's files to send along, by id. Left out, every file for the
   * customer goes; an internal one never does, not even when it is named.
   */
  attachmentIds?: string[];
  /** Request origin when there is one. The scheduler has no request. */
  origin?: string;
}

export type SendInvoiceResult =
  | { success: true }
  | {
      success: false;
      error: string;
      status: 400 | 404 | 502;
      code?: "PDF_RENDER_FAILED" | "ATTACHMENT_NOT_FOUND";
    };

/**
 * The global BCC list from Settings > Email (`email_bcc`). Saving checks it, so
 * a part that is no address came in another way: only that part is left out.
 */
export function globalBcc(): string[] {
  const parts = (getAllSettings().email_bcc ?? "").split(/[\s,;]+/);
  return parts.flatMap((part) => parseAddressList(part) ?? []);
}

/** The BCC list a send asks for, plus the global one, without repeats. */
export function bccForSend(requested: string[] = []): string[] | undefined {
  const merged = parseAddressList([...requested, ...globalBcc()].join(",")) ?? requested;
  return merged.length ? merged : undefined;
}

/**
 * Public origin for share links. A live request's origin wins, otherwise fall
 * back to PUBLIC_BASE_URL so scheduler-sent mail still carries a payment link.
 */
export function resolvePublicOrigin(requestOrigin?: string): string {
  if (requestOrigin) return requestOrigin;
  return configuredPublicOrigin();
}

/**
 * Whether the delivery email should carry the e-invoice attachment. Settings
 * are stored as strings, so a disabled module is the truthy string "false".
 */
export function shouldAttachEinvoice(
  settings: Record<string, string>,
  opts: Pick<SendInvoiceOptions, "attachEinvoice">,
): boolean {
  return opts.attachEinvoice !== false && settings.einvoice_enabled === "true";
}

/** The name an e-invoice file goes out under. */
export function einvoiceFileName(invoiceNumber: string, format: string, pdf: boolean): string {
  return pdf ? `${invoiceNumber}-zugferd.pdf` : `${invoiceNumber}-${format}.xml`;
}

/** A subject as one line: a line break can't start another header. */
export function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/** Replace `from` with `to` where it stands alone, not inside a longer number or word. */
function replaceNumber(text: string, from: string, to: string): string {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "g"), to);
}

/**
 * How an email about a document writes its amounts and dates, and the language
 * it is in: the document's, else the customer's, else the workspace's. Without
 * a language of their own, amounts follow the workspace's number format.
 */
export function emailFormats(
  doc: { currency: string; locale?: string | null; customer?: { language?: string | null } | null },
  settings: Record<string, string>,
) {
  const own = doc.locale || doc.customer?.language || undefined;
  const locale = own || settings.locale || undefined;
  const numberFormat = settings.number_format || undefined;
  const numbers = own || (numberFormat ? undefined : locale);
  return {
    locale,
    money: (amount: number) => formatCurrency(amount, doc.currency, numberFormat, numbers),
    number: (value: number) => formatNumber(value, numberFormat, numbers),
    date: (day: string) =>
      formatDateStr(day, settings.date_format || undefined, locale, documentLanguage(locale)),
  };
}

type Invoice = NonNullable<ReturnType<typeof invoiceService.getInvoice>>;

function deliveryEmail(
  invoice: Invoice,
  number: string,
  publicUrl: string | null,
  settings: Record<string, string>,
  message?: string,
) {
  const formats = emailFormats(invoice, settings);
  const { locale, money, date } = formats;
  const shared = {
    company_name: settings.company_name || "Inkvoice",
    customer_name: invoice.customer?.name || null,
    total: money(invoice.total),
    currency: invoice.currency,
    public_url: publicUrl,
    custom_message: message,
    locale,
  };
  if (invoice.type === "credit_note") {
    const corrected = invoiceService.correctedInvoice(invoice.reference_invoice_id);
    const from = corrected?.issue_date ? ` (${date(corrected.issue_date)})` : "";
    return creditNoteDeliveryEmail({
      ...shared,
      credit_note_number: number,
      corrected_invoice: corrected && `${corrected.number}${from}`,
    });
  }
  return invoiceDeliveryEmail({
    ...shared,
    invoice_number: number,
    due_date: invoice.due_date ? date(invoice.due_date) : null,
    early_payment_offer: offerLine(invoice.id, locale, formats),
    paid: invoice.status === "paid",
  });
}

export interface InvoiceEmailDraft {
  /** The number the email shows: for a draft, the number sending will give it. */
  number: string;
  subject: string;
  /** The plain-text body. */
  body: string;
  /** The e-invoice file the email attaches unless the sender leaves it out. */
  einvoice_file: { name: string; type: "pdf" | "xml" } | null;
  /** The invoice as a PDF, when a renderer is set up; null when the email can't carry one. */
  pdf_file: { name: string } | null;
  /** The invoice's files for the customer. All go along unless the send names some. */
  files: { id: string; name: string; size: number }[];
  /** The global BCC setting the send will add; empty when none is set. */
  global_bcc: string[];
  /** The labels of required custom fields that are still empty. */
  missing_fields: string[];
}

/**
 * The email the send dialog starts from, as it would go out now. Nothing is
 * sent or published. An invoice with no share token gets one, so the text
 * shows the link the email will carry.
 */
export function invoiceEmailDraft(
  invoiceId: string,
  requestOrigin?: string,
): InvoiceEmailDraft | null {
  const invoice = invoiceService.getInvoice(invoiceId);
  if (!invoice || invoice.deleted_at) return null;
  const settings = getAllSettings();

  const number = isDraftNumber(invoice.invoice_number)
    ? generateInvoiceNumber(invoice.customer?.name ?? null)
    : invoice.invoice_number;
  // Sending publishes a draft or a shareable invoice; others keep what they have.
  const publishes =
    invoice.status === "draft" || invoiceService.SHAREABLE_STATUSES.includes(invoice.status);
  const token = publishes ? invoiceService.ensureShareToken(invoice.id) : invoice.share_token;
  const origin = resolvePublicOrigin(requestOrigin);
  const publicUrl = token && origin ? `${origin}/public/invoice/${token}` : null;
  const email = deliveryEmail(invoice, number, publicUrl, settings);

  let einvoiceFile: InvoiceEmailDraft["einvoice_file"] = null;
  if (shouldAttachEinvoice(settings, {})) {
    try {
      const check = checkEinvoice(invoice.id);
      if (check.file) {
        einvoiceFile = {
          name: einvoiceFileName(number, check.format, check.file === "pdf"),
          type: check.file,
        };
      }
    } catch {
      // No file to name: the send itself logs why emission fails.
    }
  }

  return {
    number,
    subject: email.subject,
    body: email.text,
    einvoice_file: einvoiceFile,
    pdf_file: isPdfRendererConfigured() ? { name: documentPdfFileName(number) } : null,
    files: listCustomerFiles(invoice.id).map(({ id, file_name, size }) => ({
      id,
      name: file_name,
      size,
    })),
    global_bcc: globalBcc(),
    missing_fields: missingFields("invoice", invoice.id),
  };
}

export async function sendInvoiceEmail(
  invoiceId: string,
  opts: SendInvoiceOptions = {},
): Promise<SendInvoiceResult> {
  if (!(await isEmailConfigured())) {
    return { success: false, error: "Email is not configured", status: 400 };
  }

  const invoice = invoiceService.getInvoice(invoiceId);
  if (!invoice || invoice.deleted_at) {
    return { success: false, error: "Invoice not found", status: 404 };
  }

  const [to, ...others] = opts.to ? [opts.to] : invoice.recipients;
  if (!to) return { success: false, error: "No recipient email address", status: 400 };

  // Checked before anything changes: a draft gets its number below.
  const files = listCustomerFiles(invoice.id);
  if (opts.attachmentIds?.some((id) => !files.some((file) => file.id === id))) {
    return {
      success: false,
      error: "A chosen file is not one of the invoice's files for the customer",
      status: 400,
      code: "ATTACHMENT_NOT_FOUND",
    };
  }

  const finalised = invoiceService.finaliseForSending(invoice.id) ?? invoice;
  const number = finalised.invoice_number;
  // The dialog showed a draft's expected number; if another invoice took it
  // meanwhile, text typed around it gets the number this one really has.
  const withNumber = (text: string) =>
    isDraftNumber(invoice.invoice_number) && opts.previewNumber && opts.previewNumber !== number
      ? replaceNumber(text, opts.previewNumber, number)
      : text;

  const settings = getAllSettings();
  const origin = resolvePublicOrigin(opts.origin);
  if (!origin) {
    // Neither a live request origin nor PUBLIC_BASE_URL is available, so this
    // email will ship with no link to view or pay the invoice. This is the
    // normal shape for scheduler-sent mail (no request to read an origin
    // from) on a stock install that never set PUBLIC_BASE_URL, so warn rather
    // than silently mailing a dead end.
    logger.warn(
      { invoiceId: finalised.id },
      "PUBLIC_BASE_URL is not set, this email has no link to view or pay the invoice. Set PUBLIC_BASE_URL so scheduler-sent mail can include one.",
    );
  }
  const publicUrl =
    finalised.share_token && origin ? `${origin}/public/invoice/${finalised.share_token}` : null;

  const email = deliveryEmail(finalised, number, publicUrl, settings, opts.message);
  const subject = oneLine(opts.subject || "");
  const body = opts.body?.trim() ? withNumber(opts.body.trim()) : null;

  const brought = await invoiceAttachments(finalised.id, number, settings, opts);
  if (!brought) {
    return {
      success: false,
      error: "The invoice PDF could not be made",
      status: 502,
      code: "PDF_RENDER_FAILED",
    };
  }

  const result = await sendEmail({
    to,
    cc: [...new Set([...others, ...(opts.cc ?? [])])],
    bcc: bccForSend(opts.bcc),
    subject: subject ? withNumber(subject) : email.subject,
    html: body ? plainTextEmailHtml(body, email.lang) : email.html,
    text: body ?? email.text,
    from: opts.from?.trim() || undefined,
    replyTo: opts.replyTo?.trim() || undefined,
    attachments: brought.attachments,
  });

  if (!result.success) {
    const msg = result.error || "Email could not be delivered";
    const lower = msg.toLowerCase();
    const status =
      msg === "SMTP is not configured" || lower.includes("recipient") || lower.includes("address")
        ? 400
        : 502;
    return { success: false, error: msg, status };
  }

  void dispatchEvent("invoice.sent", {
    invoice_id: finalised.id,
    invoice_number: number,
    customer_name: (finalised as { customer_name?: string }).customer_name ?? null,
  });
  return { success: true };
}

/** What an email that brings the invoice carries. */
export interface InvoiceAttachments {
  attachments: NonNullable<OutgoingEmail["attachments"]>;
  /** Whether the invoice itself is among them, as a PDF or an e-invoice. */
  withInvoice: boolean;
}

/** `name`, or "name (2)" and so on when another attachment of the email has it. */
function uniqueName(name: string, taken: string[]): string {
  const used = new Set(taken.map((other) => other.toLowerCase()));
  const dot = name.lastIndexOf(".");
  let unique = name;
  for (let n = 2; used.has(unique.toLowerCase()); n++) {
    unique = `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
  }
  return unique;
}

/**
 * The files an email brings the invoice in: the PDF when a renderer is set up,
 * the e-invoice when the workspace uses them, and after them the invoice's
 * files for the customer. Null when a PDF asked for with `attachPdf` could not
 * be made; any other failure only leaves a file out.
 */
export async function invoiceAttachments(
  invoiceId: string,
  number: string,
  settings: Record<string, string>,
  opts: Pick<
    SendInvoiceOptions,
    "attachEinvoice" | "skipInvalidEinvoice" | "attachPdf" | "attachmentIds"
  >,
): Promise<InvoiceAttachments | null> {
  // Read before the waits below, so that the email has what was there to choose.
  const files = listCustomerFiles(invoiceId)
    .filter((file) => opts.attachmentIds?.includes(file.id) ?? true)
    .flatMap((file) => getAttachmentContent(invoiceId, file.id, { forCustomer: true }) ?? []);

  // E-invoice delivery: attach the ZUGFeRD hybrid PDF (or XRechnung XML) when
  // the workspace uses e-invoicing. Errors must not block the plain email.
  const attachments: NonNullable<OutgoingEmail["attachments"]> = [];
  const wantEinvoice = shouldAttachEinvoice(settings, opts);
  if (wantEinvoice) {
    try {
      const errors = opts.skipInvalidEinvoice
        ? checkEinvoice(invoiceId).issues.filter((i) => i.severity === "error")
        : [];
      if (errors.length > 0) {
        logger.warn(
          { invoiceId, issues: errors.map((i) => i.code) },
          "E-invoice left out of a scheduled email because it has errors. Fix them and send the invoice again.",
        );
      } else {
        const emitted = await emitEinvoice(invoiceId);
        if (emitted.pdf) {
          attachments.push({
            filename: einvoiceFileName(number, emitted.format, true),
            content: emitted.pdf,
            contentType: "application/pdf",
          });
        } else {
          attachments.push({
            filename: einvoiceFileName(number, emitted.format, false),
            content: Buffer.from(emitted.xml, "utf-8"),
            contentType: "application/xml",
          });
        }
      }
    } catch (err: any) {
      logger.warn(`E-invoice emission failed for invoice ${invoiceId}: ${err.message}`);
    }
  }

  // The invoice as its template prints it. By default it goes along unless
  // the ZUGFeRD PDF already does, since that one is a PDF of the invoice too.
  const wantPdf = opts.attachPdf ?? !attachments.some((a) => a.contentType === "application/pdf");
  if (wantPdf && isPdfRendererConfigured()) {
    try {
      const html = renderInvoiceHtml(invoiceId);
      if (!html) throw new Error("No template to print the invoice with");
      attachments.unshift({
        filename: documentPdfFileName(number),
        content: await htmlToPdf(html),
        contentType: "application/pdf",
      });
    } catch (err) {
      logger.warn({ err, invoiceId }, "The invoice PDF could not be made");
      if (opts.attachPdf) return null;
    }
  }

  const withInvoice = attachments.length > 0;
  for (const file of files) {
    attachments.push({
      filename: uniqueName(
        file.file_name,
        attachments.map((attachment) => attachment.filename),
      ),
      content: file.content,
      contentType: file.content_type,
    });
  }
  return { attachments, withInvoice };
}
