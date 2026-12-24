import type { QuoteWithItems } from "../types/quote";
import { inBackground } from "../utils/background";
import { formatCurrency } from "../utils/currency";
import { logger } from "../utils/logger";
import { configuredPublicOrigin } from "../utils/public-origin";
import { logActivity } from "./activity.service";
import { isEmailConfigured, sendEmail } from "./email.service";
import { quoteAnsweredEmail } from "./email-templates";
import { BY_CLIENT, type PaidBy } from "./invoice-paid";
import { oneLine } from "./invoice-send.service";
import { dispatchEvent } from "./outgoing-webhooks.service";
import { chosenOptions } from "./quote-options";
import { getAllSettings } from "./settings.service";

/**
 * Tells the business that a quote was just accepted or rejected: the bell, the
 * `quote.accepted` and `quote.rejected` webhooks and, when the customer
 * answered (`BY_CLIENT`), an email. Call it only when the status has changed.
 * Webhooks and the email go out in the background.
 */
export function quoteAnswered(quote: QuoteWithItems, by: PaidBy): void {
  const answer = quote.status === "accepted" ? "accepted" : "rejected";
  const customer_name = quote.customer?.name ?? null;
  // Only for a quote with options: what was taken, which can be nothing.
  const taken = answer === "accepted" ? chosenOptions(quote) : null;
  const options = taken ? { chosen_options: taken } : {};
  logActivity({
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
  if (by === BY_CLIENT) inBackground(() => emailBusiness(quote, answer, taken));
}

/** Emails the company address about the customer's answer, unless that is turned off. */
async function emailBusiness(
  quote: QuoteWithItems,
  answer: "accepted" | "rejected",
  chosen_options: string[] | null,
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
    quote_url: origin ? `${origin}/quotes/${quote.id}` : null,
    locale,
  });
  const result = await sendEmail({ to, subject: oneLine(subject), html, text });
  if (!result.success) {
    logger.warn({ error: result.error, quoteId: quote.id }, "Quote answer email failed");
  }
}
