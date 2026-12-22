import { describe, expect, test } from "bun:test";
import { round2 } from "../utils/currency";
import {
  calculateInvoiceTotals,
  calculateLineItem,
  calculateLineItemMultiTax,
  calculateLineItemMultiTaxInclusive,
  calculateLineItemTaxInclusive,
  priceDocument,
  priceLine,
  roundToSum,
  storedTotals,
  taxByRate,
  taxSummary,
} from "../utils/tax-calculator";

describe("rounding to cents", () => {
  test("an exact half cent rounds away from zero, whatever the float says", () => {
    // 780 × 9.975 % is 77.805, which the float math gives as 77.80499999999999.
    expect(780 * (9.975 / 100)).toBeLessThan(77.805);
    expect(round2(780 * (9.975 / 100))).toBe(77.81);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(2.675)).toBe(2.68);
    expect(round2(-77.805)).toBe(-77.81);
    expect(round2(-1.005)).toBe(-1.01);
  });

  test("anything short of a half cent still rounds down", () => {
    expect(round2(1.004999)).toBe(1);
    expect(round2(77.8049)).toBe(77.8);
    expect(round2(-0.004)).toBe(0);
  });

  test("float noise around zero is 0, not -0", () => {
    expect(round2(0.1 + 0.2 - 0.3)).toBe(0);
    expect(round2(0.3 - 0.1 - 0.2)).toBe(0);
    expect(round2(-0)).toBe(0);
  });

  test("large amounts keep their cents", () => {
    expect(round2(1234567.891)).toBe(1234567.89);
    expect(round2(98765432.105)).toBe(98765432.11);
  });

  test("line amounts and taxes round half cents up", () => {
    expect(calculateLineItem({ quantity: 6, unit_price: 130, tax_rate: 9.975 }).tax_amount).toBe(
      77.81,
    );
    // A credit note mirrors the invoice to the cent.
    expect(calculateLineItem({ quantity: -6, unit_price: 130, tax_rate: 9.975 }).tax_amount).toBe(
      -77.81,
    );
    expect(calculateLineItem({ quantity: 0.5, unit_price: 2.01, tax_rate: 0 }).line_total).toBe(
      1.01,
    );
    const combined = { quantity: 6, unit_price: 130, tax_rate: 14.975, tax_rates: [5, 9.975] };
    expect(priceLine(combined, false).tax_amounts).toEqual([39, 77.81]);
  });
});

describe("calculateLineItem", () => {
  test("basic calculation", () => {
    const result = calculateLineItem({ quantity: 2, unit_price: 100, tax_rate: 10 });
    expect(result.line_total).toBe(200);
    expect(result.tax_amount).toBe(20);
  });

  test("zero quantity", () => {
    const result = calculateLineItem({ quantity: 0, unit_price: 100, tax_rate: 10 });
    expect(result.line_total).toBe(0);
    expect(result.tax_amount).toBe(0);
  });

  test("zero tax rate", () => {
    const result = calculateLineItem({ quantity: 3, unit_price: 50, tax_rate: 0 });
    expect(result.line_total).toBe(150);
    expect(result.tax_amount).toBe(0);
  });

  test("rounds to 2 decimal places", () => {
    const result = calculateLineItem({ quantity: 3, unit_price: 10.33, tax_rate: 7.5 });
    expect(result.line_total).toBe(30.99);
    expect(result.tax_amount).toBe(2.32);
  });

  test("fractional quantity", () => {
    const result = calculateLineItem({ quantity: 1.5, unit_price: 100, tax_rate: 20 });
    expect(result.line_total).toBe(150);
    expect(result.tax_amount).toBe(30);
  });
});

