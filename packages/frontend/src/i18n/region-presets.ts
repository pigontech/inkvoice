import { REGION_PRESETS as REGION_FORMATS } from "@/lib/region-presets";

// Country presets applied during the onboarding "Where are you based?" step.
// Only currency + locale + date_format are propagated to settings here (the
// number format comes with the locale, from the Settings regions). The
// optional `default_tax` is surfaced for a later step / tax setup; capturing
// it as data keeps the wizard simple while not losing the info.

export interface RegionPreset {
  country: string; // ISO 3166-1 alpha-2
  label: string; // Display name (translated in the wizard if desired)
  currency: string; // ISO 4217
  locale: string; // BCP-47
  date_format: string; // settings.date_format value, as Settings lists it
  default_tax?: { name: string; rate: number };
}

export const REGION_PRESETS: RegionPreset[] = [
  {
    country: "TR",
    label: "Türkiye",
    currency: "TRY",
    locale: "tr-TR",
    date_format: "DD.MM.YYYY",
    default_tax: { name: "KDV", rate: 20 },
  },
  {
    country: "US",
    label: "United States",
    currency: "USD",
    locale: "en-US",
    date_format: "MM/DD/YYYY",
  },
  {
    country: "GB",
    label: "United Kingdom",
    currency: "GBP",
    locale: "en-GB",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "VAT", rate: 20 },
  },
  {
    country: "DE",
    label: "Deutschland",
    currency: "EUR",
    locale: "de-DE",
    date_format: "DD.MM.YYYY",
    default_tax: { name: "USt", rate: 19 },
  },
  {
    country: "FR",
    label: "France",
    currency: "EUR",
    locale: "fr-FR",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "TVA", rate: 20 },
  },
  {
    country: "ES",
    label: "España",
    currency: "EUR",
    locale: "es-ES",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "IVA", rate: 21 },
  },
  {
    country: "IT",
    label: "Italia",
    currency: "EUR",
    locale: "it-IT",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "IVA", rate: 22 },
  },
  {
    country: "NL",
    label: "Nederland",
    currency: "EUR",
    locale: "nl-NL",
    date_format: "DD-MM-YYYY",
    default_tax: { name: "BTW", rate: 21 },
  },
  {
    country: "IE",
    label: "Ireland",
    currency: "EUR",
    locale: "en-IE",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "VAT", rate: 23 },
  },
  {
    country: "AU",
    label: "Australia",
    currency: "AUD",
    locale: "en-AU",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "GST", rate: 10 },
  },
  { country: "CA", label: "Canada", currency: "CAD", locale: "en-CA", date_format: "YYYY-MM-DD" },
  {
    country: "CH",
    label: "Schweiz",
    currency: "CHF",
    locale: "de-CH",
    date_format: "DD.MM.YYYY",
    default_tax: { name: "MWST", rate: 8.1 },
  },
  {
    country: "SE",
    label: "Sverige",
    currency: "SEK",
    locale: "sv-SE",
    date_format: "YYYY-MM-DD",
    default_tax: { name: "Moms", rate: 25 },
  },
  {
    country: "NO",
    label: "Norge",
    currency: "NOK",
    locale: "nb-NO",
    date_format: "DD.MM.YYYY",
    default_tax: { name: "MVA", rate: 25 },
  },
  {
    country: "IN",
    label: "India",
    currency: "INR",
    locale: "en-IN",
    date_format: "DD/MM/YYYY",
    default_tax: { name: "GST", rate: 18 },
  },
];

export function findPresetByCountry(country: string): RegionPreset | undefined {
  return REGION_PRESETS.find((p) => p.country === country.toUpperCase());
}

/** What a fresh install is seeded with. These are placeholders, not a choice. */
const SEEDED_REGION = {
  currency: "USD",
  locale: "en-US",
  date_format: "YYYY-MM-DD",
  number_format: "1,000.00",
} as const;

function changedBefore(
  settings: Record<string, string | undefined>,
  key: keyof typeof SEEDED_REGION,
): string | undefined {
  const value = settings[key];
  return value && value !== SEEDED_REGION[key] ? value : undefined;
}

/**
 * The region values the onboarding step starts with: a value changed before
 * onboarding is kept, and the country's preset fills in the rest.
 */
export function onboardingRegion(
  settings: Record<string, string | undefined>,
  preset: RegionPreset | undefined,
): { currency: string; locale: string; date_format: string } {
  return {
    currency: changedBefore(settings, "currency") || preset?.currency || "USD",
    locale: changedBefore(settings, "locale") || preset?.locale || "en-US",
    date_format: changedBefore(settings, "date_format") || preset?.date_format || "MM/DD/YYYY",
  };
}

/**
 * The number format onboarding saves with the region, as picking a region in
 * Settings does: none when one was changed before or the region has none.
 */
export function onboardingNumberFormat(
  settings: Record<string, string | undefined>,
  locale: string,
): string | undefined {
  if (changedBefore(settings, "number_format")) return undefined;
  return REGION_FORMATS[locale]?.number;
}

/**
 * Whether onboarding should set the reporting currency to the currency it
 * saves: yes unless a different reporting currency was chosen before.
 */
export function reportingFollowsCurrency(settings: Record<string, string | undefined>): boolean {
  return !settings.base_currency || settings.base_currency === settings.currency;
}

/** The country that the browser's language points to: "de-CH" is Switzerland. */
function countryOfLanguage(): string {
  const lang = (typeof navigator !== "undefined" ? navigator.language : "") || "";
  // Tags like "tr-TR", "de-DE", "en-US": take the region.
  const parts = lang.split("-");
  const region = parts[1]?.toUpperCase();
  if (region && REGION_PRESETS.some((p) => p.country === region)) return region;
  // No region: try to map the language to a likely country.
  const fallbacks: Record<string, string> = {
    tr: "TR",
    de: "DE",
    fr: "FR",
    es: "ES",
    it: "IT",
    nl: "NL",
    sv: "SE",
    nb: "NO",
    no: "NO",
    en: "US",
  };
  return fallbacks[parts[0]?.toLowerCase() ?? ""] ?? "US";
}

/** A country's time zones as the browser knows them, or none in one that doesn't. */
function timeZonesOf(country: string): string[] {
  try {
    // Older versions of Chrome and Safari have the list as a property.
    const locale = new Intl.Locale(`und-${country}`) as Intl.Locale & {
      getTimeZones?: () => string[] | undefined;
      timeZones?: string[];
    };
    return locale.getTimeZones?.() ?? locale.timeZones ?? [];
  } catch {
    return [];
  }
}

/**
 * Where the first setup starts from: the country whose time zone the browser
 * is in, as many people outside the US have a browser in US English. The
 * language decides when no country here has the zone, or several share it.
 */
export function detectDefaultCountry(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const inZone = REGION_PRESETS.map((p) => p.country).filter((c) => timeZonesOf(c).includes(zone));
  const fromLanguage = countryOfLanguage();
  return inZone.length === 0 || inZone.includes(fromLanguage) ? fromLanguage : inZone[0];
}
