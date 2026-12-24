import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import de from "../i18n/de";
import en from "../i18n/en";
import es from "../i18n/es";
import fr from "../i18n/fr";
import tr from "../i18n/tr";
import { einvoiceIssuePlace } from "../lib/einvoice-issues";

// The e-invoice panel words validator issues by their code. A code without a
// message falls back to the API's English text, so every code the backend can
// emit should have one in each language.
const validatorSource = ["einvoice-validator.service.ts", "einvoice-peppol-checks.ts"]
  .map((file) => readFileSync(join(import.meta.dir, "../../../backend/src/services", file), "utf8"))
  .join("\n");
const codes = [...validatorSource.matchAll(/\b(?:error|warning)\(\s*"([a-z0-9_]+)"/g)].map(
  (m) => m[1],
);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
const english: Record<string, string> = en.einvoice.issue;

describe("the place where an e-invoice issue is put right", () => {
  // What the seller or the customer lacks is entered on another page, so the
  // list has to link there. These name both of them, or nothing that helps.
  const withoutLink = ["peppol_seller_greece"];
  const about = codes.filter((code) => /(^|_)(seller|buyer)_/.test(code));

  test("is known for all that the seller or the customer lacks", () => {
    expect(about.length).toBeGreaterThan(25);
    const lost = about.filter((code) => !einvoiceIssuePlace(code) && !withoutLink.includes(code));
    expect(lost).toEqual([]);
  });

  test("is the customer's page for the customer, and a settings tab for the seller", () => {
    for (const code of about) {
      const place = einvoiceIssuePlace(code);
      if (place)
        expect({ code, customer: place === "customer" }).toEqual({
          code,
          customer: code.includes("buyer_"),
        });
    }
  });
});

describe("e-invoice issue messages", () => {
  test("finds the validator's codes", () => {
    expect(codes.length).toBeGreaterThan(30);
  });

  for (const [lang, dict] of Object.entries({ en, de, tr, es, fr })) {
    const issue: Record<string, string> = dict.einvoice.issue;

    test(`${lang} has a message for every validator code`, () => {
      expect(codes.filter((code) => !issue[code])).toEqual([]);
    });

    test(`${lang} uses the same placeholders as English`, () => {
      for (const [code, text] of Object.entries(issue)) {
        expect({ code, params: placeholders(text) }).toEqual({
          code,
          params: placeholders(english[code]),
        });
      }
    });
  }
});
