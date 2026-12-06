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
});
