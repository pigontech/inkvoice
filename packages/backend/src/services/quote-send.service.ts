import { formatCurrency } from "../utils/currency";
import { formatDateStr } from "../utils/date";
import { parseAddressList } from "../utils/email-address";
import { quoteDeliveryEmail } from "./email-templates";
import { documentPdfFileName, htmlToPdf, isPdfRendererConfigured } from "./html-pdf.service";
import { resolvePublicOrigin } from "./invoice-send.service";
import { renderQuoteHtml } from "./pdf.service";
import * as quoteService from "./quote.service";
import { getAllSettings } from "./settings.service";

type Quote = NonNullable<ReturnType<typeof quoteService.getQuote>>;

/** Sending publishes a draft or sent quote; others keep their link as it is. */
const PUBLISHES_ON_SEND = ["draft", "sent"];

/** The quote email, with the total and date written the way the customer reads them. */
export function quoteEmail(quote: Quote, publicUrl: string | null, message?: string) {
  const settings = getAllSettings();
  const localeOverride = quote.locale || quote.customer?.language || undefined;
  return quoteDeliveryEmail({
    company_name: settings.company_name || "Inkvoice",
    customer_name: quote.customer?.name || "Customer",
    quote_number: quote.quote_number,
    total: formatCurrency(
      quote.total,
      quote.currency,
      settings.number_format || undefined,
      localeOverride,
    ),
    currency: quote.currency,
    valid_until: quote.valid_until
      ? formatDateStr(quote.valid_until, settings.date_format || undefined, localeOverride)
      : null,
    public_url: publicUrl,
    custom_message: message,
  });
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
} | null {
  const quote = quoteService.getQuote(quoteId);
  if (!quote) return null;
  const token = PUBLISHES_ON_SEND.includes(quote.status)
    ? quoteService.ensureShareToken(quote.id)
    : quote.share_token;
  const email = quoteEmail(quote, quotePublicUrl(token, requestOrigin));
  return {
    number: quote.quote_number,
    subject: email.subject,
    body: email.text,
    pdf_file: isPdfRendererConfigured() ? { name: documentPdfFileName(quote.quote_number) } : null,
    global_bcc: parseAddressList(getAllSettings().email_bcc ?? "") ?? [],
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
