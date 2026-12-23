// Which language the app opens in: the one picked in this browser, else the
// first of the browser's own that the app has. Dates and amounts go with it.

import { afterEach, describe, expect, test } from "bun:test";
import { browserLanguage, getLanguage, saveLanguage } from "@/i18n";
import { formatCurrency, formatDate, getCurrentLocale } from "@/lib/utils";

const realNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function browser(languages: readonly string[] | undefined, language = languages?.[0]) {
  Object.defineProperty(globalThis, "navigator", {
    value: { languages, language },
    configurable: true,
  });
}

/** What the browser keeps for this site, as an object to look into. */
function storage(saved: Record<string, string> = {}) {
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => saved[key] ?? null,
      setItem: (key: string, value: string) => {
        saved[key] = value;
      },
    },
    configurable: true,
  });
  return saved;
}

function restore(name: "navigator" | "localStorage", real: PropertyDescriptor | undefined) {
  if (real) Object.defineProperty(globalThis, name, real);
  else delete (globalThis as Record<string, unknown>)[name];
}

afterEach(() => {
  restore("navigator", realNavigator);
  restore("localStorage", realStorage);
});

describe("the language of the browser", () => {
  test("is the first one the app has, whatever its region", () => {
    for (const [languages, expected] of [
      [["de-AT", "en"], "de"],
      [["tr"], "tr"],
      [["fr-CA", "en-CA"], "fr"],
      [["es-419"], "es"],
      [["DE-ch"], "de"],
      [["it-IT", "nl", "fr-CH", "en"], "fr"],
      [["en-GB", "de"], "en"],
      [["ja-JP", "pt-BR"], "en"],
      [["den", "esu", "constructor"], "en"],
    ] as const) {
      browser(languages);
      expect({ languages, language: browserLanguage() }).toEqual({ languages, language: expected });
    }
  });

  test("a browser without a list has one language, or none", () => {
    browser(undefined, "tr-TR");
    expect(browserLanguage()).toBe("tr");
    browser([], "fr");
    expect(browserLanguage()).toBe("fr");
    browser(undefined);
    expect(browserLanguage()).toBe("en");
  });
});

describe("the language the app opens in", () => {
  test("is the browser's until one is picked, and is not saved", () => {
    browser(["de-DE"]);
    const saved = storage();
    expect(getLanguage()).toBe("de");
    expect(saved).toEqual({});
    saveLanguage("en");
    expect(getLanguage()).toBe("en");
  });

  test("a saved language the app doesn't know counts as none", () => {
    browser(["es"]);
    storage({ "inkvoice-lang": "pt" });
    expect(getLanguage()).toBe("es");
  });

  test("a browser that keeps nothing is asked for its own", () => {
    browser(["fr"]);
    Object.defineProperty(globalThis, "localStorage", {
      get: () => {
        throw new Error("The operation is insecure.");
      },
      configurable: true,
    });
    expect(getLanguage()).toBe("fr");
    expect(getCurrentLocale()).toBe("fr-FR");
  });

  test("dates and amounts follow it", () => {
    storage();
    browser(["de-AT"]);
    expect(getCurrentLocale()).toBe("de-DE");
    expect(formatCurrency(1234.5, "EUR")).toBe("1.234,50\u00a0€");
    expect(formatDate("2026-12-05")).toBe("5. Dez. 2026");
    storage({ "inkvoice-lang": "en" });
    expect(formatCurrency(1234.5, "EUR")).toBe("€1,234.50");
  });
});
