// What a number field makes of what somebody types or pastes. A decimal comma
// used to be dropped, so 6,5 became 65.

import { afterAll, describe, expect, test } from "bun:test";
import { readNumber } from "@/lib/read-number";
import { decimalMark, setDisplayFormats } from "@/lib/utils";

const COMMA = "1.000,00";
const POINT = "1,000.00";

afterAll(() => setDisplayFormats(null));

describe("readNumber", () => {
  test.each([
    ["6,5", 6.5],
    ["6.5", 6.5],
    ["1,30", 1.3],
    ["0,125", 0.125],
    [",5", 0.5],
    [".5", 0.5],
    ["1,2345", 1.2345],
    ["1234,567", 1234.567],
    ["1.234,56", 1234.56],
    ["1,234.56", 1234.56],
    ["1.234.567,89", 1234567.89],
    ["1,234,567.89", 1234567.89],
    ["1,234,567", 1234567],
    ["1.234.567", 1234567],
    ["1.234", 1.234],
    ["1 234,56", 1234.56],
    ["1\u202f234,56", 1234.56],
    ["1\u00a0234.56", 1234.56],
    ["1'234.56", 1234.56],
    ["1\u2019234,56", 1234.56],
    ["-6,5", -6.5],
    ["450", 450],
    // On the way to a longer number, or with a key pressed twice.
    ["6,", 6],
    ["1.5,", 1.5],
    ["1..5", 1.5],
    ["1,,5", 1.5],
  ])("%s means the same in every number format", (text, value) => {
    for (const number_format of [COMMA, POINT]) {
      setDisplayFormats({ number_format });
      expect(readNumber(text)).toBe(value);
    }
  });

  test("one comma before three digits is what the workspace's number format makes of it", () => {
    for (const [number_format, value, long] of [
      [COMMA, 1.234, 123.456],
      ["1 000,00", 1.234, 123.456],
      [POINT, 1234, 123456],
    ] as const) {
      setDisplayFormats({ number_format });
      expect(readNumber("1,234")).toBe(value);
      expect(readNumber("123,456")).toBe(long);
    }
  });

  test("no number format set: the interface language's, here English", () => {
    setDisplayFormats(null);
    expect(decimalMark()).toBe(".");
    expect(readNumber("1,234")).toBe(1234);
  });

  test("no digit is no number", () => {
    for (const text of ["", ",", "-", " "]) expect(readNumber(text)).toBeNaN();
  });
});
