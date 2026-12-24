// "Today" for date inputs and due-date checks is the user's local calendar
// day. Istanbul (UTC+3) shows the bug the UTC date had: at 01:30 local time
// UTC is still on the day before.

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import {
  addDaysIso,
  advanceRunDate,
  dueRuns,
  savedRun,
  todayIso,
  toLocalIsoDate,
  upcomingRuns,
} from "@/lib/date";

const originalTz = process.env.TZ;

beforeAll(() => {
  process.env.TZ = "Europe/Istanbul";
});

afterAll(() => {
  setSystemTime();
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe("todayIso", () => {
  test("after local midnight it is already the new day", () => {
    setSystemTime(new Date("2026-11-27T22:30:00Z")); // 01:30 on Nov 28 in Istanbul
    expect(todayIso()).toBe("2026-11-28");
  });

  test("late in the evening it is still the same day", () => {
    setSystemTime(new Date("2026-11-28T20:59:00Z")); // 23:59 on Nov 28 in Istanbul
    expect(todayIso()).toBe("2026-11-28");
  });

  test("a year turns over on the local clock", () => {
    setSystemTime(new Date("2026-12-31T21:30:00Z")); // 00:30 on Jan 1 in Istanbul
    expect(todayIso()).toBe("2027-01-01");
  });
});

describe("toLocalIsoDate and addDaysIso", () => {
  test("format local calendar fields and add whole days", () => {
    expect(toLocalIsoDate(new Date(2026, 1, 28))).toBe("2026-02-28");
    expect(addDaysIso("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDaysIso("2026-12-31", 1)).toBe("2027-01-01");
  });
});

test("only monthly and yearly schedules keep the day they started on", () => {
  const schedule = { next_run_date: "2027-01-21", run_day: 31 };
  expect(savedRun({ ...schedule, frequency: "weekly" })).toBeNull();
  expect(savedRun({ ...schedule, frequency: "daily" })).toBeNull();
  for (const frequency of ["monthly", "yearly"]) {
    expect(savedRun({ ...schedule, frequency })).toEqual({ date: "2027-01-21", day: 31 });
  }
});

describe("advanceRunDate", () => {
  test("matches the server's schedule arithmetic", () => {
    expect(advanceRunDate("2026-12-30", "daily", 3)).toBe("2027-01-02");
    expect(advanceRunDate("2026-12-28", "weekly", 2)).toBe("2027-01-11");
    expect(advanceRunDate("2026-01-31", "monthly", 1)).toBe("2026-02-28");
    expect(advanceRunDate("2028-01-31", "monthly", 1)).toBe("2028-02-29");
    expect(advanceRunDate("2026-11-30", "monthly", 3)).toBe("2027-02-28");
    expect(advanceRunDate("2026-12-31", "monthly", 1)).toBe("2027-01-31");
    expect(advanceRunDate("2028-02-29", "yearly", 1)).toBe("2029-02-28");
  });
});

describe("the runs of a schedule that keeps the day it started on", () => {
  test("a shorter month does not move the ones after it", () => {
    expect(advanceRunDate("2026-02-28", "monthly", 1, 31)).toBe("2026-03-31");
    expect(upcomingRuns("2026-02-28", "monthly", 1, "", 3, 31).dates).toEqual([
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
  });

  test("the ones due already are counted, until the end", () => {
    const due = (end: string, today: string) => dueRuns("2026-01-31", "monthly", 1, end, today, 31);
    expect(due("", "2026-01-30")).toBe(0);
    expect(due("", "2026-01-31")).toBe(1);
    expect(due("", "2026-03-30")).toBe(2);
    expect(due("", "2026-03-31")).toBe(3);
    expect(due("2026-02-28", "2026-12-01")).toBe(2);
    expect(dueRuns("", "monthly", 1, "", "2026-12-01")).toBe(0);
    expect(dueRuns("2026-01-31", "monthly", 0, "", "2026-12-01")).toBe(0);
  });
});

describe("upcomingRuns", () => {
  test("lists the next three runs", () => {
    expect(upcomingRuns("2026-01-31", "monthly", 1, "")).toEqual({
      dates: ["2026-01-31", "2026-02-28", "2026-03-31"],
      ends: false,
    });
  });

  test("stops at the end date, which the last run may fall on", () => {
    expect(upcomingRuns("2026-12-07", "weekly", 1, "2026-12-14")).toEqual({
      dates: ["2026-12-07", "2026-12-14"],
      ends: true,
    });
    expect(upcomingRuns("2026-12-07", "yearly", 1, "2026-12-07")).toEqual({
      dates: ["2026-12-07"],
      ends: true,
    });
  });

  test("ends only when the last listed run is the schedule's last", () => {
    expect(upcomingRuns("2026-12-07", "daily", 2, "2026-12-14").ends).toBe(false);
    expect(upcomingRuns("2026-12-07", "daily", 2, "2026-12-12").ends).toBe(true);
  });
});
