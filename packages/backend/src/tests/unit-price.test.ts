import { describe, expect, test } from "bun:test";
import { netUnitPrice } from "../utils/tax-calculator";
import { formatUnitPrice, unitPriceDecimals } from "../utils/unit-price";

const line = (quantity: number, unit_price: number, tax_rate = 20) => ({
  quantity,
  unit_price,
  tax_rate,
});

/** A line's unit price in euros on a document in English, without the euro sign. */
const shown = (item: ReturnType<typeof line>, inclusive = false) =>
  formatUnitPrice(item, inclusive, "EUR").replace("€", "");

describe("the decimals of a unit price", () => {
  test("a price in cents looks as it always did", () => {
    expect(shown(line(1, 1500))).toBe("1,500.00");
    expect(shown(line(3, 19.9))).toBe("19.90");
    expect(shown(line(2, 0))).toBe("0.00");
  });

  test("a price keeps the decimals it has, up to six", () => {
    expect(shown(line(1000, 0.025))).toBe("0.025");
    expect(shown(line(1, 0.0125))).toBe("0.0125");
    expect(shown(line(1_000_000, 0.000125))).toBe("0.000125");
    expect(shown(line(5000, -0.0125))).toBe("-0.0125");
  });

  test("the noise of binary floating point is no decimal", () => {
    expect(shown(line(1, 0.1 + 0.2))).toBe("0.30");
    expect(shown(line(1, 1.1 * 3))).toBe("3.30");
  });

  test("a price with more than six shows the fewest that make the line's amount", () => {
    expect(shown(line(1, 12.6582278481))).toBe("12.66");
    expect(shown(line(3, 100 / 3))).toBe("33.3333");
    expect(shown(line(-3, 100 / 3))).toBe("33.3333");
    expect(shown(line(3, -100 / 3))).toBe("-33.3333");
    expect(shown(line(100, 1 / 3))).toBe("0.3333");
    expect(shown(line(1000, 1 / 3))).toBe("0.333333");
    // Not even six make 333,333.33.
    expect(shown(line(1_000_000, 1 / 3))).toBe("0.333333");
  });

  test("prices including tax keep the usual decimals", () => {
    expect(shown(line(3, netUnitPrice(9.99, 25), 25), true)).toBe("7.99");
    expect(shown(line(1, netUnitPrice(10, 19), 19), true)).toBe("8.40");
  });

  test("so does a net price in a document that does not say so", () => {
    expect(shown(line(1, netUnitPrice(10, 19), 19))).toBe("8.40");
    expect(shown(line(3, -netUnitPrice(49.9, 20), 20))).toBe("-41.58");
    // The same price without a tax to take out of it, or at another rate, is one of its own.
    expect(shown(line(1, 8.403361, 0))).toBe("8.403361");
    expect(shown(line(1, 8.403361, 7))).toBe("8.403361");
    // And 0.025 is not a gross price of 0.03 without 20 %.
    expect(netUnitPrice(0.03, 20)).toBe(0.025);
    expect(shown(line(1000, 0.025, 20))).toBe("0.025");
  });

  test("a currency's own decimals are the fewest", () => {
    expect(unitPriceDecimals(line(1, 1500), "JPY", false)).toBe(0);
    expect(unitPriceDecimals(line(1000, 0.5), "JPY", false)).toBe(1);
    expect(unitPriceDecimals(line(1, 1.5), "KWD", false)).toBe(3);
    expect(unitPriceDecimals(line(1, 1.5), "KWD", true)).toBe(3);
  });

  test("it is written like the document's amounts", () => {
    expect(formatUnitPrice(line(1000, 1234.5678), false, "EUR", "1.000,00")).toBe(
      "1.234,5678\u00a0€",
    );
    expect(formatUnitPrice(line(1000, 0.025), false, "TRY", undefined, "tr-TR")).toBe("₺0,025");
    // A half-typed currency code still prints.
    expect(formatUnitPrice(line(1000, 0.025), false, "EU")).toBe("0.025 EU");
  });
});
