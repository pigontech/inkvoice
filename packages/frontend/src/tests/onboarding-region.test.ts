// The onboarding step starts from the detected country's preset, unless a
// value was changed before, and keeps the reporting currency in step with the
// currency it saves.

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
  detectDefaultCountry,
  findPresetByCountry,
  onboardingNumberFormat,
  onboardingRegion,
  REGION_PRESETS,
  reportingFollowsCurrency,
} from "@/i18n/region-presets";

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
    ]) {
      browser(timeZone, language);
      expect({ timeZone, language, country: detectDefaultCountry() }).toEqual({
        timeZone,
        language,
        country,
      });
    }
  });

  test("in a zone of no country here the language decides", () => {
    for (const [timeZone, language, country] of [
      ["Europe/Vienna", "de-AT", "DE"],
      ["Asia/Dubai", "en-GB", "GB"],
      ["UTC", "fr", "FR"],
      ["UTC", "ja-JP", "US"],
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

describe("onboardingRegion", () => {
  test("a fresh install starts from the country's preset", () => {
    expect(onboardingRegion(SEEDED, findPresetByCountry("DE"))).toEqual({
      currency: "EUR",
      locale: "de-DE",
      date_format: "DD.MM.YYYY",
    });
  });

  test("keeps values changed before onboarding", () => {
    const settings = { ...SEEDED, currency: "CHF", date_format: "DD/MM/YYYY" };
    expect(onboardingRegion(settings, findPresetByCountry("DE"))).toEqual({
      currency: "CHF",
      locale: "de-DE",
      date_format: "DD/MM/YYYY",
    });
  });

  test("falls back to US formats without settings or a preset", () => {
    expect(onboardingRegion({}, undefined)).toEqual({
      currency: "USD",
      locale: "en-US",
      date_format: "MM/DD/YYYY",
    });
  });

  test("every preset uses a date format the Settings list offers", () => {
    for (const preset of REGION_PRESETS) {
      expect({
        country: preset.country,
        ok: SETTINGS_DATE_FORMATS.includes(preset.date_format),
      }).toEqual({ country: preset.country, ok: true });
    }
  });
});

describe("onboardingNumberFormat", () => {
  test("a fresh install takes the region's number format", () => {
    expect(onboardingNumberFormat({ number_format: "1,000.00" }, "de-DE")).toBe("1.000,00");
    expect(onboardingNumberFormat({}, "fr-FR")).toBe("1 000,00");
  });

  test("keeps a number format changed before, and skips regions without one", () => {
    expect(onboardingNumberFormat({ number_format: "1 000,00" }, "de-DE")).toBeUndefined();
    expect(onboardingNumberFormat({}, "de-CH")).toBeUndefined();
  });

  test("every preset's region has a number format, except where Settings can't write it", () => {
    const missing = REGION_PRESETS.filter((p) => !onboardingNumberFormat({}, p.locale)).map(
      (p) => p.locale,
    );
    expect(missing).toEqual(["de-CH"]);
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
