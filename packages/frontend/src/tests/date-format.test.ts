// Date fields show and read dates in the business date format from Settings.

import { describe, expect, test } from "bun:test";
import {
  addMonthsIso,
  daysInMonth,
  formatIsoDate,
  parseDateText,
  presetDate,
  weekStart,
} from "@/lib/date-format";

describe("formatIsoDate", () => {
  test("writes the date in the pattern from Settings or onboarding", () => {
    expect(formatIsoDate("2026-12-31", "DD.MM.YYYY")).toBe("31.12.2026");
    expect(formatIsoDate("2026-12-31", "dd.MM.yyyy")).toBe("31.12.2026");
    expect(formatIsoDate("2026-03-04", "MM/DD/YYYY")).toBe("03/04/2026");
    expect(formatIsoDate("2026-03-04", "YYYY-MM-DD")).toBe("2026-03-04");
  });

  test("leaves anything that is not a date alone", () => {
    expect(formatIsoDate("", "DD.MM.YYYY")).toBe("");
    expect(formatIsoDate("soon", "DD.MM.YYYY")).toBe("soon");
  });
});

describe("parseDateText", () => {
  test("reads the fields in the order of the pattern", () => {
    expect(parseDateText("24.12.2026", "DD.MM.YYYY")).toBe("2026-12-24");
    expect(parseDateText("12/24/2026", "MM/DD/YYYY")).toBe("2026-12-24");
    expect(parseDateText("24.12.2026", "dd.MM.yyyy")).toBe("2026-12-24");
  });

  test("takes any separator and a two-digit year", () => {
    expect(parseDateText("24-12-26", "DD.MM.YYYY")).toBe("2026-12-24");
    expect(parseDateText("1 2 2027", "DD.MM.YYYY")).toBe("2027-02-01");
  });

  test("reads ISO dates whatever the pattern", () => {
    expect(parseDateText("2026-12-24", "DD.MM.YYYY")).toBe("2026-12-24");
    expect(parseDateText("2026/1/5", "MM/DD/YYYY")).toBe("2026-01-05");
  });

  test("refuses text that is not a real date", () => {
    expect(parseDateText("", "DD.MM.YYYY")).toBeNull();
    expect(parseDateText("31.02.2026", "DD.MM.YYYY")).toBeNull();
    expect(parseDateText("12.13.2026", "DD.MM.YYYY")).toBeNull();
    expect(parseDateText("24.12", "DD.MM.YYYY")).toBeNull();
    expect(parseDateText("24.12.202", "DD.MM.YYYY")).toBeNull();
  });

  test("knows leap years", () => {
    expect(parseDateText("29.02.2028", "DD.MM.YYYY")).toBe("2028-02-29");
    expect(parseDateText("29.02.2026", "DD.MM.YYYY")).toBeNull();
  });
});

describe("month arithmetic", () => {
  test("daysInMonth", () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2026, 12)).toBe(31);
  });

  test("addMonthsIso keeps the day where the month has it", () => {
    expect(addMonthsIso("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsIso("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonthsIso("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonthsIso("2026-06-30", 12)).toBe("2027-06-30");
  });
});

describe("presetDate", () => {
  const today = "2026-12-06";
  test("counts from today", () => {
    expect(presetDate("today", today)).toBe("2026-12-06");
    expect(presetDate("yesterday", today)).toBe("2026-12-05");
    expect(presetDate("in_7_days", today)).toBe("2026-12-13");
    expect(presetDate("in_14_days", today)).toBe("2026-12-20");
    expect(presetDate("in_30_days", today)).toBe("2027-01-05");
    expect(presetDate("end_of_month", today)).toBe("2026-12-31");
    expect(presetDate("start_of_next_month", today)).toBe("2027-01-01");
  });
});

describe("weekStart", () => {
  test("starts the week where the business is", () => {
    expect(weekStart("de-DE")).toBe(1);
    expect(weekStart("tr-TR")).toBe(1);
    expect(weekStart("en-US")).toBe(0);
  });
});
