import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import es from "../i18n/locales/es.json";

// The Spanish interface says usted. These words only fit tú, so none of them
// may appear. Forms that a hint also uses for what Inkvoice does (envía, crea,
// se asigna) are left out, and so is what the business or Inkvoice adds.
const INFORMAL =
  /(?<!\p{L})(tú|tus?|ti|te|contigo|estás|puedes|podrás|quieres|tienes|tendrás|debes|necesitas|autorizas|recibirás|haz|pulsa|(?<!\{\{business\}\} |se |les )añade|busca|escribe|organiza|revoca|convierte|introduce|asegúrate|actívalo|añádelos?)(?!\p{L})/iu;

const PLUGIN_FILES = ["i18n.ts", "camt-import/i18n.ts", "time-tracker/i18n.ts"];

function texts(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  return Object.entries(value as object).flatMap(([key, inner]) =>
    texts(inner, path ? `${path}.${key}` : key),
  );
}

describe("Spanish texts", () => {
  test("the app says usted", () => {
    expect(texts(es).filter(([, text]) => INFORMAL.test(text))).toEqual([]);
  });

  test("a quote is a presupuesto everywhere", () => {
    expect(texts(es).filter(([, text]) => /cotizaci/i.test(text))).toEqual([]);
  });

  for (const file of PLUGIN_FILES) {
    test(`plugins/${file} says usted`, () => {
      const source = readFileSync(join(import.meta.dir, "../plugins", file), "utf8");
      const spanish = source.split('registerTranslations("es", {')[1]?.split("\n});")[0] ?? "";
      expect(spanish).not.toBe("");
      expect(spanish.split("\n").filter((line) => INFORMAL.test(line))).toEqual([]);
    });
  }
});
