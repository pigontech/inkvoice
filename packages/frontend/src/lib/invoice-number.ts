import type { TFunction } from "@/i18n";

const DRAFT_PREFIX = "DRAFT-";

export function isDraftNumber(invoiceNumber: string): boolean {
  return invoiceNumber.startsWith(DRAFT_PREFIX);
}

/**
 * An invoice number as screens write it. A draft carries a placeholder number
 * ("DRAFT-9dc4c9") until it is sent; its prefix is written in the interface
 * language.
 */
export function invoiceNumberLabel(invoiceNumber: string, t: TFunction): string {
  return isDraftNumber(invoiceNumber)
    ? `${t("invoices.draft_number_prefix")}-${invoiceNumber.slice(DRAFT_PREFIX.length)}`
    : invoiceNumber;
}
