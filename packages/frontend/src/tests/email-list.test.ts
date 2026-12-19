import { describe, expect, test } from "bun:test";
import { parseAddressList } from "../lib/email-list";

describe("parseAddressList", () => {
  test("splits on commas, semicolons and spaces, without repeats", () => {
    expect(parseAddressList("a@x.com, b@y.org;c@z.net  A@x.com")).toEqual([
      "a@x.com",
      "b@y.org",
      "c@z.net",
    ]);
  });

  test("an empty field is an empty list", () => {
    expect(parseAddressList("  ")).toEqual([]);
  });

  test("one bad address fails the list", () => {
    expect(parseAddressList("a@x.com, boss@draft")).toBeNull();
    expect(parseAddressList("Ann <a@x.com>")).toBeNull();
  });

  test("an empty domain part or an overlong address fails the list", () => {
    expect(parseAddressList("a@mail.x.co.uk")).toEqual(["a@mail.x.co.uk"]);
    expect(parseAddressList("a@x..com")).toBeNull();
    expect(parseAddressList(`${"a".repeat(249)}@x.com`)).toBeNull();
  });
});
