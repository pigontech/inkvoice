// The date filter on the invoice and quote lists: what each preset covers,
// how a stored range maps back to a preset, and how a range is labelled.

import { describe, expect, test } from "bun:test";
import {
  formatDateSpan,
  isValidRange,
  matchPreset,
  presetRange,
  weekStartsOn,
} from "@/lib/date-range";

const NOV_15_2026 = new Date(2026, 10, 15);

describe("presetRange", () => {
  test("months and quarters are calendar periods", () => {
    expect(presetRange("this-month", 1, NOV_15_2026)).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(presetRange("last-month", 1, NOV_15_2026)).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
    });
    expect(presetRange("this-quarter", 1, NOV_15_2026)).toEqual({
      from: "2026-10-01",
      to: "2026-12-31",
    });
    expect(presetRange("last-quarter", 1, NOV_15_2026)).toEqual({
      from: "2026-07-01",
      to: "2026-09-30",
    });
  });

  test("years follow the fiscal year start", () => {
    expect(presetRange("this-year", 1, NOV_15_2026)).toEqual({
      from: "2026-01-01",
      to: "2026-12-31",
    });
    expect(presetRange("this-year", 4, NOV_15_2026)).toEqual({
      from: "2026-04-01",
      to: "2027-03-31",
    });
    expect(presetRange("last-year", 4, NOV_15_2026)).toEqual({
      from: "2025-04-01",
      to: "2026-03-31",
    });
  });
});

test("last year on 29 February is the year before, also when a year starts in March", () => {
  expect(presetRange("last-year", 3, new Date(2028, 1, 29))).toEqual({
    from: "2026-03-01",
    to: "2027-02-28",
  });
});

describe("week presets", () => {
  // November 15, 2026 is a Sunday: the last day of a Monday week, the first
  // of a Sunday one.
  test("start on the given day", () => {
    expect(presetRange("this-week", 1, NOV_15_2026, 1)).toEqual({
      from: "2026-11-09",
      to: "2026-11-15",
    });
    expect(presetRange("this-week", 1, NOV_15_2026, 0)).toEqual({
      from: "2026-11-15",
      to: "2026-11-21",
    });
    expect(presetRange("last-week", 1, NOV_15_2026, 1)).toEqual({
      from: "2026-11-02",
      to: "2026-11-08",
    });
  });

  test("are matched back", () => {
    expect(matchPreset({ from: "2026-11-09", to: "2026-11-15" }, 1, NOV_15_2026, 1)).toBe(
      "this-week",
    );
    // A Sunday week: the same dates are no week at all.
    expect(matchPreset({ from: "2026-11-09", to: "2026-11-15" }, 1, NOV_15_2026, 0)).toBe("custom");
    expect(matchPreset({ from: "2026-11-08", to: "2026-11-14" }, 1, NOV_15_2026, 0)).toBe(
      "last-week",
    );
  });

  test("weeks start on Monday without week data", () => {
    expect(weekStartsOn("not a locale")).toBe(1);
    expect(weekStartsOn("de-DE")).toBe(1);
  });
});

describe("matchPreset", () => {
  test("no dates is all time", () => {
    expect(matchPreset({}, 1, NOV_15_2026)).toBe("all");
  });

  test("a range equal to a preset is that preset", () => {
    expect(matchPreset({ from: "2026-11-01", to: "2026-11-30" }, 1, NOV_15_2026)).toBe(
      "this-month",
    );
    expect(matchPreset({ from: "2026-04-01", to: "2027-03-31" }, 4, NOV_15_2026)).toBe("this-year");
  });

  test("anything else is custom, open ends included", () => {
    expect(matchPreset({ from: "2026-11-03", to: "2026-11-30" }, 1, NOV_15_2026)).toBe("custom");
    expect(matchPreset({ from: "2026-11-01" }, 1, NOV_15_2026)).toBe("custom");
    expect(matchPreset({ to: "2026-11-30" }, 1, NOV_15_2026)).toBe("custom");
  });
});

describe("isValidRange", () => {
  test("only a start after the end is invalid", () => {
    expect(isValidRange({ from: "2026-11-30", to: "2026-11-01" })).toBe(false);
    expect(isValidRange({ from: "2026-11-01", to: "2026-11-01" })).toBe(true);
    expect(isValidRange({ from: "2026-11-01" })).toBe(true);
    expect(isValidRange({ to: "2026-11-01" })).toBe(true);
    expect(isValidRange({})).toBe(true);
  });
});

describe("formatDateSpan", () => {
  test("joins the ends without an en or em dash", () => {
    const text = formatDateSpan("2026-11-01", "2026-11-30", "en-US");
    expect(text).toContain("2026");
    expect(text).not.toMatch(/[–—]/);
  });

  test("one day reads as a single date", () => {
    expect(formatDateSpan("2026-11-01", "2026-11-01", "en-US")).toBe("Nov 1, 2026");
  });
});
