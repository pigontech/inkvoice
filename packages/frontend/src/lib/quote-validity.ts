/** How long a quote can be valid at a click, in days from its issue date. */
export const QUOTE_VALIDITY_DAYS = [14, 30, 60, 90] as const;

/**
 * The days a new quote is valid by default, from the stored setting: whole
 * days from 1 to 365, else null (no end date).
 */
export function defaultQuoteValidityDays(setting: string | undefined): number | null {
  if (!setting || !/^\d{1,3}$/.test(setting)) return null;
  const days = Number(setting);
  return days >= 1 && days <= 365 ? days : null;
}
