// Screens show a unit price with the decimals that documents print it with.

import { afterEach, describe, expect, test } from "bun:test";
import { formatUnitPrice, unitPriceDecimals } from "@/lib/unit-price";
import { setDisplayFormats } from "@/lib/utils";
import { unitPriceDecimals as printedDecimals } from "../../../backend/src/utils/unit-price";

afterEach(() => setDisplayFormats(null));

describe("formatUnitPrice", () => {
  test("shows the decimals a price has, at least the currency's", () => {
    expect(formatUnitPrice({ quantity: 1000, unit_price: 0.025, tax_rate: 20 }, "USD")).toBe(
      "$0.025",
    );
    expect(formatUnitPrice({ quantity: 3, unit_price: 19.9, tax_rate: 20 }, "USD")).toBe("$19.90");
    expect(formatUnitPrice({ quantity: 3, unit_price: 100 / 3, tax_rate: 0 }, "USD")).toBe(
      "$33.3333",
    );
  });

  test("a product counts as one piece", () => {
    expect(formatUnitPrice({ unit_price: 0.0125 }, "USD")).toBe("$0.0125");
    expect(formatUnitPrice({ unit_price: 100 / 3, tax_rate: null }, "USD")).toBe("$33.33");
  });

  test("prices including tax keep the usual decimals", () => {
    const item = { quantity: 1, unit_price: 7.992, tax_rate: 25 };
    expect(formatUnitPrice(item, "USD", true)).toBe("$7.99");
    expect(formatUnitPrice(item, "USD", false)).toBe("$7.992");
  });

  test("follows the number format from Settings", () => {
    setDisplayFormats({ number_format: "1.000,00" });
    expect(formatUnitPrice({ unit_price: 1234.5678 }, "USD")).toBe("$1.234,5678");
  });
});

test("the app and the paper agree on every price", () => {
  const prices = [0, 0.1 + 0.2, 0.0125, 0.025, 0.000125, 7.992, 8.403361, 8.325, 12.6582278, 1500];
  for (const currency of ["USD", "JPY", "KWD", "EU"]) {
    for (const price of [...prices, 1 / 3, 200 / 3, 10 / 1.19, 1e-7]) {
      for (const quantity of [1, 3, -3, 2.5, 1000, 1_000_000]) {
        for (const tax_rate of [0, 19, 20, 25]) {
          for (const inclusive of [false, true]) {
            const item = { quantity, unit_price: price, tax_rate };
            expect({ item, decimals: unitPriceDecimals(item, currency, inclusive) }).toEqual({
              item,
              decimals: printedDecimals(item, currency, inclusive),
            });
          }
        }
      }
    }
  }
});
