import { getDb } from "../database/connection";
import { HttpError } from "./http-error";

/** The ISO code in a currency cell of an export: "EUR", "usd", "Euro - EUR". Null when there is none. */
export function currencyCode(raw: string | undefined): string | null {
  const words = (raw ?? "").toUpperCase().match(/[A-Z]+/g) ?? [];
  const known = Intl.supportedValuesOf("currency");
  return words.reverse().find((word) => known.includes(word)) ?? null;
}

/**
 * The currency of a request, in capitals. One that doesn't exist is refused,
 * unless the record already has it: an old record can still be saved.
 */
export function checkedCurrency<T extends string | null | undefined>(
  currency: T,
  stored?: string | null,
): T {
  if (!currency || currency === stored) return currency;
  const code = currency.trim().toUpperCase();
  if (Intl.supportedValuesOf("currency").includes(code)) return code as T;
  const message = `Unknown currency "${currency}". Use an ISO 4217 code such as EUR.`;
  throw new HttpError(400, message, { currency: [message] }, "UNKNOWN_CURRENCY", { currency });
}

/** The same for a request that changes a record, or adds one when there is no `id`. */
export function currencyFor<T extends string | null | undefined>(
  table: "invoices" | "quotes" | "expenses" | "recurring_expenses" | "customers",
  currency: T,
  id?: string,
): T {
  const row = id && getDb().query(`SELECT currency FROM ${table} WHERE id = ?`).get(id);
  return checkedCurrency(currency, row ? (row as { currency: string | null }).currency : null);
}
