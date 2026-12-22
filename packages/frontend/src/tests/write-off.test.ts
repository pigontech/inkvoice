import { expect, test } from "bun:test";
import { canBeSmallDifference, suggestedWriteOffKind } from "../lib/write-off";

test("the write-off dialog starts with a small difference only for a small paid rest", () => {
  const kind = (total: number, amount_paid: number | null, open_amount: number) =>
    suggestedWriteOffKind({ total, amount_paid, open_amount });
  expect(kind(1000, 988, 12)).toBe("small_difference");
  expect(kind(1000, 950, 50)).toBe("small_difference");
  expect(kind(1000, 949, 51)).toBe("bad_debt");
  // A credit note left little open, but no money came in.
  expect(kind(1000, 0, 10)).toBe("bad_debt");
  expect(kind(1000, null, 10)).toBe("bad_debt");
  expect(canBeSmallDifference({ amount_paid: 0 })).toBe(false);
  expect(canBeSmallDifference({ amount_paid: 1 })).toBe(true);
});
