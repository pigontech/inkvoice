// How a number field shows its value: a fixed number of decimals for money,
// or up to a maximum without trailing zeros for rates such as 9.975 %.

import { describe, expect, test } from "bun:test";
import { formatForDisplay } from "@/components/ui/number-input";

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
