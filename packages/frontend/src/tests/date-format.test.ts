// Date fields show and read dates in the business date format from Settings.

import { describe, expect, test } from "bun:test";
import {
  addMonthsIso,
  daysInMonth,
  fieldDateFormat,
  formatIsoDate,
  formatNamedMonth,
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

describe("a format with the name of the month", () => {
  const FORMATS = ["MMM D, YYYY", "D MMM YYYY", "MMMM D, YYYY", "D MMMM YYYY"];

  test.each([
    ["en", ["Dec 31, 2026", "31 Dec 2026", "December 31, 2026", "31 December 2026"]],
    ["de", ["31. Dez. 2026", "31. Dez. 2026", "31. Dezember 2026", "31. Dezember 2026"]],
    ["tr", ["31 Ara 2026", "31 Ara 2026", "31 Aralık 2026", "31 Aralık 2026"]],
    ["es", ["31 dic 2026", "31 dic 2026", "31 de diciembre de 2026", "31 de diciembre de 2026"]],
    ["fr", ["31 déc. 2026", "31 déc. 2026", "31 décembre 2026", "31 décembre 2026"]],
  ] as const)("is written as %s writes it", (language, dates) => {
    const day = new Date(2026, 11, 31);
    expect(FORMATS.map((f) => formatNamedMonth(day, f, language))).toEqual([...dates]);
  });

  test("gives a date field digits in its order, as the region writes them", () => {
    const fields = (region?: string) =>
      ["D MMM YYYY", "MMMM D, YYYY"].map((f) => fieldDateFormat(f, region, "en"));
    expect(fields("de-DE")).toEqual(["DD.MM.YYYY", "MM/DD/YYYY"]);
    expect(fields("nl-NL")).toEqual(["DD-MM-YYYY", "MM/DD/YYYY"]);
    expect(fields("en-US")).toEqual(["DD/MM/YYYY", "MM/DD/YYYY"]);
    // The year comes first there, and a region that Settings doesn't list has its own digits too.
    expect(fields("sv-SE")).toEqual(["DD/MM/YYYY", "MM/DD/YYYY"]);
    expect(fields("de-LI")).toEqual(["DD.MM.YYYY", "MM/DD/YYYY"]);
    for (const region of [undefined, "", "de", "xx-YY", "de-"]) {
      expect(fields(region)).toEqual(["DD/MM/YYYY", "MM/DD/YYYY"]);
    }
  });

  test("but where the month is not written first, the region's own digits", () => {
    const monthFirst = {
      "de-DE": "DD.MM.YYYY",
      "tr-TR": "DD.MM.YYYY",
      "fr-FR": "DD/MM/YYYY",
      "fr-CA": "YYYY-MM-DD",
      "en-US": "MM/DD/YYYY",
      "": "MM/DD/YYYY",
    };
    for (const language of ["de", "tr", "es", "fr"] as const) {
      for (const [region, digits] of Object.entries(monthFirst)) {
        for (const format of ["MMM D, YYYY", "MMMM D, YYYY"]) {
          expect(fieldDateFormat(format, region, language)).toBe(digits);
          expect(fieldDateFormat(format, region, "en")).toBe("MM/DD/YYYY");
        }
        // With the day first every language has the same order.
        for (const format of ["D MMM YYYY", "D MMMM YYYY"]) {
          const digits = fieldDateFormat(format, region, language);
          expect(digits).toStartWith("DD");
          expect(digits).toBe(fieldDateFormat(format, region, "en"));
        }
      }
      expect(fieldDateFormat("MMM D, YYYY", undefined, language)).toBe("MM/DD/YYYY");
    }
  });

  test("a typed date is read in that order", () => {
    const read = (text: string, format: string, language: "en" | "de") =>
      parseDateText(text, fieldDateFormat(format, "de-DE", language));
    expect(read("3.4.2026", "D MMMM YYYY", "en")).toBe("2026-04-03");
    expect(read("3/4/2026", "MMM D, YYYY", "en")).toBe("2026-03-04");
    expect(read("05.12.2026", "MMM D, YYYY", "de")).toBe("2026-12-05");
  });

  test("a format with digits is that of the field", () => {
    for (const format of ["YYYY-MM-DD", "DD.MM.YYYY", "MM/DD/YYYY", "dd.MM.yyyy"]) {
      expect(fieldDateFormat(format, "en-US", "en")).toBe(format);
      expect(fieldDateFormat(format, "tr-TR", "de")).toBe(format);
    }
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
