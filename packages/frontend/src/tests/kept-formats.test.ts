// A form with many lines writes hundreds of amounts for each letter typed, so a
// number format is built once and kept.

import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  decimalMark,
  formatCurrency,
  formatNumber,
  setAmountLocale,
  setDisplayFormats,
} from "@/lib/utils";

const RealNumberFormat = Intl.NumberFormat;
let built: string[] = [];

beforeEach(() => {
  built = [];
  Intl.NumberFormat = class extends RealNumberFormat {
    constructor(locale?: string, options: Intl.NumberFormatOptions = {}) {
      super(locale, options);
      built.push(`${locale} ${options.currency ?? ""}`.trim());
    }
  } as typeof Intl.NumberFormat;
});

afterEach(() => {
  Intl.NumberFormat = RealNumberFormat;
  setDisplayFormats(null);
  setAmountLocale(null);
});

// The formats stay for the whole run, so each test takes a locale of its own.
test("the same locale and options build one format", () => {
  setAmountLocale("da-DK");
  expect(formatCurrency(1234.5, "DKK")).toBe("1.234,50\u00a0kr.");
  expect(formatCurrency(2, "DKK")).toBe("2,00\u00a0kr.");
  expect(built).toEqual(["da-DK DKK"]);
});

test("another currency, another locale or other options build their own", () => {
  setAmountLocale("nl-NL");
  expect(formatCurrency(1234.5, "EUR")).toBe("€\u00a01.234,50");
  expect(formatCurrency(1234.5, "USD")).toBe("US$\u00a01.234,50");
  expect(formatCurrency(1234.5, "EUR", undefined, { maximumFractionDigits: 0 })).toBe(
    "€\u00a01.235",
  );
  setAmountLocale("sv-SE");
  expect(formatCurrency(1234.5, "EUR")).toBe("1\u00a0234,50\u00a0€");
  expect(built).toEqual(["nl-NL EUR", "nl-NL USD", "nl-NL EUR", "sv-SE EUR"]);
});

test("the decimal mark of a locale is looked up once", () => {
  setAmountLocale("pl-PL");
  expect([decimalMark(), decimalMark()]).toEqual([",", ","]);
  setAmountLocale("en-GB");
  expect([decimalMark(), decimalMark()]).toEqual([".", "."]);
  expect(built).toEqual(["pl-PL", "en-GB"]);
});

test("another number format in Settings shows at once", () => {
  expect([formatCurrency(1234.5, "NOK"), formatNumber(1.5), decimalMark()]).toEqual([
    "NOK\u00a01,234.50",
    "1.5",
    ".",
  ]);
  setDisplayFormats({ number_format: "1.000,00" });
  expect([formatCurrency(1234.5, "NOK"), formatNumber(1.5), decimalMark()]).toEqual([
    "NOK\u00a01.234,50",
    "1,5",
    ",",
  ]);
  setDisplayFormats(null);
  expect(formatCurrency(1234.5, "NOK")).toBe("NOK\u00a01,234.50");
  expect(decimalMark()).toBe(".");
});

test("a half-typed currency is written behind the amount, each time", () => {
  setAmountLocale("fi-FI");
  expect(formatCurrency(2.5, "EU")).toBe("2,50 EU");
  expect(formatCurrency(3.5, "EU")).toBe("3,50 EU");
  expect(built).toEqual(["fi-FI"]);
});
