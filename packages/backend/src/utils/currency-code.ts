/** The ISO code in a currency cell of an export: "EUR", "usd", "Euro - EUR". Null when there is none. */
export function currencyCode(raw: string | undefined): string | null {
  const words = (raw ?? "").toUpperCase().match(/[A-Z]+/g) ?? [];
  const known = Intl.supportedValuesOf("currency");
  return words.reverse().find((word) => known.includes(word)) ?? null;
}
