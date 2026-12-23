// Headings, texts and subtotals in the form: the subtotal adds what the lines
// above it show, and the totals don't know any of them.

import { describe, expect, test } from "bun:test";
import { computeTotals } from "@/components/invoice-form/totals";
import {
  blankItem,
  fromApiItem,
  isBlankItem,
  lineErrors,
  otherLine,
} from "@/components/invoice-form/types";
import { type LineKind, subtotalAmounts } from "@/lib/line-kinds";

const t = (key: string) => key;
const item = (quantity: number, unit_price: number, tax_rate = 20) => ({
  ...blankItem(0, null),
  description: "Work",
  quantity,
  unit_price,
  tax_rate,
});
const other = (kind: Exclude<LineKind, "item">, description = "Text") => ({
  ...otherLine(kind, 0),
  description,
});
const amounts = (lines: ReturnType<typeof item>[]) =>
  subtotalAmounts(lines, (line) => line.quantity * line.unit_price);

describe("subtotals", () => {
  test("add the items since the last heading or subtotal", () => {
    expect(
      amounts([
        item(1, 100),
        other("heading"),
        item(2, 50),
        other("text"),
        item(1, 25.5),
        other("subtotal"),
        item(1, 10),
        other("subtotal"),
        other("subtotal"),
      ]),
    ).toEqual([null, null, null, null, null, 125.5, null, 10, 0]);
  });

  test("start again after a heading that has no subtotal above it", () => {
    expect(amounts([item(1, 100), other("heading"), item(1, 7), other("subtotal")])[3]).toBe(7);
  });

  test("take lines from before the kinds as items", () => {
    const lines = [
      { total: 12 },
      { total: 3, kind: null },
      { total: 0, kind: "subtotal" as const },
    ];
    expect(subtotalAmounts(lines, (line) => line.total)).toEqual([null, null, 15]);
  });
});

test("the totals are the same with and without them, whatever they hold", () => {
  const items = [item(3, 33.33, 20), item(1, 19.99, 10), item(2, 5.05, 20)];
  const mixed = [
    { ...other("heading"), quantity: 5, unit_price: 100 },
    items[0],
    other("text"),
    items[1],
    other("subtotal"),
    items[2],
  ];
  for (const gross of [false, true]) {
    for (const [type, value] of [
      ["", 0],
      ["percentage", 10],
      ["amount", 15],
    ] as const) {
      expect(computeTotals(mixed, gross, type, value)).toEqual(
        computeTotals(items, gross, type, value),
      );
    }
  }
});

describe("the form", () => {
  test("wants a text in a heading and a text, not in a subtotal, and no quantity in any", () => {
    const lines = [other("heading", ""), other("text", " "), other("subtotal", ""), item(0, 10)];
    expect(lineErrors(lines, t)).toEqual({
      item_0_description: "validation.description_required",
      item_1_description: "validation.description_required",
      item_3_quantity: "validation.must_be_positive",
    });
  });

  test("keeps an empty heading that copied lines are added to", () => {
    expect(isBlankItem(otherLine("heading", 0))).toBe(false);
    expect(isBlankItem(blankItem(0, null))).toBe(true);
  });

  test("reads the kind of a stored line, and an item where the server sends none", () => {
    expect(fromApiItem({ kind: "heading", description: "Design" }, 0).kind).toBe("heading");
    expect(fromApiItem({ description: "Logo" }, 0).kind).toBe("item");
  });
});
