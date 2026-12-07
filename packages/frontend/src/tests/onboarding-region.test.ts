// The onboarding step starts from the detected country's preset, unless a
// value was changed before, and keeps the reporting currency in step with the
// currency it saves.

import { describe, expect, test } from "bun:test";
import {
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
