import crypto from "node:crypto";
import type { QuoteWithItems } from "../types/quote";
import { round2 } from "../utils/currency";
import { HttpError } from "../utils/http-error";
import { isCounted, isItem } from "../utils/line-kinds";
import { plainText } from "./document-text";
import { entryLines, priceLines } from "./invoice.service";
import { documentTaxSummary } from "./line-taxes";

/**
 * Optional lines of a quote: the customer takes those they want when they
 * accept it, or the business does in their name. Until then none is chosen, so
 * the total is that of the other lines. An invoice has the chosen ones only.
 */

type QuoteLine = QuoteWithItems["items"][number];

/** Whether a quote can still be accepted, as far as its status goes. */
export const isOpenQuote = (quote: { status: string }) => ["draft", "sent"].includes(quote.status);

/**
 * priceLines for a quote. An option nobody chose is priced on its own, without
 * the document's discount, and left out of the totals.
 */
export function priceQuoteLines(
  items: (Parameters<typeof priceLines>[0][number] & Parameters<typeof isCounted>[0])[],
  taxes: Parameters<typeof priceLines>[1],
  data: Parameters<typeof priceLines>[2],
): ReturnType<typeof priceLines> {
  const isLeftOut = items.map((item) => isItem(item) && !isCounted(item));
  if (!isLeftOut.includes(true)) return priceLines(items, taxes, data);

  const inTotal = <T>(_: T, i: number) => !isLeftOut[i];
  const priced = priceLines(items.filter(inTotal), taxes.filter(inTotal), data);
  const counted = [...priced.lines];
  const lines = items.map((item, i) =>
    isLeftOut[i]
      ? priceLines([item], [taxes[i]], { prices_include_tax: data.prices_include_tax }).lines[0]
      : counted.shift()!,
  );
  return { ...priced, lines };
}

/** The quote as it is with exactly these options, at the rates its lines have. Nothing is stored. */
export function withOptions(quote: QuoteWithItems, optionIds: Iterable<string>): QuoteWithItems {
  const chosen = new Set(optionIds);
  const inclusive = !!quote.prices_include_tax;
  const selected = quote.items.map((item) => ({
    ...item,
    is_selected: Number(!!item.is_optional && chosen.has(item.id)),
  }));
  const entered = entryLines(selected, inclusive).map((line, i) => ({
    ...line,
    is_optional: selected[i].is_optional,
    is_selected: selected[i].is_selected,
  }));
  const taxes = quote.items.map((item) => ({
    rate: item.tax_rate,
    parts:
      item.taxes.length > 1
        ? item.taxes.map((tax) => ({
            tax_id: tax.tax_id ?? "",
            name: tax.tax_name ?? "",
            category_code: "",
            rate: tax.tax_rate,
          }))
        : null,
  }));
  const { totals, lines } = priceQuoteLines(entered, taxes, {
    discount_type: quote.discount_type,
    discount_value: quote.discount_value,
    prices_include_tax: inclusive,
  });
  const items = selected.map((item, i) => ({
    ...item,
    line_total: lines[i].line_total,
    tax_amount: lines[i].tax_amount,
    taxes: item.taxes.map((tax, k) => ({ ...tax, tax_amount: lines[i].tax_amounts[k] ?? 0 })),
  }));
  return {
    ...quote,
    ...totals,
    items,
    tax_summary: documentTaxSummary(items.filter(isCounted), totals.discount_amount),
  };
}

const optionIds = (quote: QuoteWithItems) =>
  quote.items.filter((item) => item.is_optional).map((item) => item.id);

/** Whether a quote is only options, and none of them is chosen: there is nothing to accept or invoice. */
export const isWithoutChoice = (quote: QuoteWithItems) =>
  optionIds(quote).length > 0 && !quote.items.some(isCounted);

/** Whether a quote is open and has options, of which somebody still has to say which are taken. */
export const needsChoice = (quote: QuoteWithItems | null) =>
  !!quote && isOpenQuote(quote) && optionIds(quote).length > 0;

