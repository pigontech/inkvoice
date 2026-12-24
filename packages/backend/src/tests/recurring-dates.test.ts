import { describe, expect, test } from "bun:test";
import { advanceDate } from "../services/recurring.service";

describe("recurring run dates", () => {
  test("days and weeks", () => {
    expect(advanceDate("2026-12-30", "daily", 3)).toBe("2027-01-02");
    expect(advanceDate("2026-12-28", "weekly", 2)).toBe("2027-01-11");
  });

  test("months keep the day, or take the last day of a shorter month", () => {
    expect(advanceDate("2026-01-15", "monthly", 1)).toBe("2026-02-15");
    expect(advanceDate("2026-01-31", "monthly", 1)).toBe("2026-02-28");
    expect(advanceDate("2028-01-31", "monthly", 1)).toBe("2028-02-29");
    expect(advanceDate("2026-03-31", "monthly", 1)).toBe("2026-04-30");
    expect(advanceDate("2026-11-30", "monthly", 3)).toBe("2027-02-28");
    expect(advanceDate("2026-12-31", "monthly", 1)).toBe("2027-01-31");
  });

  test("with the day it started on, a schedule is back on it in the next longer month", () => {
    expect(advanceDate("2026-02-28", "monthly", 1)).toBe("2026-03-28");
    expect(advanceDate("2026-02-28", "monthly", 1, 31)).toBe("2026-03-31");
    expect(advanceDate("2029-02-28", "yearly", 3, 29)).toBe("2032-02-29");
    expect(advanceDate("2026-02-28", "weekly", 1, 31)).toBe("2026-03-07");
  });

  test("years keep the day, and 29 February falls back to the 28th", () => {
    expect(advanceDate("2026-06-01", "yearly", 1)).toBe("2027-06-01");
    expect(advanceDate("2028-02-29", "yearly", 1)).toBe("2029-02-28");
    expect(advanceDate("2028-02-29", "yearly", 4)).toBe("2032-02-29");
  });
});
