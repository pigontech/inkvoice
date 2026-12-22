// Which palette a browser shows: its own pick, else the install default, else
// the built-in one. Both stored values are user-editable localStorage, so
// anything unknown must fall through instead of leaving an unstyled page.

import { describe, expect, test } from "bun:test";
import {
  BUILT_IN_PALETTE,
  PALETTES,
  parsePalette,
  parseStoredPalette,
  resolvePalette,
} from "@/hooks/use-palette";

describe("parsePalette", () => {
  test("keeps every known palette", () => {
    for (const p of PALETTES) expect(parsePalette(p.id)).toBe(p.id);
  });

  test("does not treat the one-day-old id of the blue palette as a pick", () => {
    expect(parsePalette("default")).toBeNull();
  });

  test("knows nothing else", () => {
    for (const value of [null, undefined, "", "neon", "Classic", "install", 42, {}]) {
      expect(parsePalette(value)).toBeNull();
    }
  });
});

describe("parseStoredPalette", () => {
  test("reads the JSON string the picker stores", () => {
    expect(parseStoredPalette('"classic"')).toBe("classic");
    expect(parseStoredPalette('"highlighter"')).toBe("highlighter");
  });

  test("a value stored before the rename is ignored", () => {
    expect(parseStoredPalette('"default"')).toBeNull();
  });

  test("accepts a bare id", () => {
    expect(parseStoredPalette("highlighter")).toBe("highlighter");
  });

  test("nothing stored, or something unreadable, is no pick", () => {
    expect(parseStoredPalette(null)).toBeNull();
    expect(parseStoredPalette("")).toBeNull();
    expect(parseStoredPalette('"neon"')).toBeNull();
    expect(parseStoredPalette("{broken")).toBeNull();
    expect(parseStoredPalette("null")).toBeNull();
    expect(parseStoredPalette("42")).toBeNull();
  });
});

describe("resolvePalette", () => {
  test("Classic, the blue look, is the built-in default", () => {
    expect(BUILT_IN_PALETTE).toBe("classic");
    expect(resolvePalette(null, null)).toBe("classic");
  });

  test("a browser that never picked shows blue until the install says otherwise", () => {
    // "default" is what a browser stored on every visit before picks existed.
    expect(resolvePalette("default", null)).toBe("classic");
    expect(resolvePalette("", undefined)).toBe("classic");
  });

  test("Highlighter stays selectable, per browser and for the install", () => {
    expect(PALETTES.map((p) => p.id)).toContain("highlighter");
    expect(resolvePalette("highlighter", null)).toBe("highlighter");
    expect(resolvePalette(null, "highlighter")).toBe("highlighter");
  });

  test("Classic (Higher Contrast) is selectable, per browser and for the install", () => {
    expect(PALETTES.map((p) => p.id)).toContain("classic-high-contrast");
    expect(resolvePalette("classic-high-contrast", null)).toBe("classic-high-contrast");
    expect(resolvePalette(null, "classic-high-contrast")).toBe("classic-high-contrast");
    expect(resolvePalette("classic", "classic-high-contrast")).toBe("classic");
  });

  test("the install default applies when the browser has no pick", () => {
    expect(resolvePalette(null, "classic")).toBe("classic");
    expect(resolvePalette(null, "highlighter")).toBe("highlighter");
  });

  test("a personal pick wins over the install default", () => {
    expect(resolvePalette("highlighter", "classic")).toBe("highlighter");
    expect(resolvePalette("classic", "highlighter")).toBe("classic");
    expect(resolvePalette("classic", null)).toBe("classic");
  });

  test("a legacy value follows the install default", () => {
    expect(resolvePalette("default", "highlighter")).toBe("highlighter");
    expect(resolvePalette("default", "classic")).toBe("classic");
  });

  test("an unknown pick falls through to the install default", () => {
    expect(resolvePalette("neon", "classic")).toBe("classic");
  });

  test("an unknown install default falls through to the built-in one", () => {
    expect(resolvePalette(null, "neon")).toBe("classic");
    expect(resolvePalette("neon", "neon")).toBe("classic");
  });
});