/** What a quote comes to with every option, or null when there is nothing (more) to choose. */
export function totalWithOptions(quote: QuoteWithItems): number | null {
  const ids = optionIds(quote);
  return ids.length > 0 && isOpenQuote(quote) ? withOptions(quote, ids).total : null;
}

/**
 * Stands for the lines of a quote as somebody saw them. Saving a quote gives
 * its lines new ids, whatever was changed.
 */
export function quoteVersion(quote: QuoteWithItems): string {
  const ids = quote.items.map((item) => item.id).join();
  return crypto.createHash("sha256").update(ids).digest("hex").slice(0, 16);
}

/** The options for the page the customer chooses on, each with what it adds to the total. */
export function quoteOptions(quote: QuoteWithItems) {
  const without = withOptions(quote, []).total;
  return quote.items
    .filter((item) => item.is_optional)
    .map((item) => ({
      id: item.id,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      adds: round2(withOptions(quote, [item.id]).total - without),
    }));
}

/** What was chosen when a quote was accepted. A client that knows no options sends nothing. */
export interface QuoteChoice {
  option_ids?: string[];
  /** The `version` of the quote the options were chosen on. */
  version?: string;
}

/** The quote with what was chosen so far. Refuses what it no longer has or never had. */
export function withChoice(quote: QuoteWithItems, choice: QuoteChoice): QuoteWithItems {
  if (choice.version && choice.version !== quoteVersion(quote)) {
    throw new HttpError(
      409,
      "This quote has changed. Reload it to see what it is now.",
      undefined,
      "QUOTE_CHANGED",
    );
  }
  const options = optionIds(quote);
  const chosen = choice.option_ids ?? [];
  if (chosen.some((id) => !options.includes(id))) {
    throw new HttpError(
      400,
      "One of the lines is not an option of this quote",
      { option_ids: ["Not an option of this quote"] },
      "QUOTE_OPTION_UNKNOWN",
    );
  }
  return options.length > 0 ? withOptions(quote, chosen) : quote;
}

/** Whether an accepted quote was accepted as it was seen, with exactly these options. */
export function isChoiceOf(quote: QuoteWithItems, { option_ids, version }: QuoteChoice): boolean {
  if (version && version !== quoteVersion(quote)) return false;
  const taken = quote.items.filter((item) => item.is_selected).map((item) => item.id);
  const chosen = new Set(option_ids ?? []);
  return chosen.size === taken.length && taken.every((id) => chosen.has(id));
}

/** The same for good: a quote that is only options needs one of them. */
export function chooseOptions(quote: QuoteWithItems, choice: QuoteChoice): QuoteWithItems {
  const accepted = withChoice(quote, choice);
  if (isWithoutChoice(accepted)) {
    throw new HttpError(
      400,
      "Choose at least one option",
      { option_ids: ["Choose at least one option"] },
      "QUOTE_OPTION_REQUIRED",
    );
  }
  return accepted;
}

/**
 * What was taken of an accepted quote: the first line of each option, in the
 * order of the quote. Null when it had none to choose from.
 */
export function chosenOptions(quote: QuoteWithItems): string[] | null {
  const options = quote.items.filter((item) => item.is_optional);
  if (options.length === 0) return null;
  return options
    .filter((item) => item.is_selected)
    .map((item) => plainText(item.description, !!quote.markdown).trim().split("\n")[0]);
}

/**
 * The lines an invoice gets from a quote: all but the options nobody chose. A
 * section that had only such options goes with its heading, its texts and its
 * subtotal.
 */
export function linesToInvoice(quote: QuoteWithItems): QuoteLine[] {
  const sections: QuoteLine[][] = [[]];
  for (const item of quote.items) {
    if (item.kind === "heading") sections.push([]);
    sections[sections.length - 1].push(item);
    if (item.kind === "subtotal") sections.push([]);
  }
  const isGone = (section: QuoteLine[]) =>
    section.some((item) => item.is_optional) && !section.some(isCounted);
  return sections
    .filter((section) => !isGone(section))
    .flat()
    .filter((item) => !isItem(item) || isCounted(item));
}
