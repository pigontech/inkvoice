import { describe, expect, test } from "bun:test";
import { parseAddressList, pickedAddresses } from "../lib/email-list";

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

describe("pickedAddresses", () => {
  const picked = (email: string, extras: string, picks: string) =>
    pickedAddresses(email, extras, picks).picked;

  test("is the main address when none is picked, else the picked ones, main first", () => {
    expect(picked("a@x.com", "b@x.com, c@x.com", "")).toEqual(["a@x.com"]);
    expect(picked("a@x.com", "b@x.com, c@x.com", "c@x.com")).toEqual(["c@x.com"]);
    expect(picked("a@x.com", "b@x.com, c@x.com", "c@x.com, A@x.com")).toEqual([
      "a@x.com",
      "c@x.com",
    ]);
    expect(picked("", "b@x.com, c@x.com", "")).toEqual([]);
  });

  test("a picked address that was changed or removed gives way to the main one", () => {
    expect(picked("new@x.com", "b@x.com", "a@x.com, b@x.com")).toEqual(["new@x.com", "b@x.com"]);
    expect(picked("a@x.com", "c@x.com", "b@x.com")).toEqual(["a@x.com"]);
  });

  test("lists what is typed so far, without unfinished addresses and repeats", () => {
    const { addresses } = pickedAddresses("a@x.com", "b@x.com, A@x.com, boss@dra", "");
    expect(addresses).toEqual(["a@x.com", "b@x.com"]);
    expect(pickedAddresses("a@", "b@x.com", "").addresses).toEqual(["b@x.com"]);
  });
});
