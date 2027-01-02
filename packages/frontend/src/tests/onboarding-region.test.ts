// The first setup starts from the detected country's region, unless a value was
// changed before, and keeps the reporting currency in step with the currency it
// saves.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  currencyOf,
  detectDefaultCountry,
  localeOf,
  onboardingRegion,
  regionOf,
  reportingFollowsCurrency,
} from "@/i18n/region-presets";
import { CURRENCIES } from "@/lib/constants";
import { COUNTRIES } from "@/lib/countries";

const SEEDED = {
  currency: "USD",
  base_currency: "USD",
  locale: "en-US",
  date_format: "YYYY-MM-DD",
};
const SETTINGS_DATE_FORMATS = [
  "YYYY-MM-DD",
  "DD.MM.YYYY",
  "DD/MM/YYYY",
  "DD-MM-YYYY",
  "MM/DD/YYYY",
];

describe("detectDefaultCountry", () => {
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const RealLocale = Intl.Locale;

  /** A browser in this time zone and language. */
  function browser(timeZone: string | undefined, language: string) {
    const options = { ...Intl.DateTimeFormat().resolvedOptions(), timeZone: timeZone as string };
    spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue(options);
    Object.defineProperty(globalThis, "navigator", { value: { language }, configurable: true });
  }

  /** What the browser answers when asked for the time zones of a country. */
  function countryZones(answer: (country: string) => object) {
    const Locale = function (this: object, tag: string) {
      return answer(tag.split("-")[1]);
    };
    Object.defineProperty(Intl, "Locale", { value: Locale, configurable: true, writable: true });
  }

  afterEach(() => {
    spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockRestore();
    Object.defineProperty(Intl, "Locale", {
      value: RealLocale,
      configurable: true,
      writable: true,
    });
    if (realNavigator) Object.defineProperty(globalThis, "navigator", realNavigator);
    else delete (globalThis as { navigator?: unknown }).navigator;
  });

  test("the time zone goes before the region of the language", () => {
    for (const [timeZone, language, country] of [
      ["Europe/Istanbul", "en-US", "TR"],
      ["Europe/Istanbul", "tr-TR", "TR"],
      ["Europe/Berlin", "en-GB", "DE"],
      ["Europe/Zurich", "de-DE", "CH"],
      ["Atlantic/Canary", "en-US", "ES"],
      ["Europe/London", "en-US", "GB"],
      ["America/Los_Angeles", "es-ES", "US"],
      ["America/Vancouver", "en-US", "CA"],
      ["Australia/Perth", "en-US", "AU"],
      ["Asia/Calcutta", "en-US", "IN"],
      ["Europe/Vienna", "de-DE", "AT"],
      ["America/Mexico_City", "es-419", "MX"],
      ["Asia/Dubai", "en-GB", "AE"],
      ["Asia/Hong_Kong", "en-US", "HK"],
    ]) {
      browser(timeZone, language);
      expect({ timeZone, language, country: detectDefaultCountry() }).toEqual({
        timeZone,
        language,
        country,
      });
    }
  });

  test("in a zone of no country the language decides", () => {
    for (const [timeZone, language, country] of [
      ["UTC", "de-AT", "AT"],
      ["UTC", "fr", "FR"],
      ["UTC", "ja-JP", "JP"],
      ["UTC", "es-419", "ES"],
      ["UTC", "en", "US"],
      [undefined, "tr", "TR"],
    ] as const) {
      browser(timeZone, language);
      expect({ timeZone, language, country: detectDefaultCountry() }).toEqual({
        timeZone,
        language,
        country,
      });
    }
  });

  test("the language picks among countries that share the zone", () => {
    countryZones((country) => ({
      getTimeZones: () => (["DE", "SE", "NO"].includes(country) ? ["Europe/Berlin"] : []),
    }));
    browser("Europe/Berlin", "nb-NO");
    expect(detectDefaultCountry()).toBe("NO");
    browser("Europe/Berlin", "en-US");
    expect(detectDefaultCountry()).toBe("DE");
  });

  test("without a language of the browser, that of the page decides", () => {
    browser("UTC", "");
    expect(detectDefaultCountry("de")).toBe("DE");
    expect(detectDefaultCountry()).toBe("US");
  });

  test("browsers with the list as a property, without one, or without Intl.Locale", () => {
    browser("Europe/Istanbul", "en-US");
    countryZones((country) => ({ timeZones: country === "TR" ? ["Europe/Istanbul"] : [] }));
    expect(detectDefaultCountry()).toBe("TR");
    countryZones(() => ({}));
    expect(detectDefaultCountry()).toBe("US");
    countryZones(() => {
      throw new RangeError("invalid language tag");
    });
    expect(detectDefaultCountry()).toBe("US");
  });
});

