import { describe, expect, test } from "bun:test";
import { earliestToday, formatDateStr, latestToday } from "../utils/date";

describe("formatDateStr", () => {
  test("formats DD.MM.YYYY", () => {
    expect(formatDateStr("2026-11-26", "DD.MM.YYYY")).toBe("26.11.2026");
  });

  test("reads the pattern in lower case the same", () => {
    expect(formatDateStr("2026-03-01", "dd.MM.yyyy")).toBe("01.03.2026");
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
      // Without a TZ, `bun test` runs in UTC. Deleting it here would run every
      // file after this one in the machine's own time zone.
      process.env.TZ = original ?? "UTC";
    }
  });

  test("returns non-date text unchanged", () => {
    expect(formatDateStr("next week", "DD.MM.YYYY")).toBe("next week");
  });

  test("uses the locale when there is no date format", () => {
    expect(formatDateStr("2026-03-01", undefined, "de-DE")).toBe("1. März 2026");
  });

  test("falls back to en-US for an unknown locale", () => {
    expect(formatDateStr("2026-11-26", undefined, "xx_YY")).toBe("Nov 26, 2026");
  });

  test("lets an explicit format win over the locale", () => {
    expect(formatDateStr("2026-11-26", "DD.MM.YYYY", "en-US")).toBe("26.11.2026");
  });
});

describe("earliestToday / latestToday", () => {
  test("give the earliest and the latest day it is anywhere on earth", () => {
    const now = new Date("2026-12-31T11:00:00Z");
    expect(earliestToday(now)).toBe("2026-12-30");
    expect(latestToday(now)).toBe("2027-01-01");
  });
});
