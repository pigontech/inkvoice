import { useTranslation } from "@/i18n";

/** Writes a count the way the language groups digits, such as 1,234 or 1.234. */
export function useFormatCount(): (count: number) => string {
  const { language } = useTranslation();
  return (count) => new Intl.NumberFormat(language).format(count);
}

/**
 * Picks the `_one` or `_other` form of a counted string, such as
 * `invoices.invoice_count_one`, and fills in the number. The language decides
 * which form a number takes: French counts 0 as singular, so testing for 1
 * would get it wrong.
 */
export function usePlural(): (
  key: string,
  count: number,
  params?: Record<string, string | number>,
) => string {
  const { t, language } = useTranslation();
  const formatCount = useFormatCount();
  return (key, count, params) => {
    const form = new Intl.PluralRules(language).select(count) === "one" ? "one" : "other";
    return t(`${key}_${form}`, { ...params, count: formatCount(count) });
  };
}
