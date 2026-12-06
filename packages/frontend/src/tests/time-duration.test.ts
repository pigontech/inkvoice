import { describe, expect, test } from "bun:test";
import { formatDurationInput, parseDuration } from "@/plugins/time-tracker/duration";

describe("parseDuration", () => {
  test("decimal hours, with a point or a comma", () => {
    expect(parseDuration("1.5")).toBe(5400);
    expect(parseDuration("1,5")).toBe(5400);
    expect(parseDuration(".25")).toBe(900);
    expect(parseDuration("2")).toBe(7200);
  });

  test("hours and minutes with a colon", () => {
    expect(parseDuration("1:30")).toBe(5400);
    expect(parseDuration("0:45")).toBe(2700);
    expect(parseDuration("10:05")).toBe(36300);
  });

  test("with units, in the app's languages", () => {
    expect(parseDuration("1h 30m")).toBe(5400);
    expect(parseDuration("1h30")).toBe(5400);
    expect(parseDuration("1H30M")).toBe(5400);
    expect(parseDuration("90m")).toBe(5400);
    expect(parseDuration("45 min")).toBe(2700);
    expect(parseDuration("2 hours")).toBe(7200);
    expect(parseDuration("1,5h")).toBe(5400);
    expect(parseDuration("1 Std 15 Min")).toBe(4500);
    expect(parseDuration("1sa 30dk")).toBe(5400);
  });

  test("zero is a number, nonsense is null", () => {
    expect(parseDuration("0")).toBe(0);
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("abc")).toBeNull();
    expect(parseDuration("1:75")).toBeNull();
    expect(parseDuration("1.5.2")).toBeNull();
    expect(parseDuration("-1")).toBeNull();
  });
});

test("formatDurationInput rounds to the minute", () => {
  expect(formatDurationInput(5400)).toBe("1:30");
  expect(formatDurationInput(1234)).toBe("0:21");
  expect(formatDurationInput(36000)).toBe("10:00");
});
