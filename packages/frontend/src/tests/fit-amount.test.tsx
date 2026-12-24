// A figure that is too long for its card gets smaller letters, never two lines.

import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FitAmount } from "@/components/shared/FitAmount";

const html = (text: string | string[], smallest?: number) =>
  renderToStaticMarkup(<FitAmount text={text} smallest={smallest} />);

describe("FitAmount", () => {
  test("the letters depend on how wide the figure is", () => {
    // Four digits and a mark: 4 × 0.62 + 0.32.
    expect(html("12.50")).toContain("max(0.75rem, min(1em, calc(100cqi / 2.80)))");
    expect(html("12.50", 0.6875)).toContain("max(0.6875rem,");
  });

  test("two amounts can go below each other, one stays whole", () => {
    const both = html(["€850.00 +", "COP 29,257,500.00"]);
    expect(both.match(/whitespace-nowrap/g)).toHaveLength(2);
    expect(both).toContain("€850.00 +</span> <span");
    expect(both.replace(/<[^>]+>/g, "")).toBe("€850.00 + COP 29,257,500.00");
  });
});
