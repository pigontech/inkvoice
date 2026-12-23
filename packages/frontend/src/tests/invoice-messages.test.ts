import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createT, type Language } from "../i18n";
import { MESSAGES_HASH, messageOutcome, noticeText, showsMessages } from "../lib/invoice-messages";

const LANGUAGES: Language[] = ["en", "tr", "es", "de", "fr"];
const NOTICES = ["email", "draft", "no_portal", "no_address", "not_configured"] as const;
const server = readFileSync(
  join(import.meta.dir, "../../../backend/src/services/invoice-message.service.ts"),
  "utf8",
);

describe("the messages on an invoice's page", () => {
  test("are there once the customer could read one, or there is one", () => {
    const shown = NOTICES.filter((status) => showsMessages([], { status, to: null }));
    expect(shown).toEqual(["email", "no_address", "not_configured"]);
    for (const status of NOTICES) expect(showsMessages([{}], { status, to: null })).toBe(true);
  });

  test("the line under the field has a text for everything the server answers", () => {
    const union = /status: ((?:"\w+"(?: \| )?)+);\n\s*to:/.exec(server)?.[1];
    expect(union?.split(" | ").map((s) => s.slice(1, -1))).toEqual([...NOTICES]);
    for (const lang of LANGUAGES) {
      const t = createT(lang);
      const texts = NOTICES.map((status) => noticeText({ status, to: "ada@client.example" }, t));
      expect(new Set(texts).size).toBe(NOTICES.length);
      for (const text of texts) expect(text).not.toMatch(/invoice_messages|\{\{/);
      expect(texts[0]).toContain("ada@client.example");
    }
  });

  test("says when the customer was not told, in the reader's language", () => {
    const de = createT("de");
    const failed = messageOutcome(
      { status: "failed", error: "The public address is not set" },
      "ada@client.example",
      de,
    );
    expect(failed).toEqual({
      untold: true,
      text: "Ihre Nachricht ist gespeichert, aber der Kunde wurde nicht per E-Mail benachrichtigt: Die öffentliche Adresse dieses Servers ist nicht eingerichtet",
    });
    for (const status of ["sent", "sending", "none"] as const) {
      const outcome = messageOutcome({ status, error: null }, "ada@client.example", de);
      expect(outcome.untold).toBe(false);
      expect(outcome.text).not.toMatch(/invoice_messages|\{\{/);
    }
  });

  test("the server's emails lead to the card", () => {
    expect(server).toContain(`/invoices/\${invoice.id}${MESSAGES_HASH}`);
  });
});
