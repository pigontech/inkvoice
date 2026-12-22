import { describe, expect, test } from "bun:test";
import { round2 } from "../utils/currency";
import { lineShares } from "../utils/line-shares";
import {
  calculateInvoiceTotals,
  priceDocument,
  priceLine,
  taxByRate,
} from "../utils/tax-calculator";

/** Stored lines from a price, a quantity and the rates, as an invoice keeps them. */
const stored = (...lines: [price: number, quantity: number, ...rates: number[]][]) =>
  lines.map(([unit_price, quantity, ...rates]) => {
    const tax_rate = rates.reduce((a, b) => a + b, 0);
    const item = { unit_price, quantity, tax_rate, tax_rates: rates };
    const { line_total, tax_amount, tax_amounts } = priceLine(item, false);
    const taxes = rates.map((rate, i) => ({ tax_rate: rate, tax_amount: tax_amounts[i] }));
    return { item, line_total, tax_amount, tax_rate, taxes };
  });
const add = (amounts: number[]) => round2(amounts.reduce((a, b) => a + b, 0));

describe("what is left of the lines after the document discount", () => {
  test("adds up to the document, and per rate to what the invoice says", () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    const rates = [[19], [7], [0], [5, 9.975], [5]];
    for (let run = 0; run < 400; run++) {
      const sign = random(4) === 0 ? -1 : 1;
      const drafted = stored(
        ...Array.from(
          { length: 1 + random(9) },
          () =>
            [(sign * (1 + random(50000))) / 100, 1 + random(12), ...rates[random(5)]] as [
              number,
              number,
              ...number[],
            ],
        ),
      );
      const items = drafted.map((line) => line.item);
      const type = random(2) ? "percentage" : "amount";
      // Tax rounded once per rate, and on every line as on older invoices.
      const { totals, lines: priced } = priceDocument(items, type, 1 + random(100), {
        taxRounding: run % 2 ? "rate" : "line",
      });
      const lines = drafted.map((line, i) => ({
        ...line,
        tax_amount: priced[i].tax_amount,
        taxes: line.taxes.map((tax, n) => ({ ...tax, tax_amount: priced[i].tax_amounts[n] })),
      }));
      const shares = lineShares(lines, totals);
      expect(add(shares.map((s) => s.net))).toBe(round2(totals.subtotal - totals.discount_amount));
      expect(add(shares.flatMap((s) => s.taxes))).toBe(totals.tax_total);
      for (const { rate, net, discount, tax } of taxByRate(lines, totals.discount_amount)) {
        const own = shares.flatMap((s, i) =>
          lines[i].taxes.flatMap((t, n) =>
            t.tax_rate === rate ? [{ taxable: s.taxable, tax: s.taxes[n] }] : [],
          ),
        );
        expect(add(own.map((o) => o.taxable))).toBe(round2(net - discount));
        expect(add(own.map((o) => o.tax))).toBe(tax);
      }
      // No line comes to more than it was, or below zero.
      shares.forEach((s, i) => {
        expect(s.net * sign).toBeGreaterThanOrEqual(0);
        expect(s.net * sign).toBeLessThanOrEqual(lines[i].line_total * sign);
      });
    }
  });

  test("many small lines share the rounding", () => {
    const lines = stored(
      ...Array.from({ length: 100 }, () => [0.1, 1, 19] as [number, number, number]),
    );
    const totals = calculateInvoiceTotals(
      lines.map((line) => line.item),
      "amount",
      0.5,
    );
    const nets = lineShares(lines, totals).map((s) => s.net);
    expect(add(nets)).toBe(9.5);
    expect([Math.min(...nets), Math.max(...nets)]).toEqual([0.09, 0.1]);
  });

  test("a line that takes something off keeps its share", () => {
    const lines = stored([200, 1, 19], [-50, 1, 19], [40, 1, 7]);
    const shares = lineShares(lines, { discount_amount: 19, tax_total: 28.17 });
    expect(shares.map((s) => s.net)).toEqual([180, -45, 36]);
    expect(shares.map((s) => s.taxes)).toEqual([[34.2], [-8.55], [2.52]]);
  });

  test("the stored tax decides whether the discount lowered it", () => {
    const lines = stored([1000, 1, 19]);
    const share = (tax_total: number) => lineShares(lines, { discount_amount: 100, tax_total });
    expect(share(171)).toEqual([{ net: 900, taxable: 900, taxes: [171] }]);
    expect(share(190)).toEqual([{ net: 900, taxable: 1000, taxes: [190] }]);
    // Without tax there is nothing to tell them apart.
    expect(lineShares(stored([1000, 1, 0]), { discount_amount: 100, tax_total: 0 })).toEqual([
      { net: 900, taxable: 900, taxes: [0] },
    ]);
  });

  test("a tax total from another app is spread over the lines", () => {
    const lines = stored([10, 1, 19], [30, 1, 19]);
    const shares = lineShares(lines, { discount_amount: 0, tax_total: 7.62 });
    expect(shares.map((s) => s.taxes)).toEqual([[1.91], [5.71]]);
  });
});
