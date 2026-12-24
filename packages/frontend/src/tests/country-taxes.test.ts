// The taxes the first setup offers for each country, and what a business that
// charges none says instead.

import { describe, expect, test } from "bun:test";
import en from "@/i18n/locales/en.json";
import { COUNTRIES } from "@/lib/countries";
import { exemptionNote, exemptionOf, taxesOf, taxIdOf } from "@/lib/country-taxes";
import { startTax } from "@/lib/onboarding";

describe("taxesOf", () => {
  test("names the tax in the language of the region", () => {
    expect(taxesOf("DE", "de-DE")).toEqual({ name: "USt.", rates: [19, 7] });
    expect(taxesOf("BE", "nl-BE")?.name).toBe("BTW");
    expect(taxesOf("BE", "fr-BE")?.name).toBe("TVA");
    expect(taxesOf("CH", "it-CH")?.name).toBe("IVA");
    // A language the country doesn't speak: its first one.
    expect(taxesOf("CH", "en-CH")?.name).toBe("MWST");
    expect(taxesOf("US", "en-US")).toBeNull();
  });

  test("every list starts with the highest rate, the standard one", () => {
    for (const { code } of COUNTRIES) {
      const rates = taxesOf(code, "en")?.rates ?? [];
      expect([code, rates]).toEqual([code, [...new Set(rates)].sort((a, b) => b - a)]);
      expect(rates.every((rate) => rate > 0 && rate < 30)).toBe(true);
    }
  });

  test("where one rate can't be right there is none to tick, and a text says why", () => {
    const texts = en.settings as Record<string, string>;
    const warned = [
      taxesOf("CA", "en-CA"),
      taxesOf("IN", "en-IN"),
      taxesOf("ES", "es-ES", "35001"),
    ];
    for (const taxes of warned) {
      expect(taxes?.rates).toEqual([]);
      expect(texts[taxes?.warning?.replace("settings.", "") ?? ""]).toBeTruthy();
    }
    for (const { code } of COUNTRIES) {
      const warning = taxesOf(code, "en")?.warning;
      if (warning) expect(texts[warning.replace("settings.", "")]).toBeTruthy();
    }
  });

  test("a few postal codes have rates of their own", () => {
    const rates = (country: string, code: string) => taxesOf(country, "en", code)?.rates;
    expect(rates("PT", "1100-148")).toEqual([23, 13, 6]);
    expect(rates("PT", "9000-012")).toEqual([22, 12, 4]);
    expect(rates("PT", "9500-150")).toEqual([16, 9, 4]);
    expect(rates("FR", "97400")).toEqual([8.5, 2.1]);
    expect(rates("FR", "97300")).toEqual([]);
    expect(rates("FR", "69003")).toEqual([20, 10, 5.5]);
    expect(rates("AT", "A-6991")).toEqual([19, 13, 10, 4.9]);
    expect(rates("DE", "D-78266")).toEqual([]);
    expect(rates("ES", "38001")).toEqual([]);
    expect(rates("ES", "28013")).toEqual([21, 10, 4]);
    // The same digits in another country mean nothing.
    expect(rates("DE", "35037")).toEqual([19, 7]);
  });

  test("a tax number has a name and an example wherever there is a list", () => {
    for (const { code } of COUNTRIES) {
      if (taxesOf(code, "en") && code !== "IL")
        expect([code, taxIdOf(code)?.example]).not.toEqual([code, undefined]);
    }
  });
});

describe("a business that charges no tax", () => {
  test("Germany's small business has a setting, another reason is a tax of 0%", () => {
    const setting = { setting: "einvoice_kleinunternehmer" };
    expect(exemptionOf("DE", exemptionNote("DE", "de-DE"))).toEqual(setting);
    for (const note of ["§19", "Kleinunternehmer, §\u00a019 Abs. 1 UStG"]) {
      expect(exemptionOf("DE", note)).toEqual(setting);
    }
    // Nobody is a small business for having emptied the field.
    expect(exemptionOf("DE", " ")).toEqual({});
    expect(exemptionOf("DE", "§ 190 AO").setting).toBeUndefined();
    expect(exemptionOf("DE", "Steuerfrei nach § 4 Nr. 14 UStG")).toEqual({
      tax: { name: "Steuerfrei nach § 4 Nr. 14 UStG", rate: 0, category_code: "E" },
    });
  });

  test("elsewhere in the EU the reason goes into an exempt tax", () => {
    for (const country of ["AT", "BE", "FR", "IT", "NL"]) {
      const note = exemptionNote(country, `fr-${country}`);
      // The whole sentence: a tax's name has room for 100 characters.
      expect(exemptionOf(country, note)).toEqual({
        tax: { name: note, rate: 0, category_code: "E" },
      });
    }
    expect(exemptionNote("BE", "fr-BE")).toContain("franchise");
    expect(exemptionOf("SE", " ")).toEqual({});
    expect(exemptionOf("SE", "x".repeat(150)).tax?.name).toHaveLength(100);
  });

  test("outside the EU nothing is created", () => {
    expect(exemptionNote("US", "en-US")).toBe("");
    expect(exemptionOf("GB", "Not registered for VAT")).toEqual({});
  });
});

describe("startTax", () => {
  const seeded = [
    { id: "a", name: "Umsatzsteuer 19% (Standard)", rate: 19, is_default: 1 },
    { id: "b", name: "Umsatzsteuer 0 %", rate: 0, is_default: 0 },
  ];

  test("new lines start with the first chosen tax", () => {
    expect(startTax([{ name: "Umsatzsteuer 0 %", rate: 0 }], seeded)).toBe("b");
    expect(startTax([{ name: "USt.", rate: 19 }], seeded)).toBeUndefined();
  });

  test("without a tax they never start with a rate that was there", () => {
    expect(startTax([], seeded)).toBe("b");
    expect(startTax([], seeded.slice(0, 1))).toBe("");
    const twoFree = [...seeded, { id: "c", name: "No Tax", rate: 0, is_default: 1 }];
    expect(startTax([], twoFree)).toBe("c");
  });
});
