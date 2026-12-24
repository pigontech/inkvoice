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

  test("a tax whose rate was changed since gets a row for each rate", () => {
    const totals = computeTotals([line(1, 100, 16, "vat"), line(1, 200, 19, "vat")], false, "", 0);
    expect(totals.taxLines).toEqual([
      { taxId: "vat", rate: 16, amount: 16 },
      { taxId: "vat", rate: 19, amount: 38 },
    ]);
    expect(totals.total).toBe(354);
  });

  test("zero-rate lines add no tax line", () => {
    const totals = computeTotals([line(2, 25, 0)], false, "", 0);
    expect(totals.taxLines).toHaveLength(0);
    expect(totals.total).toBe(50);
  });
});

describe("computeTotals with a combined tax", () => {
  // Quebec: GST 5 % and QST 9.975 %, each on the line amount.
  const book = {
    quantity: 1,
    unit_price: 26.99,
    tax_id: "gst-qst",
    tax_rate: 14.975,
    taxes: [
      { tax_id: "gst", tax_rate: 5 },
      { tax_id: "qst", tax_rate: 9.975 },
    ],
  };

  test("each tax gets its own row, worked out on the line amount", () => {
    const totals = computeTotals([book], false, "", 0);
    expect(totals.taxLines.map((l) => l.taxId)).toEqual(["gst", "qst"]);
    expect(totals.taxLines.map((l) => l.amount)).toEqual([1.35, 2.69]);
    expect(totals.total).toBe(31.03);
  });

  test("a tax on its own and the same tax in a combined one share a row", () => {
    const totals = computeTotals(
      [book, { quantity: 1, unit_price: 10, tax_id: "gst", tax_rate: 5 }],
      false,
      "",
      0,
    );
    expect(totals.taxLines.map((l) => l.taxId)).toEqual(["gst", "qst"]);
    expect(totals.taxLines[0].amount).toBe(1.85);
  });

  test("gross prices take the net out at the combined rate", () => {
    const totals = computeTotals([{ ...book, unit_price: 31.03 }], true, "", 0);
    expect(totals.subtotal).toBeCloseTo(26.99, 2);
    expect(totals.tax).toBeCloseTo(4.04, 2);
    expect(totals.total).toBeCloseTo(31.03, 6);
  });
});

describe("computeTotals rounds like the saved invoice", () => {
  test("each line's tax is rounded to cents, an exact half cent up", () => {
    // 780 × 9.975 % is 77.805, which plain float math rounds down to 77.80.
    const totals = computeTotals([line(6, 130, 9.975)], false, "", 0);
    expect(totals.taxLines[0].amount).toBe(77.81);
    expect(totals.total).toBe(857.81);
  });

  test("the tax is rounded once per rate, not on every line", () => {
    const hours = Array.from({ length: 40 }, () => line(0.75, 95, 19));
    const totals = computeTotals(hours, false, "", 0);
    expect(totals.tax).toBe(541.5);
    expect(totals.total).toBe(3391.5);
  });

  test("a credit note of an older invoice is rounded per line, like that invoice", () => {
    const hours = Array.from({ length: 40 }, () => line(-0.75, 95, 19));
    const totals = computeTotals(hours, false, "", 0, "line");
    expect(totals.tax).toBe(-541.6);
    expect(totals.total).toBe(-3391.6);
  });

  test("gross prices add up to the gross total", () => {
    const totals = computeTotals(
      Array.from({ length: 200 }, () => line(1, 2.5, 19)),
      true,
      "",
      0,
    );
    expect(totals.subtotal).toBe(420.17);
    expect(totals.tax).toBe(79.83);
    expect(totals.total).toBe(500);
  });

  test("gross prices: the net and the tax of each line are rounded", () => {
    // 34.64 gross at 5 %: net 32.99 (32.9905), tax 1.65, as the server stores it.
    const totals = computeTotals([line(1, 34.64, 5)], true, "", 0);
    expect(totals.subtotal).toBe(32.99);
    expect(totals.tax).toBe(1.65);
    expect(totals.total).toBe(34.64);
  });

  test("a discount's tax comes off each rate in cents", () => {
    const totals = computeTotals([line(1, 33.33, 19), line(1, 66.67, 7)], false, "percentage", 10);
    expect(totals.discount).toBe(10);
    expect(totals.taxLines.map((l) => l.amount)).toEqual([5.7, 4.2]);
    expect(totals.tax).toBe(9.9);
    expect(totals.total).toBe(99.9);
  });
});