describe("calculateInvoiceTotals", () => {
  test("single item no discount", () => {
    const items = [{ quantity: 1, unit_price: 100, tax_rate: 10 }];
    const result = calculateInvoiceTotals(items);
    expect(result.subtotal).toBe(100);
    expect(result.tax_total).toBe(10);
    expect(result.discount_amount).toBe(0);
    expect(result.total).toBe(110);
  });

  test("multiple items", () => {
    const items = [
      { quantity: 1, unit_price: 100, tax_rate: 10 },
      { quantity: 2, unit_price: 50, tax_rate: 0 },
    ];
    const result = calculateInvoiceTotals(items);
    expect(result.subtotal).toBe(200);
    expect(result.tax_total).toBe(10);
    expect(result.total).toBe(210);
  });

  test("percentage discount", () => {
    const items = [{ quantity: 1, unit_price: 100, tax_rate: 10 }];
    const result = calculateInvoiceTotals(items, "percentage", 10);
    expect(result.subtotal).toBe(100);
    expect(result.discount_amount).toBe(10);
    // VAT is charged on the discounted amount: 10 % of 90
    expect(result.tax_total).toBe(9);
    expect(result.total).toBe(99); // 100 - 10 + 9
  });

  test("discount lowers the VAT base per rate", () => {
    // 1,960 at 19 %, 10 % discount: VAT on 1,764
    const items = [
      { quantity: 8, unit_price: 95, tax_rate: 19 },
      { quantity: 1, unit_price: 1200, tax_rate: 19 },
    ];
    const result = calculateInvoiceTotals(items, "percentage", 10);
    expect(result.discount_amount).toBe(196);
    expect(result.tax_total).toBe(335.16);
    expect(result.total).toBe(2099.16);
  });

  test("discount split across 19 % and 7 %", () => {
    // 420 at 19 % and 300 at 7 %, 50 off: 29.17 and 20.83 of the discount
    const items = [
      { quantity: 6, unit_price: 70, tax_rate: 19 },
      { quantity: 1, unit_price: 300, tax_rate: 7 },
    ];
    const result = calculateInvoiceTotals(items, "amount", 50);
    expect(result.discount_amount).toBe(50);
    // 19 % of (420 - 29.17) + 7 % of (300 - 20.83) = 74.26 + 19.54
    expect(result.tax_total).toBe(93.8);
    expect(result.total).toBe(763.8);
  });

  test("fixed discount", () => {
    const items = [{ quantity: 1, unit_price: 100, tax_rate: 0 }];
    const result = calculateInvoiceTotals(items, "amount", 25);
    expect(result.discount_amount).toBe(25);
    expect(result.total).toBe(75);
  });

  test("discount capped at subtotal (percentage)", () => {
    const items = [{ quantity: 1, unit_price: 100, tax_rate: 0 }];
    const result = calculateInvoiceTotals(items, "percentage", 200);
    expect(result.discount_amount).toBe(100);
    expect(result.total).toBe(0);
  });

  test("discount capped at subtotal (fixed)", () => {
    const items = [{ quantity: 1, unit_price: 50, tax_rate: 0 }];
    const result = calculateInvoiceTotals(items, "amount", 999);
    expect(result.discount_amount).toBe(50);
    expect(result.total).toBe(0);
  });

  test("fixed discount on negative lines (credit note) keeps their sign", () => {
    const items = [{ quantity: 1, unit_price: -1000, tax_rate: 20 }];
    const result = calculateInvoiceTotals(items, "amount", 100);
    expect(result.discount_amount).toBe(-100);
    expect(result.tax_total).toBe(-180);
    expect(result.total).toBe(-1080);
  });

  test("fixed discount on negative lines is capped at their size", () => {
    const items = [{ quantity: 1, unit_price: -50, tax_rate: 0 }];
    const result = calculateInvoiceTotals(items, "amount", 999);
    expect(result.discount_amount).toBe(-50);
    expect(result.total).toBe(0);
  });

  test("empty items", () => {
    const result = calculateInvoiceTotals([]);
    expect(result.subtotal).toBe(0);
    expect(result.total).toBe(0);
  });

  test("no discount type ignores discount value", () => {
    const items = [{ quantity: 1, unit_price: 100, tax_rate: 0 }];
    const result = calculateInvoiceTotals(items, null, 50);
    expect(result.discount_amount).toBe(0);
    expect(result.total).toBe(100);
  });
});

