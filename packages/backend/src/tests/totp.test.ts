import { describe, expect, test } from "bun:test";
import { base32, generateTotpSecret, matchTotp, otpauthUrl, totpCode } from "../utils/totp";
import { base32Decode } from "./fixtures/authenticator";

// The key of the test vectors in RFC 4226 and RFC 6238 (SHA-1).
const RFC_KEY = Buffer.from("12345678901234567890");

describe("totpCode", () => {
  test("gives the codes of RFC 4226, appendix D", () => {
    const codes = Array.from({ length: 10 }, (_, counter) => totpCode(RFC_KEY, counter));
    expect(codes).toEqual([
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489",
    ]);
  });

  // The RFC lists eight digits; six are the last six of them.
  test.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("gives the code of RFC 6238, appendix B, at %d seconds", (seconds, code) => {
    expect(totpCode(RFC_KEY, Math.floor(seconds / 30))).toBe(code.slice(-6));
    expect(matchTotp(RFC_KEY, code.slice(-6), seconds * 1000)).toBe(Math.floor(seconds / 30));
  });
});

describe("matchTotp", () => {
  const now = 1_800_000_000_000;
  const step = now / 30_000;

  test("takes the step before and after, and says which one it was", () => {
    for (const offset of [-1, 0, 1]) {
      expect(matchTotp(RFC_KEY, totpCode(RFC_KEY, step + offset), now)).toBe(step + offset);
    }
  });

  test("refuses one step further", () => {
    expect(matchTotp(RFC_KEY, totpCode(RFC_KEY, step - 2), now)).toBeNull();
    expect(matchTotp(RFC_KEY, totpCode(RFC_KEY, step + 2), now)).toBeNull();
  });

  test("a step ends after 30 seconds", () => {
    const code = totpCode(RFC_KEY, step);
    expect(matchTotp(RFC_KEY, code, now + 59_999)).toBe(step);
    expect(matchTotp(RFC_KEY, code, now + 60_000)).toBeNull();
  });

  test("refuses what is not six digits", () => {
    for (const code of ["", "12345", "1234567", "abcdef", "12345٣"]) {
      expect(matchTotp(RFC_KEY, code, now)).toBeNull();
    }
  });
});

describe("the key", () => {
  // RFC 4648, section 10, without the padding.
  test.each([
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"],
  ])("base32 of %p is %p", (text, encoded) => {
    expect(base32(Buffer.from(text))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(text);
  });

  test("is 20 random bytes, 32 characters to type", () => {
    const secret = generateTotpSecret();
    expect(secret).toHaveLength(20);
    expect(base32(secret)).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateTotpSecret().equals(secret)).toBe(false);
  });
});

describe("otpauthUrl", () => {
  test("names Inkvoice and the user", () => {
    expect(otpauthUrl(RFC_KEY, "barış @ç:&?/x")).toBe(
      "otpauth://totp/Inkvoice:bar%C4%B1%C5%9F%20%40%C3%A7%3A%26%3F%2Fx" +
        `?secret=${base32(RFC_KEY)}&issuer=Inkvoice`,
    );
  });

  test.each([
    ["ASCII", "a".repeat(50)],
    ["an address", `${"long.name".repeat(6)}@example.com`],
    ["Turkish", "ğ".repeat(50)],
    ["emoji", "👩‍💻".repeat(20)],
  ])("stays within what the QR code can hold with a long name in %s", (_, username) => {
    const url = otpauthUrl(RFC_KEY, username);
    expect(Buffer.byteLength(url)).toBeLessThanOrEqual(213);
    // Cut between characters, so the link can still be read.
    const label = decodeURIComponent(new URL(url).pathname.split(":").pop() ?? "");
    expect(username.startsWith(label)).toBe(true);
    expect(label.length).toBeGreaterThan(0);
  });

  const label = (url: string) => decodeURIComponent(url.slice(0, url.indexOf("?")));

  // Some apps know an entry by its name alone: the second install with a user
  // "admin" would replace the key of the first.
  test("names the host too, with its port", () => {
    expect(otpauthUrl(RFC_KEY, "admin", "billing.example.com")).toBe(
      "otpauth://totp/Inkvoice:admin%20(billing.example.com)" +
        `?secret=${base32(RFC_KEY)}&issuer=Inkvoice`,
    );
    expect(label(otpauthUrl(RFC_KEY, "admin", "192.168.1.20:3000"))).toBe(
      "otpauth://totp/Inkvoice:admin (192.168.1.20:3000)",
    );
    expect(otpauthUrl(RFC_KEY, "admin", "[::1]:3000")).toContain(
      "/Inkvoice:admin%20(%5B%3A%3A1%5D%3A3000)?",
    );
  });

  test("cuts a long name, not the host", () => {
    const username = `${"long.name".repeat(15)}@example.com`;
    const url = otpauthUrl(RFC_KEY, username, "billing.example.com");
    expect(Buffer.byteLength(url)).toBe(213);
    const [, name] = label(url).match(
      /^otpauth:\/\/totp\/Inkvoice:(.+) \(billing\.example\.com\)$/,
    )!;
    expect(username.startsWith(name)).toBe(true);
  });

  test("leaves out a host that has no room beside the name", () => {
    const host = (length: number) => `${"a".repeat(length - 4)}.com`;
    const longest = otpauthUrl(RFC_KEY, "admin", host(127));
    expect(Buffer.byteLength(longest)).toBe(213);
    expect(label(longest)).toBe(`otpauth://totp/Inkvoice:a (${host(127)})`);
    for (const length of [128, 253]) {
      expect(otpauthUrl(RFC_KEY, "admin", host(length))).toBe(otpauthUrl(RFC_KEY, "admin"));
    }
  });
});