describe("regionOf", () => {
  test("the region of a country, in the reader's language where it has several", () => {
    for (const [country, language, locale] of [
      ["DE", "en", "de-DE"],
      ["TR", "en", "tr-TR"],
      ["MX", "en", "es-MX"],
      ["CH", "de", "de-CH"],
      ["CH", "fr", "fr-CH"],
      ["CH", "en", "de-CH"],
      ["BE", "en", "nl-BE"],
      ["BE", "fr", "fr-BE"],
      ["CA", "en", "en-CA"],
      ["IN", "tr", "en-IN"],
      // Not among the regions of Settings: the language of the reader.
      ["JP", "en", "en-JP"],
      ["AR", "es", "es-AR"],
    ]) {
      expect({ country, language, locale: localeOf(country, language) }).toEqual({
        country,
        language,
        locale,
      });
    }
  });

  test("the currency and the formats come with it", () => {
    expect(regionOf("DE", "de")).toEqual({
      currency: "EUR",
      locale: "de-DE",
      date_format: "DD.MM.YYYY",
      number_format: "1.000,00",
    });
    expect(regionOf("MX", "es")).toEqual({
      currency: "MXN",
      locale: "es-MX",
      date_format: "DD/MM/YYYY",
      number_format: "1,000.00",
    });
    // Settings can't write the apostrophe of a Swiss number.
    expect(regionOf("CH", "de").number_format).toBeUndefined();
  });

  test("every country gets a date format the Settings list offers", () => {
    const bad = COUNTRIES.filter(
      ({ code }) => !SETTINGS_DATE_FORMATS.includes(regionOf(code, "en").date_format),
    );
    expect(bad).toEqual([]);
  });

  test("every currency has its countries, and a country at most one currency", () => {
    const currencies = COUNTRIES.map(({ code }) => currencyOf(code)).filter(Boolean);
    const missing = CURRENCIES.filter((c) => !currencies.includes(c.code)).map((c) => c.code);
    expect(missing).toEqual([]);
    expect(currencyOf("BG")).toBe("EUR");
    expect(currencyOf("EG")).toBeUndefined();
  });
});

describe("onboardingRegion", () => {
  test("a fresh install starts from the country's region", () => {
    expect(onboardingRegion(SEEDED, regionOf("DE", "de"))).toEqual(regionOf("DE", "de"));
    expect(onboardingRegion({}, regionOf("US", "en"))).toEqual({
      currency: "USD",
      locale: "en-US",
      date_format: "MM/DD/YYYY",
      number_format: "1,000.00",
    });
  });

  test("keeps values changed before the setup", () => {
    const settings = {
      ...SEEDED,
      currency: "CHF",
      date_format: "DD/MM/YYYY",
      number_format: "1 000,00",
    };
    expect(onboardingRegion(settings, regionOf("DE", "de"))).toEqual({
      currency: "CHF",
      locale: "de-DE",
      date_format: "DD/MM/YYYY",
      number_format: "1 000,00",
    });
    const named = { ...SEEDED, date_format: "MMM D, YYYY" };
    expect(onboardingRegion(named, regionOf("DE", "de")).date_format).toBe("MMM D, YYYY");
    // The number format goes with a region changed before.
    expect(onboardingRegion({ ...SEEDED, locale: "fr-FR" }, regionOf("DE", "de"))).toMatchObject({
      locale: "fr-FR",
      number_format: "1 000,00",
    });
  });
});

describe("reportingFollowsCurrency", () => {
  test("follows when the reporting currency is unset or the same as the currency", () => {
    expect(reportingFollowsCurrency({ currency: "USD", base_currency: "" })).toBe(true);
    expect(reportingFollowsCurrency({ currency: "USD" })).toBe(true);
    expect(reportingFollowsCurrency(SEEDED)).toBe(true);
  });

  test("keeps a different reporting currency chosen before", () => {
    expect(reportingFollowsCurrency({ currency: "EUR", base_currency: "TRY" })).toBe(false);
  });
});