describe("calculateLineItemTaxInclusive", () => {
  test("extracts 20% VAT from gross price", () => {
    // 120 gross at 20% → net 100, tax 20
    const result = calculateLineItemTaxInclusive({ quantity: 1, unit_price: 120, tax_rate: 20 });
    expect(result.line_total).toBe(100);
    expect(result.tax_amount).toBe(20);
  });

  test("zero-rate inclusive returns gross unchanged", () => {
    const result = calculateLineItemTaxInclusive({ quantity: 2, unit_price: 50, tax_rate: 0 });
    expect(result.line_total).toBe(100);
    expect(result.tax_amount).toBe(0);
  });

  test("rounds inclusive split to 2dp", () => {
    // 33.33 gross at 7%: net = 31.15 (after rounding), tax = 2.18
    const result = calculateLineItemTaxInclusive({ quantity: 1, unit_price: 33.33, tax_rate: 7 });
    expect(result.line_total + result.tax_amount).toBeCloseTo(33.33, 2);
  });
});

describe("calculateInvoiceTotals (inclusive mode)", () => {
  test("pricesIncludeTax=true treats unit_price as gross", () => {
    const items = [{ quantity: 1, unit_price: 120, tax_rate: 20 }];
    const result = calculateInvoiceTotals(items, undefined, undefined, { pricesIncludeTax: true });
    expect(result.subtotal).toBe(100);
    expect(result.tax_total).toBe(20);
    expect(result.total).toBe(120);
  });

  test("inclusive mode + percentage discount", () => {
    // 110 gross at 10% inclusive → net 100, tax 10. 10% discount on 100 = 10,
    // so VAT is due on 90: tax 9. Total = 100 - 10 + 9 = 99.
    const items = [{ quantity: 1, unit_price: 110, tax_rate: 10 }];
    const result = calculateInvoiceTotals(items, "percentage", 10, { pricesIncludeTax: true });
    expect(result.subtotal).toBe(100);
    expect(result.discount_amount).toBe(10);
    expect(result.tax_total).toBe(9);
    expect(result.total).toBe(99);
  });
});

describe("priceDocument", () => {
  const repeat = (count: number, quantity: number, unit_price: number, tax_rate: number) =>
    Array.from({ length: count }, () => ({ quantity, unit_price, tax_rate }));
  const sum = (amounts: number[]) => round2(amounts.reduce((a, b) => a + b, 0));

  test("tax is rounded once per rate, and the lines add up to it", () => {
    const items = repeat(40, 0.75, 95, 19);
    const { totals, lines } = priceDocument(items);
    expect(totals).toEqual({ subtotal: 2850, tax_total: 541.5, discount_amount: 0, total: 3391.5 });
    expect(sum(lines.map((line) => line.tax_amount))).toBe(541.5);
    // 71.25 at 19 % is 13.5375: every line is one of the two cents around it.
    expect(new Set(lines.map((line) => line.tax_amount))).toEqual(new Set([13.53, 13.54]));
  });

  test('"line" rounds every line, as invoices were before', () => {
    const items = repeat(40, 0.75, 95, 19);
    const { totals } = priceDocument(items, null, 0, { taxRounding: "line" });
    expect([totals.tax_total, totals.total]).toEqual([541.6, 3391.6]);
  });

  test("a single line is the same either way", () => {
    const item = [{ quantity: 6, unit_price: 130, tax_rate: 9.975 }];
    expect(priceDocument(item)).toEqual(priceDocument(item, null, 0, { taxRounding: "line" }));
  });

  test("each rate's tax is worked out on its net after the discount", () => {
    const items = [...repeat(5, 0.75, 95, 19), ...repeat(5, 1, 3.49, 7)];
    const { totals, lines } = priceDocument(items, "percentage", 10);
    const stored = lines.map((line, i) => ({ ...line, tax_rate: items[i].tax_rate }));
    for (const group of taxByRate(stored, totals.discount_amount)) {
      expect(group.tax).toBe(round2(round2(group.net - group.discount) * (group.rate / 100)));
    }
    expect(totals.tax_total).toBe(62.02);
    // A stored document gives the same totals from its lines.
    expect(storedTotals(stored, "percentage", 10)).toEqual(totals);
  });

  test("tax-inclusive lines add up to the gross total", () => {
    const { totals, lines } = priceDocument(repeat(200, 1, 2.5, 19), null, 0, {
      pricesIncludeTax: true,
    });
    expect(totals).toEqual({
      subtotal: 420.17,
      tax_total: 79.83,
      discount_amount: 0,
      total: 500,
    });
    for (const line of lines) expect(round2(line.line_total + line.tax_amount)).toBe(2.5);
  });

  test("negative quantities mirror positive ones", () => {
    const items = [...repeat(13, 0.75, 95, 19), ...repeat(6, 1, 3.49, 7)];
    const plus = priceDocument(items, "amount", 12.34);
    const minus = priceDocument(
      items.map((item) => ({ ...item, quantity: -item.quantity })),
      "amount",
      12.34,
    );
    expect(minus.totals).toEqual({
      subtotal: -plus.totals.subtotal,
      tax_total: -plus.totals.tax_total,
      discount_amount: -plus.totals.discount_amount,
      total: -plus.totals.total,
    });
    expect(minus.lines.map((line) => line.tax_amount)).toEqual(
      plus.lines.map((line) => -line.tax_amount),
    );
  });

  test("each part of a combined tax is rounded once", () => {
    const items = Array.from({ length: 30 }, () => ({
      quantity: 1,
      unit_price: 26.99,
      tax_rate: 14.975,
      tax_rates: [5, 9.975],
    }));
    const { totals, lines } = priceDocument(items);
    // 809.70 at 5 % is 40.485, at 9.975 % it is 80.767575.
    expect(sum(lines.map((line) => line.tax_amounts[0]))).toBe(40.49);
    expect(sum(lines.map((line) => line.tax_amounts[1]))).toBe(80.77);
    expect(totals.total).toBe(930.96);
  });

  test("roundToSum gives missing cents to the amounts rounding moved the most", () => {
    expect(roundToSum([1.004, 2.001, 3.003], 6.01)).toEqual([1.01, 2, 3]);
    expect(roundToSum([1.006, 2.009, 3.008], 6.02)).toEqual([1, 2.01, 3.01]);
    expect(roundToSum([], 0)).toEqual([]);
  });
});

