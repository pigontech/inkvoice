/**
 * The regions the General settings offer, with the date and number formats
 * each one usually writes. Picking a region presets the two formats, which
 * stay editable. A format the options can't express is left out, so picking
 * that region keeps the current one (Swiss numbers use an apostrophe, Dutch
 * dates a hyphen).
 */
export const REGION_PRESETS: Record<string, { date?: string; number?: string }> = {
  "cs-CZ": { date: "DD.MM.YYYY", number: "1 000,00" },
  "da-DK": { date: "DD.MM.YYYY", number: "1.000,00" },
  "de-AT": { date: "DD.MM.YYYY", number: "1.000,00" },
  "de-CH": { date: "DD.MM.YYYY" },
  "de-DE": { date: "DD.MM.YYYY", number: "1.000,00" },
  "en-AU": { date: "DD/MM/YYYY", number: "1,000.00" },
  "en-CA": { date: "YYYY-MM-DD", number: "1,000.00" },
  "en-GB": { date: "DD/MM/YYYY", number: "1,000.00" },
  "en-IE": { date: "DD/MM/YYYY", number: "1,000.00" },
  "en-IN": { date: "DD/MM/YYYY", number: "1,000.00" },
  "en-US": { date: "MM/DD/YYYY", number: "1,000.00" },
  "es-ES": { date: "DD/MM/YYYY", number: "1.000,00" },
  "es-MX": { date: "DD/MM/YYYY", number: "1,000.00" },
  "fi-FI": { date: "DD.MM.YYYY", number: "1 000,00" },
  "fr-BE": { date: "DD/MM/YYYY", number: "1 000,00" },
  "fr-CA": { date: "YYYY-MM-DD", number: "1 000,00" },
  "fr-CH": { date: "DD.MM.YYYY" },
  "fr-FR": { date: "DD/MM/YYYY", number: "1 000,00" },
  "it-IT": { date: "DD/MM/YYYY", number: "1.000,00" },
  "nb-NO": { date: "DD.MM.YYYY", number: "1 000,00" },
  "nl-BE": { date: "DD/MM/YYYY", number: "1.000,00" },
  "nl-NL": { number: "1.000,00" },
  "pl-PL": { date: "DD.MM.YYYY", number: "1 000,00" },
  "pt-BR": { date: "DD/MM/YYYY", number: "1.000,00" },
  "pt-PT": { date: "DD/MM/YYYY", number: "1 000,00" },
  "sv-SE": { date: "YYYY-MM-DD", number: "1 000,00" },
  "tr-TR": { date: "DD.MM.YYYY", number: "1.000,00" },
};

/** The regions as options, named in `language` and sorted; `current` is kept even if unlisted. */
export function regionOptions(
  language: string,
  current?: string,
): { code: string; name: string }[] {
  const codes = new Set(Object.keys(REGION_PRESETS));
  if (current) codes.add(current);
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([language], { type: "language" });
  } catch {
    names = null;
  }
  const nameOf = (code: string) => {
    try {
      return names?.of(code) || code;
    } catch {
      return code;
    }
  };
  return [...codes]
    .map((code) => ({ code, name: nameOf(code) }))
    .sort((a, b) => a.name.localeCompare(b.name, language));
}
