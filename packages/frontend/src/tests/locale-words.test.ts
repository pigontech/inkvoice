import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import de from "../i18n/de";
import en from "../i18n/en";
import es from "../i18n/es";
import fr from "../i18n/fr";
import tr from "../i18n/tr";

// Slips that nobody sees in the English texts: each was in a release once.

const languages = { en, de, tr, es, fr } as Record<string, object>;

/** Every text of a language with its key. */
function texts(dict: object, path = ""): [string, string][] {
  return Object.entries(dict).flatMap(([key, value]) =>
    typeof value === "string" ? [[path + key, value]] : texts(value, `${path}${key}.`),
  ) as [string, string][];
}

const source = join(import.meta.dir, "..");
const components = readdirSync(source, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith(".tsx") && !file.startsWith("tests"))
  .map((file) => readFileSync(join(source, file), "utf8"));

describe("the words of the interface", () => {
  test("a button that does something never has the word of the one that cancels", () => {
    const keys = components
      .flatMap((code) => [...code.matchAll(/confirmLabel=\{(.*?)\n? +[a-zA-Z]+=/gs)])
      .flatMap(([, label]) => [...label.matchAll(/\bt\("([^"]+)"\)/g)].map((m) => m[1]));
    expect(keys.length).toBeGreaterThan(15);
    const same = Object.entries(languages).flatMap(([language, dict]) => {
      const all = Object.fromEntries(texts(dict));
      return keys
        .filter((key) => all[key] === all["common.cancel"])
        .map((key) => `${language} ${key}`);
    });
    expect(same).toEqual([]);
  });

  test("a counted text has a form for one and a form for several, not a (s)", () => {
    const both = Object.entries(languages).flatMap(([language, dict]) =>
      texts(dict)
        .filter(([, text]) => /\p{L}\((s|es|e|n|en|x|ler|lar)\)/u.test(text))
        .map(([key]) => `${language} ${key}`),
    );
    expect(both).toEqual([]);
  });
});