describe("multi-tax calculations", () => {
  test("calculateLineItemMultiTax sums multiple tax rates", () => {
    // 100 base, 10% + 5% = 15% total tax
    const result = calculateLineItemMultiTax({
      quantity: 1,
      unit_price: 100,
      tax_rates: [10, 5],
    });
    expect(result.line_total).toBe(100);
    expect(result.tax_amounts).toEqual([10, 5]);
    expect(result.total_tax).toBe(15);
  });

  test("calculateLineItemMultiTaxInclusive splits gross across rates", () => {
    // Gross 115 with rates [10, 5] (combined 15%) → net 100
    const result = calculateLineItemMultiTaxInclusive({
      quantity: 1,
      unit_price: 115,
      tax_rates: [10, 5],
    });
    expect(result.line_total).toBe(100);
    expect(result.total_tax).toBeCloseTo(15, 1);
  });
});

describe("combined taxes", () => {
  // Quebec: GST 5 % and QST 9.975 %, each on the line amount, not on each other.
  const quebec = { quantity: 1, unit_price: 26.99, tax_rate: 14.975, tax_rates: [5, 9.975] };

  test("each tax is worked out on the line amount and rounded on its own", () => {
    expect(priceLine(quebec, false)).toEqual({
      line_total: 26.99,
      tax_amount: 4.04,
      tax_amounts: [1.35, 2.69],
    });
    const totals = calculateInvoiceTotals([quebec], null, 0);
    expect(totals).toEqual({ subtotal: 26.99, tax_total: 4.04, discount_amount: 0, total: 31.03 });
  });

  test("a gross price keeps its tax, split over the taxes so they add up", () => {
    const line = priceLine({ ...quebec, unit_price: 31.03 }, true);
    expect(line.line_total).toBe(26.99);
    expect(line.tax_amount).toBe(4.04);
    expect(line.tax_amounts[0] + line.tax_amounts[1]).toBeCloseTo(4.04, 10);
    expect(line.tax_amounts).toEqual([1.35, 2.69]);
  });

  test("a line with one tax is priced as before", () => {
    const single = { quantity: 3, unit_price: 19.99, tax_rate: 19 };
    expect(priceLine(single, false)).toEqual({
      ...calculateLineItem(single),
      tax_amounts: [11.39],
    });
    expect(priceLine({ ...single, tax_rates: [19] }, false).tax_amount).toBe(11.39);
    expect(priceLine(single, true)).toEqual({
      ...calculateLineItemTaxInclusive(single),
      tax_amounts: [calculateLineItemTaxInclusive(single).tax_amount],
    });
  });

  test("a document discount lowers each tax of a combined line", () => {
    // 10 % off 100: net 90, GST 4.50, QST 8.98 (8.9775).
    const line = { quantity: 1, unit_price: 100, tax_rate: 14.975, tax_rates: [5, 9.975] };
    const totals = calculateInvoiceTotals([line], "percentage", 10);
    expect(totals.discount_amount).toBe(10);
    // 5 + 9.98 = 14.98 tax before the discount; 0.50 + 1.00 (0.9975) off it.
    expect(totals.tax_total).toBe(13.48);
    expect(totals.total).toBe(103.48);
  });

  test("taxByRate counts a combined line at each of its rates", () => {
    const stored = [
      {
        line_total: 100,
        tax_amount: 14.98,
        tax_rate: 14.975,
        taxes: [
          { tax_id: "gst", tax_name: "GST", tax_rate: 5, tax_amount: 5 },
          { tax_id: "qst", tax_name: "QST", tax_rate: 9.975, tax_amount: 9.98 },
        ],
      },
      { line_total: 50, tax_amount: 2.5, tax_rate: 5, tax_id: "gst" },
    ];
    expect(taxByRate(stored, 0)).toEqual([
      { rate: 5, net: 150, discount: 0, tax: 7.5 },
      { rate: 9.975, net: 100, discount: 0, tax: 9.98 },
    ]);
    const discounted = taxByRate(stored, 15);
    // 15 off 150: 10 on the combined line, 5 on the GST-only line.
    expect(discounted).toEqual([
      { rate: 5, net: 150, discount: 15, tax: 6.75 },
      { rate: 9.975, net: 100, discount: 10, tax: 8.98 },
    ]);
  });
});

