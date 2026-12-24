import { missingFields } from "./custom-fields.service";
import { quoteDeliveryEmail } from "./email-templates";
import { documentPdfFileName, htmlToPdf, isPdfRendererConfigured } from "./html-pdf.service";
import { emailFormats, globalBcc, resolvePublicOrigin } from "./invoice-send.service";
import { renderQuoteHtml } from "./pdf.service";
import * as quoteService from "./quote.service";
import { getAllSettings } from "./settings.service";

type Quote = NonNullable<ReturnType<typeof quoteService.getQuote>>;

/** Sending publishes a draft or sent quote; others keep their link as it is. */
const PUBLISHES_ON_SEND = ["draft", "sent"];

/** The quote email, with the total and date written the way the customer reads them. */
export function quoteEmail(quote: Quote, publicUrl: string | null, message?: string) {
  const settings = getAllSettings();
  const { locale, money, date } = emailFormats(quote, settings);
  return quoteDeliveryEmail({
    kind: quote.kind,
    company_name: settings.company_name || "Inkvoice",
    customer_name: quote.customer?.name || null,
    quote_number: quote.quote_number,
    total: money(quote.total),
    currency: quote.currency,
    valid_until: quote.valid_until ? date(quote.valid_until) : null,
    public_url: publicUrl,
    custom_message: message,
    locale,
  });
}

/** The token a link to the quote can carry: none before it is published, its page answers 404. */
export function linkToken(quote: Pick<Quote, "is_published" | "share_token">): string | null {
  return quote.is_published ? quote.share_token : null;
}

/** The link a quote email carries, or null without a token or an address. */
export function quotePublicUrl(shareToken: string | null, requestOrigin?: string): string | null {
  const origin = resolvePublicOrigin(requestOrigin);
  return shareToken && origin ? `${origin}/public/quote/${shareToken}` : null;
}

/**
 * The email the send dialog starts from, as it would go out now. Nothing is
 * sent or published. A quote with no share token gets one, so the text shows
 * the link the email will carry.
 */
export function quoteEmailDraft(
  quoteId: string,
  requestOrigin?: string,
): {
  number: string;
  subject: string;
  body: string;
  pdf_file: { name: string } | null;
  global_bcc: string[];
  missing_fields: string[];
} | null {
  const quote = quoteService.getQuote(quoteId);
  if (!quote) return null;
  const token = PUBLISHES_ON_SEND.includes(quote.status)
    ? quoteService.ensureShareToken(quote.id)
    : linkToken(quote);
  const email = quoteEmail(quote, quotePublicUrl(token, requestOrigin));
  return {
    number: quote.quote_number,
    subject: email.subject,
    body: email.text,
    pdf_file: isPdfRendererConfigured() ? { name: documentPdfFileName(quote.quote_number) } : null,
    global_bcc: globalBcc(),
    missing_fields: missingFields("quote", quote.id),
  };
}

/** The quote as its template prints it, as an email attachment. Throws when it can't be made. */
export async function quotePdfAttachment(quote: Quote) {
  const html = renderQuoteHtml(quote.id);
  if (!html) throw new Error("No template to print the quote with");
  return {
    filename: documentPdfFileName(quote.quote_number),
    content: await htmlToPdf(html),
    contentType: "application/pdf",
  };
}
