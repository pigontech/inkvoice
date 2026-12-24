import type { TFunction } from "@/i18n";

/** Quotes and pro forma invoices share their list, their pages and their form. */
export type QuoteKind = "quote" | "proforma";

export const isQuoteKind = (value: unknown): value is QuoteKind =>
  value === "quote" || value === "proforma";

/**
 * `t` for a text that names the document: "quotes.deleted" is "Quote deleted",
 * and for a pro forma invoice the text of the same name in "proforma".
 */
export function quoteWords(kind: QuoteKind, t: TFunction): TFunction {
  if (kind === "quote") return t;
  return (key, params) => t(`proforma.${key.slice(key.indexOf(".") + 1)}`, params);
}

/** The form of a new quote or pro forma invoice, or of a saved one. */
export function quoteFormPath(kind: QuoteKind, id?: string): string {
  return `/quotes/${id ? `${id}/edit` : "new"}${kind === "proforma" ? "?kind=proforma" : ""}`;
}