describe("taxSummary", () => {
  test("a combined tax shows each of its taxes on its own row", () => {
    const rows = taxSummary(
      [
        {
          line_total: 26.99,
          tax_amount: 4.04,
          tax_rate: 14.975,
          taxes: [
            { tax_id: "gst", tax_name: "GST", tax_rate: 5, tax_amount: 1.35 },
            { tax_id: "qst", tax_name: "QST", tax_rate: 9.975, tax_amount: 2.69 },
          ],
        },
      ],
      0,
    );
    expect(rows).toEqual([
      { tax_id: "gst", name: "GST", rate: 5, amount: 1.35 },
      { tax_id: "qst", name: "QST", rate: 9.975, amount: 2.69 },
    ]);
  });

  test("lines with one tax keep one row per rate, named after the first line's tax", () => {
    const rows = taxSummary(
      [
        {
          line_total: 100,
          tax_amount: 19,
          tax_rate: 19,
          taxes: [{ tax_id: "a", tax_name: "MwSt", tax_rate: 19, tax_amount: 19 }],
        },
        {
          line_total: 50,
          tax_amount: 9.5,
          tax_rate: 19,
          taxes: [{ tax_id: null, tax_name: null, tax_rate: 19, tax_amount: 9.5 }],
        },
        { line_total: 10, tax_amount: 0.7, tax_rate: 7 },
        { line_total: 5, tax_amount: 0, tax_rate: 0 },
      ],
      0,
    );
    expect(rows).toEqual([
      { tax_id: "a", name: "MwSt", rate: 19, amount: 28.5 },
      { tax_id: null, name: null, rate: 7, amount: 0.7 },
    ]);
  });

  test("two different taxes at one rate get a row each, after the discount", () => {
    const rows = taxSummary(
      [
        {
          line_total: 100,
          tax_amount: 1,
          tax_rate: 1,
          taxes: [{ tax_id: "x", tax_name: "City tax", tax_rate: 1, tax_amount: 1 }],
        },
        {
          line_total: 100,
          tax_amount: 1,
          tax_rate: 1,
          taxes: [{ tax_id: "y", tax_name: "County tax", tax_rate: 1, tax_amount: 1 }],
        },
      ],
      20,
    );
    // 1 % of the 20 discount (0.20) comes off the rate, shared in proportion.
    expect(rows).toEqual([
      { tax_id: "x", name: "City tax", rate: 1, amount: 0.9 },
      { tax_id: "y", name: "County tax", rate: 1, amount: 0.9 },
    ]);
  });
});
