// Screens write dates and amounts in the formats from Settings, as documents do.

import { afterEach, describe, expect, test } from "bun:test";
import { compactMoney, niceTicks } from "@/lib/chart-ticks";
import {
  formatCurrency,
  formatDate,
  formatNumber,
  formatPercent,
  setAmountLocale,
  setDisplayFormats,
} from "@/lib/utils";

afterEach(() => {
  setDisplayFormats(null);
  setAmountLocale(null);
});

describe("display formats", () => {
  test("without formats from Settings the interface language decides", () => {
    expect(formatCurrency(1234.5, "USD")).toBe("$1,234.50");
    expect(formatDate("2026-12-31")).toBe("Dec 31, 2026");
  });

  test("amounts keep the interface language's layout with the marks of the number format", () => {
    setDisplayFormats({ number_format: "1.000,00" });
    expect(formatCurrency(1234.5, "USD")).toBe("$1.234,50");
    setDisplayFormats({ number_format: "1 000,00" });
    expect(formatCurrency(1234.5, "USD")).toBe("$1 234,50");
  });

  test("with a number format set, four-digit amounts are grouped in every language", () => {
    const storage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => "es" };
    try {
      expect(formatCurrency(4515.34, "USD")).toBe("4515,34\u00a0US$");
      setDisplayFormats({ number_format: "1,000.00" });
      expect(formatCurrency(4515.34, "USD")).toBe("4,515.34\u00a0US$");
      expect(formatNumber(5000)).toBe("5,000");
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = storage;
    }
  });

  test("a number format passed in writes the amount as a document does", () => {
    setDisplayFormats({ number_format: "1.000,00" });
    expect(formatCurrency(1234.5, "EUR", "1,000.00")).toBe("€1,234.50");
  });

  test("on a customer's page numbers are as on the document, dates as before", () => {
    setDisplayFormats({ number_format: "1,000.00", date_format: "DD.MM.YYYY" });
    setAmountLocale("fr");
    expect(formatCurrency(1234.5, "EUR")).toBe("1\u202f234,50\u00a0€");
    expect(formatNumber(1.5)).toBe("1,5");
    expect(formatDate("2026-12-31")).toBe("31.12.2026");
    setAmountLocale(undefined);
    expect(formatCurrency(1234.5, "EUR")).toBe("€1,234.50");
  });

  test("dates follow the date format, including the older lower-case pattern", () => {
    setDisplayFormats({ date_format: "DD.MM.YYYY" });
    expect(formatDate("2026-12-31")).toBe("31.12.2026");
    setDisplayFormats({ date_format: "dd.MM.yyyy" });
    expect(formatDate("2026-03-04")).toBe("04.03.2026");
    expect(formatDate("2026-12-31", "MM/DD/YYYY")).toBe("12/31/2026");
  });

  test("the name of the month is in the interface language, not in that of the amounts", () => {
    setDisplayFormats({ date_format: "D MMMM YYYY" });
    setAmountLocale("fr");
    expect(formatDate("2026-12-31")).toBe("31 December 2026");
    const storage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => "es" };
    try {
      expect(formatDate("2026-12-31")).toBe("31 de diciembre de 2026");
      expect(formatDate("2026-12-31", "MMM D, YYYY")).toBe("31 dic 2026");
    } finally {
      (globalThis as { localStorage?: unknown }).localStorage = storage;
    }
  });

  test("percentages and counts use the same marks", () => {
    expect(formatPercent(33.456)).toBe("33.5%");
    expect(formatNumber(3, { signDisplay: "exceptZero" })).toBe("+3");
    setDisplayFormats({ number_format: "1.000,00" });
    expect(formatPercent(33.456)).toBe("33,5%");
    expect(formatNumber(1234)).toBe("1.234");
  });

  test("a signed amount carries its sign", () => {
    expect(formatCurrency(700, "USD", undefined, { signDisplay: "exceptZero" })).toBe("+$700.00");
    expect(formatCurrency(-300, "USD", undefined, { signDisplay: "exceptZero" })).toBe("-$300.00");
    expect(formatCurrency(0, "USD", undefined, { signDisplay: "exceptZero" })).toBe("$0.00");
  });
});

describe("niceTicks", () => {
  test("steps are round and there are at most four", () => {
    expect(niceTicks(12500)).toEqual([0, 5000, 10000, 15000]);
    expect(niceTicks(4000)).toEqual([0, 1000, 2000, 3000, 4000]);
    expect(niceTicks(900)).toEqual([0, 250, 500, 750, 1000]);
    expect(niceTicks(1)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  test("with amounts below zero they start before it", () => {
    expect(niceTicks(9000, -2000)).toEqual([-5000, 0, 5000, 10000]);
    expect(niceTicks(0, -900)).toEqual([-1000, -750, -500, -250, 0]);
  });

  test("an empty chart has only zero", () => {
    expect(niceTicks(0)).toEqual([0]);
  });
});

test("a value axis writes its amounts short", () => {
  expect(compactMoney(2500, "USD")).toBe("$2.5K");
  expect(compactMoney(-1_500_000_000, "USD")).toBe("-$1.5B");
});
