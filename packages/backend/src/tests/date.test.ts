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

describe("a format with the name of the month", () => {
  const FORMATS = ["MMM D, YYYY", "D MMM YYYY", "MMMM D, YYYY", "D MMMM YYYY"];

  test.each([
    ["en", ["Dec 31, 2026", "31 Dec 2026", "December 31, 2026", "31 December 2026"]],
    ["de", ["31. Dez. 2026", "31. Dez. 2026", "31. Dezember 2026", "31. Dezember 2026"]],
    ["tr", ["31 Ara 2026", "31 Ara 2026", "31 Aralık 2026", "31 Aralık 2026"]],
    ["es", ["31 dic 2026", "31 dic 2026", "31 de diciembre de 2026", "31 de diciembre de 2026"]],
    ["fr", ["31 déc. 2026", "31 déc. 2026", "31 décembre 2026", "31 décembre 2026"]],
  ] as const)("is written as %s writes it", (language, dates) => {
    const written = FORMATS.map((f) => formatDateStr("2026-12-31", f, undefined, language));
    expect(written).toEqual([...dates]);
  });

  test("has no zero before the day, unless the format asks for one", () => {
    expect(formatDateStr("2026-03-01", "D MMMM YYYY")).toBe("1 March 2026");
    expect(formatDateStr("2026-03-01", "dd MMM yyyy")).toBe("01 Mar 2026");
  });

  test("goes by the language of the words, not by the locale of the amounts", () => {
    expect(formatDateStr("2026-12-31", "D MMM YYYY", "nl-NL")).toBe("31 Dec 2026");
    expect(formatDateStr("2026-12-31", "D MMM YYYY", "fr-FR", "de")).toBe("31. Dez. 2026");
  });

  test("leaves a format with digits only, and none at all, as they are", () => {
    const digits = (format?: string) => formatDateStr("2026-03-01", format, undefined, "de");
    expect(
      ["YYYY-MM-DD", "DD.MM.YYYY", "DD/MM/YYYY", "DD-MM-YYYY", "MM/DD/YYYY", "dd.MM.yyyy"].map(
        digits,
      ),
    ).toEqual(["2026-03-01", "01.03.2026", "01/03/2026", "01-03-2026", "03/01/2026", "01.03.2026"]);
    expect(digits()).toBe("Mar 1, 2026");
  });
});

describe("earliestToday / latestToday", () => {
  test("give the earliest and the latest day it is anywhere on earth", () => {
    const now = new Date("2026-12-31T11:00:00Z");
    expect(earliestToday(now)).toBe("2026-12-30");
    expect(latestToday(now)).toBe("2027-01-01");
  });
});
