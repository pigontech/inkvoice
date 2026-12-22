import { afterEach, beforeEach, expect, test } from "bun:test";
import { decryptValue, encryptValue } from "../utils/encrypted-value";
import { resetEnvCache } from "../utils/env";

const previous = process.env.JWT_SECRET;

function useSecret(secret: string | undefined): void {
  if (secret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = secret;
  resetEnvCache();
}

beforeEach(() => useSecret("first-secret-that-is-at-least-32-chars-long"));
afterEach(() => useSecret(previous));

test("opens what it closed, whatever the text", () => {
  for (const text of ["", "secret", "ğüş 👩‍💻", "x".repeat(10_000)]) {
    expect(decryptValue(encryptValue(text, "test"), "test")).toBe(text);
  }
});

test("the stored text starts with a version, and never repeats or shows the value", () => {
  const stored = encryptValue("secret", "test");
  expect(stored).toStartWith("v1.");
  expect(stored).not.toContain("secret");
  expect(encryptValue("secret", "test")).not.toBe(stored);
});

test("gives null when JWT_SECRET changed", () => {
  const stored = encryptValue("secret", "test");
  useSecret("second-secret-that-is-at-least-32-chars-long");
  expect(decryptValue(stored, "test")).toBeNull();
  useSecret("first-secret-that-is-at-least-32-chars-long");
  expect(decryptValue(stored, "test")).toBe("secret");
});

test("gives null for another purpose", () => {
  expect(decryptValue(encryptValue("secret", "user-1"), "user-2")).toBeNull();
});

test("gives null for a text that was changed, cut or never was one", () => {
  const stored = encryptValue("secret", "test");
  const [version, iv, tag, data] = stored.split(".");
  const flipped = data.startsWith("A") ? `B${data.slice(1)}` : `A${data.slice(1)}`;
  const broken = [
    [version, iv, tag, flipped].join("."),
    [version, iv, tag.slice(0, 6), data].join("."),
    [version, iv, tag].join("."),
    ["v2", iv, tag, data].join("."),
    `${stored}.x`,
    "",
    "secret",
  ];
  for (const text of broken) expect(decryptValue(text, "test")).toBeNull();
});
