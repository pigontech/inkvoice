import { describe, expect, test } from "bun:test";
import { statementPeriod } from "../lib/statement-period";

describe("statementPeriod", () => {
  test("this year runs from the start of the year to today", () => {
    expect(statementPeriod("this-year", 1, "2026-12-06")).toEqual({
      from: "2026-01-01",
      to: "2026-12-06",
    });
  });

  test("last year is the whole year before", () => {
    expect(statementPeriod("last-year", 1, "2026-12-06")).toEqual({
      from: "2025-01-01",
      to: "2025-12-31",
    });
  });

  test("the last 12 months end today", () => {
    expect(statementPeriod("last-12-months", 1, "2026-12-06")).toEqual({
      from: "2025-12-07",
      to: "2026-12-06",
    });
    expect(statementPeriod("last-12-months", 1, "2026-01-01")).toEqual({
      from: "2025-01-02",
      to: "2026-01-01",
    });
  });

  test("years follow a fiscal year that starts in April", () => {
    expect(statementPeriod("this-year", 4, "2026-12-06")).toEqual({
      from: "2026-04-01",
      to: "2026-12-06",
    });
    expect(statementPeriod("last-year", 4, "2026-02-10")).toEqual({
      from: "2024-04-01",
      to: "2025-03-31",
    });
  });
});
