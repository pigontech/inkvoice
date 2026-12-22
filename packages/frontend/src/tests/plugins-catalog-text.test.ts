// The catalog is English only. The app translates the texts it knows, and shows
// a translation only while the catalog still sends the English it was made from.
// So a text that changes in the catalog, or a new plugin, falls back to English
// in every language without an error. This test makes that visible: whatever
// catalog this build ships, it must have the text in every language.

import { describe, expect, test } from "bun:test";
import { createT, type Language, languages } from "@/i18n";
import snapshot from "../../../backend/src/plugins/catalog-snapshot.json";
import "../plugins/i18n";

const FIELDS = ["tagline", "description"] as const;
const OTHER_LANGUAGES = (Object.keys(languages) as Language[]).filter((l) => l !== "en");

const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const paragraphs = (s: string) => s.trim().split(/\n\s*\n/).length;
const keyOf = (id: string, field: string) => `plugins.catalog_text.${id}.${field}`;

describe("catalog texts", () => {
  test("the English is the catalog text word for word", () => {
    expect(snapshot.plugins.length).toBeGreaterThan(0);
    for (const entry of snapshot.plugins) {
      for (const field of FIELDS) {
        const key = keyOf(entry.id, field);
        expect({ key, text: flat(createT("en")(key)) }).toEqual({ key, text: flat(entry[field]) });
      }
    }
  });

  for (const lang of OTHER_LANGUAGES) {
    test(`every catalog text is translated: ${lang}`, () => {
      for (const entry of snapshot.plugins) {
        for (const field of FIELDS) {
          const key = keyOf(entry.id, field);
          const text = createT(lang)(key);
          // A missing key comes back as the key itself.
          expect({ key, translated: text !== key && flat(text) !== flat(entry[field]) }).toEqual({
            key,
            translated: true,
          });
          expect({ key, paragraphs: paragraphs(text) }).toEqual({
            key,
            paragraphs: paragraphs(entry[field]),
          });
        }
      }
    });
  }

  test("no language keeps a text for a plugin that left the catalog", () => {
    const ids = snapshot.plugins.map((p) => p.id).sort();
    for (const lang of Object.keys(languages) as Language[]) {
      const texts = createT(lang)("plugins.catalog_text") as unknown as Record<string, unknown>;
      expect({ lang, ids: Object.keys(texts).sort() }).toEqual({ lang, ids });
    }
  });
});
