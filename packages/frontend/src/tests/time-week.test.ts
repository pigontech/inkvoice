import { afterAll, describe, expect, test } from "bun:test";
import type { TtTimeEntry } from "@/plugins/time-tracker/api";
import { byCell, dayOfEntry, isTypable, rangeBounds, weekDays } from "@/plugins/time-tracker/week";

const zone = process.env.TZ;
afterAll(() => {
  process.env.TZ = zone ?? "";
  if (zone === undefined) delete process.env.TZ;
});

const entry = (over: Partial<TtTimeEntry>) =>
  ({
    project_id: "p",
    started_at: "2026-03-02T12:00:00.000Z",
    ended_at: "2026-03-02T13:00:00.000Z",
    duration_seconds: 3600,
    entry_day: null,
    is_billed: 0,
    ...over,
  }) as TtTimeEntry;

describe("weekDays", () => {
  test("starts on the day weeks start on, over a clock change and a new year", () => {
    const week = ["23", "24", "25", "26", "27", "28", "29"].map((d) => `2026-03-${d}`);
    for (const day of week) expect(weekDays(day, 1)).toEqual(week);
    expect(weekDays("2026-03-29", 0)[0]).toBe("2026-03-29");
    expect(weekDays("2026-03-28", 0)[0]).toBe("2026-03-22");
    expect(weekDays("2026-03-27", 6)[0]).toBe("2026-03-21");
    expect(weekDays("2027-01-01", 1)).toContain("2026-12-28");
  });
});

describe("the day of an entry", () => {
  test("is its own in every time zone, or the one it started on there", () => {
    const own = entry({ entry_day: "2026-03-02" });
    const late = entry({ started_at: "2026-03-02T21:30:00.000Z" });
    const days = ["Europe/Istanbul", "America/Los_Angeles", "Pacific/Kiritimati"].map((tz) => {
      process.env.TZ = tz;
      return [dayOfEntry(own), dayOfEntry(late)];
    });
    expect(days).toEqual([
      ["2026-03-02", "2026-03-03"],
      ["2026-03-02", "2026-03-02"],
      ["2026-03-02", "2026-03-03"],
    ]);
  });

  test("a period runs from local midnight to local midnight and names the time zone", () => {
    process.env.TZ = "Europe/Berlin";
    // 23 hours: the clocks change that night.
    const { from, to } = rangeBounds({ from: "2026-03-29", to: "2026-03-29" });
    expect([from, to]).toEqual(["2026-03-28T23:00:00.000Z", "2026-03-29T21:59:59.999Z"]);
    expect(rangeBounds({}).from).toBeUndefined();
    expect(rangeBounds({}).time_zone).toBeString();
  });
});

test("a cell takes typed hours when it is empty or has one entry that can change", () => {
  const cells = byCell([
    entry({ entry_day: "2026-03-02" }),
    entry({ entry_day: "2026-03-02", project_id: "q" }),
    entry({ entry_day: "2026-03-02", project_id: "q" }),
  ]);
  expect(isTypable(cells.get("p|2026-03-02")!)).toBe(true);
  expect(isTypable(cells.get("q|2026-03-02")!)).toBe(false);
  expect(isTypable([])).toBe(true);
  expect(isTypable([entry({ is_billed: 1 })])).toBe(false);
  expect(isTypable([entry({ ended_at: null, duration_seconds: null })])).toBe(false);
});
