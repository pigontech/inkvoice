import type { QuoteWithItems } from "../types/quote";
import { inBackground } from "../utils/background";
import { formatCurrency } from "../utils/currency";
import { todayIso } from "../utils/date";
import { parseAddressList } from "../utils/email-address";
import { isCounted } from "../utils/line-kinds";
import { logger } from "../utils/logger";
import { configuredPublicOrigin } from "../utils/public-origin";
import { addToActivity, logActivity } from "./activity.service";
import { plainText } from "./document-text";
import { isEmailConfigured, sendEmail } from "./email.service";
import { quoteAnsweredEmail, quoteConfirmationEmail } from "./email-templates";
import { isPdfRendererConfigured } from "./html-pdf.service";
import { BY_CLIENT, type PaidBy } from "./invoice-paid";
import { bccForSend, emailFormats, oneLine } from "./invoice-send.service";
import { dispatchEvent } from "./outgoing-webhooks.service";
import { buildQuoteContext } from "./pdf.service";
import { chosenOptions } from "./quote-options";
import { linkToken, quotePdfAttachment, quotePublicUrl } from "./quote-send.service";
import { getAllSettings } from "./settings.service";

/**
 * Tells the business that a quote was just accepted or rejected: the bell, the
 * `quote.accepted` and `quote.rejected` webhooks and, when the customer
 * answered (`BY_CLIENT`), an email. A customer who accepted gets one too, which
 * confirms what they accepted. Call it only when the status has changed.
 * Webhooks and the emails go out in the background.
 */
export function quoteAnswered(quote: QuoteWithItems, by: PaidBy): void {
  const answer = quote.status === "accepted" ? "accepted" : "rejected";
  const customer_name = quote.customer?.name ?? null;
  // Only for a quote with options: what was taken, which can be nothing.
  const taken = answer === "accepted" ? chosenOptions(quote) : null;
  const options = taken ? { chosen_options: taken } : {};
  const entry = logActivity({
    user_id: by.id,
    user_name: by.name,
    action: answer,
    resource_type: "quote",
    resource_id: quote.id,
    metadata: { quote_number: quote.quote_number, customer_name, ...options },
  });
  inBackground(() =>
    dispatchEvent(`quote.${answer}`, {
      quote_id: quote.id,
      quote_number: quote.quote_number,
      total: quote.total,
      currency: quote.currency,
      customer_name,
      ...options,
    }),
  );
  if (by !== BY_CLIENT) return;
  inBackground(async () => {
    const unconfirmed = answer === "accepted" && !(await confirmToCustomer(quote));
    if (unconfirmed) addToActivity(entry, { unconfirmed: true });
    await emailBusiness(quote, answer, taken, unconfirmed);
  });
}

/**
 * Emails the customer what they just accepted: the lines, the options they
 * chose and the total with tax, and the quote as a PDF when there is a
 * renderer. It goes to the people the quote was sent to, else to the
 * customer's main address. Gives false when nothing went out, so that the
 * business hears of it.
 */
async function confirmToCustomer(quote: QuoteWithItems): Promise<boolean> {
  try {
    const sentTo = parseAddressList(quote.sent_to ?? "") ?? [];
    const [to, ...cc] = sentTo.length
      ? sentTo
      : (parseAddressList(quote.customer?.email ?? "") ?? []);
    const printed = buildQuoteContext(quote.id);
    if (!to || !printed || !(await isEmailConfigured())) return false;

    const settings = getAllSettings();
    const { locale, date, number, money } = emailFormats(quote, settings);
    const lines = quote.items.flatMap((item, i) => {
      const line = printed.lines[i];
      if (!isCounted(item) || !("line_total" in line)) return [];
      const amount = [number(item.quantity), line.unit].filter(Boolean).join(" ");
      const text = plainText(item.description, !!quote.markdown).trim();
      return {
        is_optional: !!item.is_optional,
        text: item.quantity === 1 ? text : `${text}\n${amount}`,
        value: line.formatted_line_total,
      };
    });
    const hasOptions = quote.items.some((item) => item.is_optional);
    const attachments = isPdfRendererConfigured()
      ? await quotePdfAttachment(quote).then(
          (pdf) => [pdf],
          (err) => {
            logger.warn({ err, quoteId: quote.id }, "The accepted quote could not be printed");
            return [];
          },
        )
      : [];
    const { subject, html, text } = quoteConfirmationEmail({
      company_name: settings.company_name || "Inkvoice",
      customer_name: quote.customer?.name || null,
      quote_number: quote.quote_number,
      date: date(todayIso()),
      lines: lines.filter((line) => !line.is_optional),
      options: hasOptions ? lines.filter((line) => line.is_optional) : null,
      rows: [
        ...(quote.discount_amount
          ? [[printed.labels.discount, money(-quote.discount_amount)] as [string, string]]
          : []),
        ...printed.tax_summary.map((tax): [string, string] => [tax.label, tax.formatted_amount]),
      ],
      total: money(quote.total),
      attached: attachments.length > 0,
      public_url: quotePublicUrl(linkToken(quote)),
      locale,
    });
    const result = await sendEmail({
      to,
      cc,
      bcc: bccForSend(),
      subject: oneLine(subject),
      html,
      text,
      attachments,
    });
    if (!result.success) throw new Error(result.error || "Email could not be delivered");
    return true;
  } catch (err) {
    logger.warn({ err, quoteId: quote.id }, "The confirmation of an accepted quote failed");
    return false;
  }
}

/** Emails the company address about the customer's answer, unless that is turned off. */
async function emailBusiness(
  quote: QuoteWithItems,
  answer: "accepted" | "rejected",
  chosen_options: string[] | null,
  unconfirmed: boolean,
): Promise<void> {
  const settings = getAllSettings();
  const to = settings.company_email;
  if (settings.notify_on_quote_answer === "false" || !to) return;
  if (!(await isEmailConfigured())) return;

  const numberFormat = settings.number_format || undefined;
  const locale = settings.locale || undefined;
  // From the server's own address: this request comes from the customer.
  const origin = configuredPublicOrigin();
  const { subject, html, text } = quoteAnsweredEmail({
    answer,
    company_name: settings.company_name || "Inkvoice",
    quote_number: quote.quote_number,
    customer_name: quote.customer?.name ?? "",
    total: formatCurrency(
      quote.total,
      quote.currency,
      numberFormat,
      numberFormat ? undefined : locale,
    ),
    chosen_options,
    unconfirmed,
    quote_url: origin ? `${origin}/quotes/${quote.id}` : null,
    locale,
  });
  const result = await sendEmail({ to, subject: oneLine(subject), html, text });
  if (!result.success) {
    logger.warn({ error: result.error, quoteId: quote.id }, "Quote answer email failed");
  }
}
