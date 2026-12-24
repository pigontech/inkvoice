// The app decides how many decimals an amount has, so every browser shows what the paper says.

import { afterEach, describe, expect, test } from "bun:test";
import { compactMoney } from "@/lib/chart-ticks";
import { currencyDecimals } from "@/lib/currency-decimals";
import { formatUnitPrice } from "@/lib/unit-price";
import { formatCurrency } from "@/lib/utils";

const RealNumberFormat = Intl.NumberFormat;

afterEach(() => {
  Intl.NumberFormat = RealNumberFormat;
});

/** A browser that writes forints without decimals unless it is told how many. */
function likeNewChrome() {
  Intl.NumberFormat = class extends RealNumberFormat {
    constructor(locale?: string, options: Intl.NumberFormatOptions = {}) {
      const whole = options.currency === "HUF" && options.notation !== "compact";
      super(locale, whole ? { maximumFractionDigits: 0, ...options } : options);
    }
  } as typeof Intl.NumberFormat;
}

describe("currency decimals", () => {
  test("are those that documents are written with", () => {
    // Fails when a new Bun writes papers differently: change the table with it.
    // The ES2020 typings don't know supportedValuesOf.
    const { supportedValuesOf } = Intl as unknown as { supportedValuesOf(key: string): string[] };
    const codes = supportedValuesOf("currency");
    expect(codes.length).toBeGreaterThan(150);
    const paper = (currency: string) =>
      new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions();
    expect(codes.map((code) => `${code} ${currencyDecimals(code)}`)).toEqual(
      codes.map((code) => `${code} ${paper(code).maximumFractionDigits}`),
    );
  });

  test("a code in small letters or half typed", () => {
    expect(currencyDecimals("jpy")).toBe(0);
    expect(currencyDecimals("EU")).toBe(2);
  });

  test("no currency", () => {
    expect(currencyDecimals(undefined)).toBe(2);
    expect(currencyDecimals(null)).toBe(2);
    expect(currencyDecimals("")).toBe(2);
    expect(() =>
      formatUnitPrice({ unit_price: 1.5 }, undefined as unknown as string),
    ).not.toThrow();
  });

  test("the browser's own rounding doesn't reach the screen", () => {
    likeNewChrome();
    expect(new Intl.NumberFormat("en", { style: "currency", currency: "HUF" }).format(1.5)).toBe(
      "HUF\u00a02",
    );
    expect(formatCurrency(1692.91, "HUF")).toBe("HUF\u00a01,692.91");
    expect(formatCurrency(1692.91, "HUF", "1.000,00")).toBe("1.692,91\u00a0HUF");
    expect(formatCurrency(5, "HUF", undefined, { signDisplay: "exceptZero" })).toBe(
      "+HUF\u00a05.00",
    );
    expect(formatUnitPrice({ unit_price: 12.5 }, "HUF")).toBe("HUF\u00a012.50");
  });

  test("a caller's own decimals stay", () => {
    expect(formatCurrency(1692.91, "HUF", undefined, { maximumFractionDigits: 0 })).toBe(
      "HUF\u00a01,693",
    );
    for (const currency of ["HUF", "JPY", "KWD", "CLF"])
      expect(compactMoney(1250, currency)).toEndWith("1.3K");
  });
});
