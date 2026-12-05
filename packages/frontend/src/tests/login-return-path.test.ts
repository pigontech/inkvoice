import { describe, expect, test } from "bun:test";
import { returnPath } from "@/pages/Login";

describe("returnPath", () => {
  test("goes back to the page that asked for a sign-in", () => {
    expect(returnPath({ from: "/exports/monthly/2026-11?format=datev" })).toBe(
      "/exports/monthly/2026-11?format=datev",
    );
  });

  test("goes home without a page, or for one outside this app", () => {
    expect(returnPath(null)).toBe("/");
    expect(returnPath({})).toBe("/");
    expect(returnPath({ from: 42 })).toBe("/");
    expect(returnPath({ from: "https://evil.example/" })).toBe("/");
    expect(returnPath({ from: "//evil.example/" })).toBe("/");
    expect(returnPath({ from: "/\\evil.example/" })).toBe("/");
    expect(returnPath({ from: "/login" })).toBe("/");
  });
});
