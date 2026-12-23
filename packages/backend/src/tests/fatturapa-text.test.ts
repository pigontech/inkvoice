import { describe, expect, test } from "bun:test";
import { refusalIssue } from "../services/einvoice-validator.service";
import {
  addressText,
  cityText,
  descriptionText,
  fileNumber,
  idText,
  nameText,
  numberText,
} from "../xml/fatturapa-text";
import { FatturaPaProfile } from "../xml/profiles/fatturapa";
import type { XmlInvoiceData } from "../xml/types";

// The patterns are those of the XSD, version 1.2.4.
const LATIN = (max: number) => new RegExp(`^[\\u0000-\\u00FF]{1,${max}}$`);

describe("a text of a FatturaPA", () => {
  const cases: [string, string, string][] = [
    ["currency signs are codes", "50 €, 50€, €50/h, ₺5", "50 EUR, 50 EUR, EUR 50/h, TRY 5"],
    ["signs of a word processor", "„Web“ – it’s 1…", `"Web" - it's 1...`],
    ["what Latin-1 has stays", "Größe à 5 m² ½ £ «è»", "Größe à 5 m² ½ £ «è»"],
    ["also when it is typed as two characters", "Cafe\u0301", "Café"],
    ["letters with other marks", "Şırnak, Łódź, Đorđe, Œuvre", "Sirnak, Lódz, Dorde, Oeuvre"],
    ["Greek and Cyrillic", "Παπαδόπουλος, Щербаков", "Papadopoulos, Shcherbakov"],
    ["units and numbers keep their value", "3 kΩ, 5 μm, 1⅓, 10⁶", "3 kOhm, 5 µm, 1 1/3, 10^6"],
    ["another script leaves a trace, an emoji does not", "株式会社 Tokyo 🎉", "? Tokyo"],
    ["one line", "• one\n• two\r\n\tthree\u00a0\u0007", "- one - two three"],
    ["never empty", "🎉", "-"],
  ];
  for (const [what, typed, sent] of cases) {
    test(what, () => expect(descriptionText(typed)).toBe(sent));
  }

  test("is cut at a word, a description with dots", () => {
    const long = descriptionText("wort ".repeat(300));
    expect(long).toMatch(LATIN(1000));
    expect(long).toEndWith("wort wort...");
    expect(descriptionText("x".repeat(1000))).toHaveLength(1000);
    expect(descriptionText("x".repeat(1001))).toBe(`${"x".repeat(997)}...`);
    // Longer only once it is written in Latin letters.
    expect(descriptionText("щ".repeat(500))).toMatch(LATIN(1000));
    expect(nameText(`${"Software ".repeat(9)}Gesellschaft`)).toBe("Software ".repeat(9).trim());
    expect(cityText("x".repeat(70))).toHaveLength(60);
    expect(cityText(null)).toBe("N/A");
    expect(idText("IT 0123 4567 890")).toBe("IT01234567890");
  });

  test("a postcode without five digits goes behind the street", () => {
    expect(addressText("Via Roma 1", "00185")).toEqual({ address: "Via Roma 1", cap: "00185" });
    expect(addressText("Via Roma 1", "I-00185").cap).toBe("00185");
    expect(addressText("4 Mill Lane", "YO1 7PR")).toEqual({
      address: "4 Mill Lane, YO1 7PR",
      cap: "00000",
    });
    const long = addressText("Długa ulica ".repeat(8), "00-950");
    expect(long.address).toMatch(LATIN(60));
    expect(long.address).toEndWith(", 00-950");
    expect(addressText(null, null)).toEqual({ address: "N/A", cap: "00000" });
  });
});

describe("the number of a FatturaPA", () => {
  const data = (invoice_number: string) =>
    ({
      invoice_number,
      issue_date: "2026-12-28",
      currency: "EUR",
      type: "invoice",
      total: 0,
      discount_amount: 0,
      supplier: { name: "Studio", country: "IT", street: "Via Roma 1", city: "Forlì" },
      customer: { name: "Müller – Söhne", country: "DE" },
      items: [],
      tax_breakdown: [],
    }) as unknown as XmlInvoiceData;
  const refused = (number: string) => refusalIssue(data(number), "fatturapa")?.code;

  test("is written without marks, and its end tells the files apart", () => {
    expect(numberText("AŞ-2026/1")).toBe("AS-2026/1");
    expect(fileNumber("RE-2026-0001")).toBe("RE20260001");
    expect(fileNumber("INV-2026-0001")).toBe("NV20260001");
    const xml = new FatturaPaProfile().generateXml(data("INV-2026-0001"));
    expect(xml).toContain("<ProgressivoInvio>NV20260001</ProgressivoInvio>");
    expect(xml).toContain("<Numero>INV-2026-0001</Numero>");
    expect(xml).toContain("<Denominazione>Müller - Söhne</Denominazione>");
    expect(xml).toContain("<Comune>Forlì</Comune>");
  });

  test("is refused when it doesn't fit, only for this format", () => {
    for (const number of ["INV-2026-0001", "AŞ-1", "12345678901234567890"]) {
      expect(refused(number)).toBeUndefined();
    }
    for (const number of ["123456789012345678901", "ABC", "Ø-12", "株-12"]) {
      expect(refused(number)).toBe("fatturapa_invoice_number");
      expect(refusalIssue(data(number), "ubl-peppol")).toBeNull();
    }
  });
});
