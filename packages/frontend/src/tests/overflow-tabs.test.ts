import { describe, expect, test } from "bun:test";
import { fitTabCount, keepOrder } from "@/components/shared/OverflowTabsList";

// Five tabs 50px wide. As the selected label in the menu slot the last one
// needs 130px; "More" needs 40px.
const tabs = [50, 50, 50, 50, 50];
const slots = [70, 70, 70, 70, 130];
const more = 40;

describe("fitTabCount", () => {
  test("shows every tab when they all fit", () => {
    expect(fitTabCount(tabs, slots, more, 250, 0)).toBe(5);
  });

  test("keeps room for the More menu", () => {
    // 4 tabs (200) + More (40) = 240.
    expect(fitTabCount(tabs, slots, more, 245, 0)).toBe(4);
    expect(fitTabCount(tabs, slots, more, 239, 0)).toBe(3);
  });

  test("sizes the slot for a selected tab that sits in the menu", () => {
    // 2 tabs (100) + the selected label (130) = 230.
    expect(fitTabCount(tabs, slots, more, 245, 4)).toBe(2);
  });

  test("selecting a tab in front never changes what fits", () => {
    for (const selected of [0, 1, 2, 3]) {
      expect(fitTabCount(tabs, slots, more, 245, selected)).toBe(4);
    }
  });

  test("returns zero when only the menu fits", () => {
    expect(fitTabCount(tabs, slots, more, 30, 0)).toBe(0);
  });
});

describe("keepOrder", () => {
  test("keeps the row order when no tab has a priority", () => {
    expect(keepOrder([undefined, undefined, undefined])).toEqual([0, 1, 2]);
  });

  test("a tab with a lower priority outlasts the tabs in front of it", () => {
    // The invoice statuses: All, Draft, Sent, Paid, Partial, Overdue, Voided,
    // Complete, with Overdue kept right after All.
    expect(keepOrder([0, 2, 3, 4, 5, 1, 6, 7])).toEqual([0, 5, 1, 2, 3, 4, 6, 7]);
  });

  test("equal priorities keep the row order", () => {
    expect(keepOrder([1, 0, 1, 0])).toEqual([1, 3, 0, 2]);
  });
});
