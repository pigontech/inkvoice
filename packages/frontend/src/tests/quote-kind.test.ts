import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createT, type Language } from "../i18n";
import { quoteFormPath, quoteWords } from "../lib/quote-kind";

const LANGUAGES: Language[] = ["en", "tr", "es", "de", "fr"];

describe("quotes and pro forma invoices share their pages", () => {
  test("a pro forma invoice has its own text wherever a quote is named", () => {
    const source = join(import.meta.dir, "..");
    const keys = new Set(
      readdirSync(source, { recursive: true })
        .map(String)
        .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("tests"))
        .flatMap((file) => [
          ...readFileSync(join(source, file), "utf8").matchAll(
            /(?:\bwords|quoteWords\([^()]*\))\("(quotes?(?:_form)?\.\w+)"/g,
          ),
        ])
        .map(([, key]) => key),
    );
    expect(keys.size).toBeGreaterThan(20);
    for (const language of LANGUAGES) {
      const t = createT(language);
      const words = quoteWords("proforma", t);
      for (const key of keys) {
        // A key without a text is shown as it is.
        expect(words(key)).not.toStartWith("proforma.");
      }
    }
  });

  test("a quote keeps its texts", () => {
    const t = createT("en");
    expect(quoteWords("quote", t)("quotes.deleted")).toBe("Quote deleted");
    expect(quoteWords("proforma", t)("quotes.deleted")).toBe("Pro forma invoice deleted");
    expect(quoteWords("proforma", t)("quote_form.issued_on", { date: "1 Dec" })).toBe(
      "issued 1 Dec",
    );
  });

  test("the form's address says which one is new", () => {
    expect(quoteFormPath("quote")).toBe("/quotes/new");
    expect(quoteFormPath("proforma")).toBe("/quotes/new?kind=proforma");
    expect(quoteFormPath("quote", "q1")).toBe("/quotes/q1/edit");
    expect(quoteFormPath("proforma", "q1")).toBe("/quotes/q1/edit?kind=proforma");
  });
});
