import { describe, expect, test } from "bun:test";
import { ApiError } from "../api/client";
import { createT } from "../i18n";
import {
  appCodeDigits,
  groupKey,
  isAppCode,
  lockEnd,
  recoveryCodesText,
  twoFactorChallenge,
  twoFactorError,
} from "../lib/two-factor";

const t = createT("en");
const refusal = (status: number, code?: string, data?: unknown) =>
  new ApiError("From the server", status, undefined, code, data);

describe("the code from the app", () => {
  test("is what is left without spaces and other characters", () => {
    expect(appCodeDigits("123 456")).toBe("123456");
    expect(appCodeDigits(" 123-456 ")).toBe("123456");
    expect(appCodeDigits("1234567")).toBe("123456");
    expect(appCodeDigits("abc")).toBe("");
  });

  test("is complete with six digits", () => {
    expect(isAppCode("123456")).toBe(true);
    expect(isAppCode("12345")).toBe(false);
  });
});

test("the key is shown in groups of four", () => {
  expect(groupKey("ABCDEFGHIJKL")).toBe("ABCD EFGH IJKL");
});

describe("twoFactorChallenge", () => {
  test("reads the challenge of a sign-in that needs a code", () => {
    expect(twoFactorChallenge(refusal(403, "TWO_FACTOR_REQUIRED", { challenge: "abc" }))).toBe(
      "abc",
    );
  });

  test("is null for any other error", () => {
    for (const err of [
      refusal(401),
      refusal(403, "FORBIDDEN", { challenge: "abc" }),
      refusal(403, "TWO_FACTOR_REQUIRED"),
      new Error("Failed to fetch"),
      null,
    ]) {
      expect(twoFactorChallenge(err)).toBeNull();
    }
  });
});

describe("twoFactorError", () => {
  test("has a text of its own for each refusal", () => {
    const texts = [
      refusal(401, "INVALID_CODE"),
      refusal(403, "WRONG_PASSWORD"),
      refusal(403, "BROWSER_SESSION_ONLY"),
      refusal(403, "DEMO_TWO_FACTOR_OFF"),
      refusal(409, "TWO_FACTOR_ON"),
      refusal(409, "SETUP_NOT_STARTED"),
      refusal(429),
    ].map((err) => twoFactorError(err, t));
    expect(new Set(texts).size).toBe(texts.length);
    for (const text of texts) {
      expect(text).not.toBe("From the server");
      expect(text).not.toContain("two_factor.");
    }
  });

  test("says when app codes work again", () => {
    const text = twoFactorError(refusal(429, "CODE_LOCKED", { retry_after: 900 }), t);
    expect(text).toContain(lockEnd(900));
  });

  test("leaves other errors to the usual texts", () => {
    expect(twoFactorError(refusal(500, "INTERNAL_ERROR"), t)).toBe(t("common.error_server"));
  });
});

test("lockEnd gives the time, and the date when it is another day", () => {
  const noon = new Date(2026, 5, 1, 12, 0);
  expect(lockEnd(15 * 60, noon)).toMatch(/12:15/);
  expect(lockEnd(15 * 60, noon)).not.toContain("2026");
  expect(lockEnd(24 * 3600, noon)).toMatch(/2026.*12:00/);
});

test("the file with the recovery codes says whose they are", () => {
  const text = recoveryCodesText(["aaaa-bbbb-cccc", "dddd-eeee-ffff"], "maria · example.com", t);
  const lines = text.split("\r\n");
  expect(lines[0]).toBe("Inkvoice: Recovery codes");
  expect(lines).toContain("maria · example.com");
  expect(lines).toContain("aaaa-bbbb-cccc");
  expect(lines).toContain("dddd-eeee-ffff");
});
