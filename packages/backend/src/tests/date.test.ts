import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { earliestToday, formatDateStr, latestToday } from "../utils/date";

describe("formatDateStr", () => {
  test("formats DD.MM.YYYY", () => {
    expect(formatDateStr("2026-11-26", "DD.MM.YYYY")).toBe("26.11.2026");
  });

  test("formats MM/DD/YYYY", () => {
    expect(formatDateStr("2026-11-26", "MM/DD/YYYY")).toBe("11/26/2026");
  });

  test("does not shift the day in a timezone behind UTC", () => {
    const original = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      expect(formatDateStr("2026-11-26", "DD.MM.YYYY")).toBe("26.11.2026");
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  test("returns non-date text unchanged", () => {
    expect(formatDateStr("next week", "DD.MM.YYYY")).toBe("next week");
  });

  test("falls back to en-US for an unknown locale", () => {
    expect(formatDateStr("2026-11-26", undefined, "xx_YY")).toBe("Nov 26, 2026");
  });

  test("lets an explicit format win over the locale", () => {
    expect(formatDateStr("2026-11-26", "DD.MM.YYYY", "en-US")).toBe("26.11.2026");
  });
});

describe("earliestToday / latestToday", () => {
  afterEach(() => {
    setSystemTime();
  });

  test("returns the local day bounds for the fixed now", () => {
    setSystemTime(new Date("2026-11-26T12:00:00"));
    expect(earliestToday()).toBe(new Date(2026, 10, 26).getTime());
    expect(latestToday()).toBe(new Date(2026, 10, 26, 23, 59, 59, 999).getTime());
  });
});
