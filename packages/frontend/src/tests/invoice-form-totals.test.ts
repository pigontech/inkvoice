// The invoice form's live totals: they must match what the backend calculator
// stores, or the total beside Send would differ from the saved invoice.

import { describe, expect, test } from "bun:test";
import { computeTotals } from "@/components/invoice-form/totals";

const line = (quantity: number, unit_price: number, tax_rate: number, tax_id = `t${tax_rate}`) => ({
  quantity,
  unit_price,
  tax_rate,
  tax_id: tax_rate ? tax_id : "",
});

describe("computeTotals", () => {
  test("net prices: tax per rate, no discount", () => {
    const totals = computeTotals(
      [line(1, 2400, 19), line(12, 85, 19), line(1, 100, 7)],
      false,
      "",
      0,
    );
    expect(totals.subtotal).toBe(3520);
    expect(totals.discount).toBe(0);
    expect(totals.taxLines).toHaveLength(2);
    expect(totals.taxLines.find((l) => l.rate === 19)?.amount).toBeCloseTo(649.8, 6);
    expect(totals.taxLines.find((l) => l.rate === 7)?.amount).toBeCloseTo(7, 6);
    expect(totals.total).toBeCloseTo(4176.8, 6);
  });

  test("gross prices: the net is taken out of each line", () => {
    const totals = computeTotals([line(1, 119, 19)], true, "", 0);
    expect(totals.subtotal).toBeCloseTo(100, 6);
    expect(totals.tax).toBeCloseTo(19, 6);
    expect(totals.total).toBeCloseTo(119, 6);
  });

  test("a percentage discount lowers each rate's VAT base", () => {
    const totals = computeTotals([line(1, 100, 19), line(1, 100, 7)], false, "percentage", 10);
    expect(totals.discount).toBeCloseTo(20, 6);
    expect(totals.taxLines.find((l) => l.rate === 19)?.amount).toBeCloseTo(17.1, 6);
    expect(totals.taxLines.find((l) => l.rate === 7)?.amount).toBeCloseTo(6.3, 6);
    expect(totals.total).toBeCloseTo(180 + 17.1 + 6.3, 6);
  });

  test("a fixed discount is capped at the subtotal and signed like it", () => {
    expect(computeTotals([line(1, 50, 0)], false, "amount", 80).discount).toBe(50);
    // A draft credit note: negative lines turn the fixed discount around.
    expect(computeTotals([line(-1, 50, 0)], false, "amount", 20).discount).toBe(-20);
  });

  test("zero-rate lines add no tax line", () => {
    const totals = computeTotals([line(2, 25, 0)], false, "", 0);
    expect(totals.taxLines).toHaveLength(0);
    expect(totals.total).toBe(50);
  });
});
