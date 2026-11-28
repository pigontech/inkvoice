// "Today" for date inputs and due-date checks is the user's local calendar
// day. Istanbul (UTC+3) shows the bug the UTC date had: at 01:30 local time
// UTC is still on the day before.

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { addDaysIso, todayIso, toLocalIsoDate } from "@/lib/date";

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
