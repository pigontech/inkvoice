// What the first setup saves: everything that was answered, the country only
// when somebody saw it, and the region also for whoever skips it.

import { describe, expect, test } from "bun:test";
import { regionOf } from "@/i18n/region-presets";
import { missingTaxes, onboardingSettings, type TaxAnswers } from "@/lib/onboarding";

const FRESH = {
  company_name: "My Company",
  company_tax_id: "",
  company_country: "",
  currency: "USD",
  base_currency: "",
  default_notes: "",
};
const business = {
  company_name: "Tischlerei Krüger ",
  company_country: "DE",
  company_street: "Hauptstr. 5",
  company_postal_code: "50667",
  company_city: "Köln",
  company_state: "",
  company_tax_id: "DE123456789",
  company_tax_number: "",
};
const tax: TaxAnswers = { charges: "yes", note: "", exemptSetting: undefined };
const german = {
  currency: "EUR",
  base_currency: "EUR",
  locale: "de-DE",
  date_format: "DD.MM.YYYY",
  number_format: "1.000,00",
};
const answers = { business, countryChosen: false, tax, region: regionOf("DE", "de") };

describe("onboardingSettings", () => {
  test("skipping at once keeps the region and leaves the country as a question", () => {
    expect(onboardingSettings(FRESH, answers, 0)).toEqual({
      onboarding_completed: "true",
      ask_company_country: "true",
      ...german,
    });
  });

  test("a country that was picked is stored, one that is known isn't asked for", () => {
    const picked = onboardingSettings(FRESH, { ...answers, countryChosen: true }, 0);
    expect(picked.company_country).toBe("DE");
    expect(picked.ask_company_country).toBeUndefined();
    expect(picked.company_name).toBeUndefined();
    const known = onboardingSettings({ ...FRESH, company_country: "AT" }, answers, 0);
    expect(known.company_country).toBeUndefined();
    expect(known.ask_company_country).toBeUndefined();
  });

  test("the business step stores the country also when everything else is empty", () => {
    const empty = Object.fromEntries(Object.keys(business).map((key) => [key, ""]));
    const nothing = { ...empty, company_country: "DE" } as typeof business;
    expect(onboardingSettings(FRESH, { ...answers, business: nothing }, 1)).toEqual({
      onboarding_completed: "true",
      company_country: "DE",
      ...german,
    });
    // An address that was there and is taken out is gone; the name stays.
    const before = { ...FRESH, company_name: "Old name", company_city: "Bonn" };
    const update = onboardingSettings(before, { ...answers, business: nothing }, 1);
    expect(update.company_city).toBe("");
    expect(update.company_name).toBeUndefined();
  });

  test("the business step stores what was typed, without spaces at the ends", () => {
    expect(onboardingSettings(FRESH, answers, 4)).toEqual({
      onboarding_completed: "true",
      company_name: "Tischlerei Krüger",
      company_country: "DE",
      company_street: "Hauptstr. 5",
      company_postal_code: "50667",
      company_city: "Köln",
      company_tax_id: "DE123456789",
      ...german,
    });
  });

  test("no tax: the sentence and the country's own setting, but only from the tax step on", () => {
    const none = { ...tax, charges: "no" as const, note: " § 19 ", exemptSetting: "a_setting" };
    const update = onboardingSettings(FRESH, { ...answers, tax: none }, 2);
    expect(update).toMatchObject({ default_notes: "§ 19", a_setting: "true" });
    const early = onboardingSettings(FRESH, { ...answers, tax: none }, 1);
    expect("default_notes" in early || "a_setting" in early).toBe(false);
    // Notes that somebody wrote before are theirs.
    const written = { ...FRESH, default_notes: "Thanks!" };
    expect("default_notes" in onboardingSettings(written, { ...answers, tax: none }, 2)).toBe(
      false,
    );
    // An answer that was not given changes nothing.
    const open = { ...none, charges: "" as const };
    expect("default_notes" in onboardingSettings(FRESH, { ...answers, tax: open }, 4)).toBe(false);
  });

  test("a reporting currency chosen before stays", () => {
    const before = { ...FRESH, currency: "USD", base_currency: "TRY" };
    expect(onboardingSettings(before, answers, 0).base_currency).toBeUndefined();
  });
});

describe("missingTaxes", () => {
  test("a second try creates none twice", () => {
    const chosen = [
      { name: "USt.", rate: 19 },
      { name: "USt.", rate: 7 },
    ];
    expect(missingTaxes(chosen, [{ name: "No Tax", rate: 0 }])).toEqual(chosen);
    expect(missingTaxes(chosen, [{ name: "USt.", rate: 19 }])).toEqual([chosen[1]]);
  });
});
