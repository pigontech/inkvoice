// How a number field shows its value: a fixed number of decimals for money,
// or up to a maximum without trailing zeros for rates such as 9.975 %.

import { afterEach, describe, expect, test } from "bun:test";
import { formatForDisplay, sanitize } from "@/components/ui/number-input";
import { readNumber } from "@/lib/read-number";
import { setDisplayFormats } from "@/lib/utils";

describe("formatForDisplay", () => {
  test("decimals shows exactly that many", () => {
    expect(formatForDisplay(19, 2)).toBe("19.00");
    expect(formatForDisplay("9.975", 2)).toBe("9.97");
  });

  test("maxDecimals keeps up to that many and drops trailing zeros", () => {
    expect(formatForDisplay(9.975, undefined, 3)).toBe("9.975");
    expect(formatForDisplay("19", undefined, 3)).toBe("19");
    expect(formatForDisplay(5.5, undefined, 3)).toBe("5.5");
    expect(formatForDisplay(9.9754, undefined, 3)).toBe("9.975");
  });

  test("both show at least the one and at most the other", () => {
    expect(formatForDisplay(19, 2, 6)).toBe("19.00");
    expect(formatForDisplay(5.5, 2, 6)).toBe("5.50");
    expect(formatForDisplay(0.025, 2, 6)).toBe("0.025");
    expect(formatForDisplay(14.9714, 2, 6)).toBe("14.9714");
    expect(formatForDisplay(1200, undefined, 0)).toBe("1200");
  });

  test("an empty value stays empty", () => {
    expect(formatForDisplay("", undefined, 3)).toBe("");
    expect(formatForDisplay(null, 2)).toBe("");
  });
});

describe("the decimal mark", () => {
  afterEach(() => setDisplayFormats(null));

  test("is the one that amounts have, and the field reads it back as the same number", () => {
    for (const [number_format, shown] of [
      ["1.000,00", ["6,5", "62,00", "1234,567", "0,125"]],
      ["1 000,00", ["6,5", "62,00", "1234,567", "0,125"]],
      ["1,000.00", ["6.5", "62.00", "1234.567", "0.125"]],
    ] as const) {
      setDisplayFormats({ number_format });
      const texts = [
        formatForDisplay(6.5),
        formatForDisplay(62, 2),
        formatForDisplay(1234.567),
        formatForDisplay(0.125),
      ];
      expect(texts).toEqual([...shown]);
      expect(texts.map(readNumber)).toEqual([6.5, 62, 1234.567, 0.125]);
    }
  });
});

describe("what stays while a number is typed", () => {
  const whole = { allowNegative: false, integer: true };

  test("a whole number ends at its first mark, and nothing after it is glued on", () => {
    expect(sanitize("14", whole)).toBe("14");
    expect(sanitize("1.", whole)).toBe("1.");
    // The next key, as the field still shows the mark.
    expect(sanitize("1.5", whole)).toBe("1.");
    expect(sanitize("2,75", whole)).toBe("2,");
    expect(readNumber("2,")).toBe(2);
    expect(sanitize("14 days", whole)).toBe("14");
    expect(sanitize("x", whole)).toBe("");
  });

  test("any other number keeps digits, marks and spaces", () => {
    const amount = { allowNegative: true, integer: false };
    expect(sanitize("-1 234,50 €", amount)).toBe("-1 234,50 ");
    expect(sanitize("1.5", { ...amount, allowNegative: false })).toBe("1.5");
  });
});
