import { CURRENCIES } from "@/lib/constants";
import { COUNTRIES } from "@/lib/countries";
import { REGION_PRESETS as REGION_FORMATS } from "@/lib/region-presets";

// What the first setup proposes for a country: its currency, and the region
// with its date and number formats.

/** The countries that pay in each currency the app offers; any other keeps the current one. */
const CURRENCY_COUNTRIES: Record<string, string> = {
  AED: "AE",
  ARS: "AR",
  AUD: "AU KI NR TV",
  BRL: "BR",
  CAD: "CA",
  CHF: "CH LI",
  CLP: "CL",
  CNY: "CN",
  COP: "CO",
  CZK: "CZ",
  DKK: "DK FO GL",
  EUR: "AD AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA",
  GBP: "GB GG IM JE",
  HKD: "HK",
  HUF: "HU",
  IDR: "ID",
  ILS: "IL PS",
  INR: "IN",
  ISK: "IS",
  JPY: "JP",
  KRW: "KR",
  MXN: "MX",
  MYR: "MY",
  NOK: "NO",
  NZD: "NZ",
  PHP: "PH",
  PLN: "PL",
  RON: "RO",
  RUB: "RU",
  SAR: "SA",
  SEK: "SE",
  SGD: "SG",
  THB: "TH",
  TRY: "TR",
  TWD: "TW",
  USD: "EC FM GU MH PA PR PW SV TL US VG VI",
  VND: "VN",
  ZAR: "ZA",
};

/** The currency a country pays in, when it is one the app offers. */
export function currencyOf(country: string): string | undefined {
  return CURRENCIES.find((c) => CURRENCY_COUNTRIES[c.code]?.split(" ").includes(country))?.code;
}

/** The language most people speak in a country, as far as the browser knows. */
function mainLanguage(country: string): string {
  try {
    return new Intl.Locale(`und-${country}`).maximize().language;
  } catch {
    return "";
  }
}

/**
 * The region of a country for somebody who reads `language`: one that Settings
 * lists, in that language where the country has several, else that language
 * with the country, such as "en-JP".
 */
export function localeOf(country: string, language: string): string {
  const listed = Object.keys(REGION_FORMATS).filter((locale) => locale.endsWith(`-${country}`));
  const spoken = (wanted: string) => listed.find((locale) => locale === `${wanted}-${country}`);
  return spoken(language) ?? spoken(mainLanguage(country)) ?? listed[0] ?? `${language}-${country}`;
}

/** How a country writes dates and numbers, in the formats Settings offers. */
function formatsOf(country: string): { date?: string; number?: string } {
  const locale = `${mainLanguage(country) || "en"}-${country}-u-ca-gregory-nu-latn`;
  try {
    const date = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: "UTC",
    }).format(Date.UTC(2033, 10, 22));
    const pattern = date
      .replace(/[^\d./-]/g, "")
      .replace(/\.$/, "")
      .replace("2033", "YYYY")
      .replace("11", "MM")
      .replace("22", "DD");
    const [thousands, decimals] = new Intl.NumberFormat(locale)
      .format(1234567.8)
      .replace(/\d/g, "")
      .replace(/\s/g, " ")
      .match(/^(.)\1(.)$/)
      ?.slice(1) ?? ["", ""];
    const number = `1${thousands}000${decimals}00`;
    return {
      date: Object.values(REGION_FORMATS).some((f) => f.date === pattern) ? pattern : undefined,
      number: Object.values(REGION_FORMATS).some((f) => f.number === number) ? number : undefined,
    };
  } catch {
    return {};
  }
}

export interface Region {
  currency: string;
  /** BCP-47, the "Region" of Settings. */
  locale: string;
  date_format: string;
  /** Missing where Settings can't write it, such as the apostrophe in Switzerland. */
  number_format?: string;
}

/** The region of a business in this country whose owner reads `language`. */
export function regionOf(country: string, language: string): Region {
  const locale = localeOf(country, language);
  const formats = REGION_FORMATS[locale] ?? formatsOf(country);
  return {
    currency: currencyOf(country) ?? SEEDED_REGION.currency,
    locale,
    date_format: formats.date ?? SEEDED_REGION.date_format,
    number_format: formats.number,
  };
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
 * The region the first setup starts with: a value changed before it is kept,
 * and the country's own fill in the rest.
 */
export function onboardingRegion(
  settings: Record<string, string | undefined>,
  region: Region,
): Region {
  const locale = changedBefore(settings, "locale") ?? region.locale;
  return {
    currency: changedBefore(settings, "currency") ?? region.currency,
    locale,
    date_format: changedBefore(settings, "date_format") ?? region.date_format,
    number_format:
      changedBefore(settings, "number_format") ??
      (locale === region.locale ? region.number_format : REGION_FORMATS[locale]?.number),
  };
}

/**
 * Whether onboarding should set the reporting currency to the currency it
 * saves: yes unless a different reporting currency was chosen before.
 */
export function reportingFollowsCurrency(settings: Record<string, string | undefined>): boolean {
  return !settings.base_currency || settings.base_currency === settings.currency;
}

/** The country the browser's language points to: "de-CH" is Switzerland, "de" is Germany. */
function countryOfLanguage(language: string): string {
  const tag = (typeof navigator !== "undefined" ? navigator.language : "") || "";
  const region = tag.split("-").pop()?.toUpperCase();
  if (COUNTRIES.some((c) => c.code === region) && tag.includes("-")) return region as string;
  const own = tag.split("-")[0].toLowerCase() || language;
  for (const spoken of [own, language]) {
    try {
      const likely = new Intl.Locale(spoken).maximize().region;
      if (COUNTRIES.some((c) => c.code === likely)) return likely as string;
    } catch {
      // Not a language, or a browser without the list.
    }
  }
  return "US";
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
 * language decides when no country has the zone, or several share it.
 */
export function detectDefaultCountry(language = "en"): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const inZone = COUNTRIES.map((c) => c.code).filter((c) => timeZonesOf(c).includes(zone));
  const fromLanguage = countryOfLanguage(language);
  return inZone.length === 0 || inZone.includes(fromLanguage) ? fromLanguage : inZone[0];
}
