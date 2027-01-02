import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFDict, PDFDocument, type PDFFont, PDFHexString, PDFName } from "pdf-lib";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createCustomer } from "../services/customer.service";
import { buildEinvoicePdf, stampRendererPdf } from "../services/einvoice-pdf.service";
import { einvoicePdfWords } from "../services/einvoice-pdf-words";
import { createInvoice, markSent } from "../services/invoice.service";
import { updateSettings } from "../services/settings.service";
import { listTemplates } from "../services/template.service";
import { resetEnvCache } from "../utils/env";
import type { DocumentLanguage } from "../utils/tax-name";
import { buildXmlInvoiceData } from "../xml/build-data";
import { prepareEn16931 } from "../xml/en16931";
import type { XmlInvoiceData, XmlLineItem } from "../xml/types";
import { drawnTexts, pdfTextRuns } from "./fixtures/pdf-text";

// The page of a ZUGFeRD or Factur-X file without a PDF renderer: in the
// language of the document, with the words of the other documents.

const LANGUAGES: DocumentLanguage[] = ["en", "de", "fr", "es", "tr"];

const line = (over: Partial<XmlLineItem> = {}): XmlLineItem => ({
  id: "l",
  description: "Work",
  quantity: 1,
  unit_price: 100,
  unit: "hour",
  line_total: 100,
  tax_rate: 19,
  tax_amount: 19,
  tax_category_code: "S",
  ...over,
});
const untaxed = (tax_category_code: string, tax_name: string | null = null) =>
  line({ tax_rate: 0, tax_amount: 0, tax_category_code, tax_name });

type Changes = Partial<Omit<XmlInvoiceData, "supplier" | "customer">> & {
  supplier?: Partial<XmlInvoiceData["supplier"]>;
  customer?: Partial<XmlInvoiceData["customer"]>;
};

function invoice(language: DocumentLanguage, { supplier, customer, ...over }: Changes = {}) {
  return {
    invoice_number: "2026-7",
    issue_date: "2026-11-02",
    due_date: "2026-11-16",
    currency: "EUR",
    language,
    locale: language,
    date_format: "YYYY-MM-DD",
    type: "invoice",
    notes: null,
    payment_terms: null,
    subtotal: 100,
    tax_total: 19,
    discount_amount: 0,
    total: 119,
    items: [line()],
    tax_breakdown: [],
    ...over,
    supplier: {
      name: "Studio",
      email: "studio@example.com",
      phone: "+43 1 234567",
      address: null,
      street: "Ring 1",
      city: "Wien",
      postal_code: "1010",
      country: "AT",
      tax_id: "ATU12345678",
      tax_number: "12/345",
      bank_details: null,
      peppol_endpoint_id: null,
      peppol_scheme_id: null,
      ...supplier,
    },
    customer: {
      name: "Customer",
      email: null,
      phone: null,
      address_line1: "Street 2",
      address_line2: null,
      city: "Berlin",
      state: null,
      postal_code: "10115",
      country: "DE",
      tax_id: "DE987654321",
      tax_number: null,
      einvoice_format: null,
      leitweg_id: null,
      einvoice_receiver_id: null,
      einvoice_receiver_scheme: null,
      siren: null,
      siret: null,
      ...customer,
    },
  } satisfies XmlInvoiceData as XmlInvoiceData;
}

const pdfOf = async (data: XmlInvoiceData) =>
  (await buildEinvoicePdf({ data, facturXml: "<xml/>" })).pdfBytes;
/** The texts of the first page; every space as a plain one. */
const page = async (data: XmlInvoiceData) =>
  (await pdfTextRuns(await pdfOf(data))).map((run) => run.replace(/\s/g, " "));

/** An invoice with everything the page has a word for, and its credit note. */
const everything = {
  discount_amount: 10,
  prepaid_amount: 40,
  service_date: "2026-10-30",
  service_period: { start: "2026-10-01", end: "2026-10-31" },
  payment_terms: "TERMS",
  notes: "THANKS",
  items: [line(), ...["E", "AE", "K", "G", "O"].map((code) => untaxed(code))],
  between: [{ kind: "subtotal" as const, text: "Subtotal", after: 6, amount: 600 }],
};
const correction = {
  type: "credit_note" as const,
  preceding_invoice: { number: "2026-1", issue_date: "2026-10-05" },
};

// Every text of both, without what the user typed, the dates and the amounts.
const WORDS: Record<DocumentLanguage, { invoice: string[]; credit_note: string[] }> = {
  en: {
    invoice: [
      ...["INVOICE", "No.", "Invoice date", "Due date", "Service date", "Service period"],
      ...["to 2026-10-31", "All amounts in EUR", "Bill to", "Phone: +43 1 234567"],
      ...["VAT ID: ATU12345678", "Tax number: 12/345", "VAT ID: DE987654321"],
      ...["Description", "Qty", "Unit price", "Amount", "Subtotal", "Discount"],
      ...["Subtotal after discount", "VAT 19%", "VAT exempt", "Reverse charge"],
      ...["Intra-community supply, VAT exempt", "Export, VAT exempt", "Not subject to VAT"],
      ...["Total", "Amount paid", "Amount due", "Notes", "Payment terms: TERMS"],
      "Reverse charge: the customer accounts for the VAT.",
      "Invoice as a PDF with embedded XML (ZUGFeRD/Factur-X). Total €119.00",
    ],
    credit_note: ["CREDIT NOTE", "Credit note date", "For invoice", "dated 2026-10-05"],
  },
  de: {
    invoice: [
      ...["RECHNUNG", "Nr.", "Rechnungsdatum", "Fällig am", "Leistungsdatum", "Leistungszeitraum"],
      ...["bis 2026-10-31", "Alle Beträge in EUR", "Empfänger", "Telefon: +43 1 234567"],
      ...["USt-IdNr.: ATU12345678", "Steuernr.: 12/345", "USt-IdNr.: DE987654321"],
      ...["Beschreibung", "Menge", "Einzelpreis", "Betrag", "Zwischensumme", "Rabatt"],
      ...["Netto nach Rabatt", "USt. 19 %", "Steuerbefreit", "Reverse Charge"],
      ...["Steuerfreie innergem. Lieferung", "Steuerfreie Ausfuhr", "Nicht steuerbar"],
      ...["Gesamtbetrag", "Bezahlter Betrag", "Offener Betrag", "Anmerkungen"],
      "Zahlungsbedingungen: TERMS",
      "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).",
      "E-Rechnung (Rechnung · ZUGFeRD/Factur-X) mit eingebettetem XML. Gesamt 119,00 €",
    ],
    credit_note: ["RECHNUNGSKORREKTUR", "Datum", "Zur Rechnung", "vom 2026-10-05"],
  },
  fr: {
    invoice: [
      ...["FACTURE", "N°", "Date de la facture", "Date d'échéance", "Date de l'opération"],
      ...["Période de prestation", "au 2026-10-31", "Tous les montants sont en EUR", "Client"],
      ...["Téléphone : +43 1 234567", "Numéro de TVA : ATU12345678", "Numéro fiscal : 12/345"],
      ...["Numéro de TVA : DE987654321", "Description", "Qté", "Prix unitaire HT", "Montant HT"],
      ...["Sous-total", "Remise", "Sous-total après remise", "TVA 19 %", "Exonéré de TVA"],
      ...["Autoliquidation", "Livraison intracommunautaire exonérée", "Exportation exonérée"],
      ...["Hors champ de la TVA", "Total", "Montant payé", "Montant dû", "Notes"],
      "Conditions de paiement : TERMS",
      "Autoliquidation : la TVA est due par le client.",
      "Facture au format PDF avec XML intégré (Factur-X/ZUGFeRD). Total 119,00 €",
    ],
    credit_note: ["AVOIR", "Date de l'avoir", "Facture concernée", "du 2026-10-05"],
  },
  es: {
    invoice: [
      ...["FACTURA", "N.º", "Fecha de la factura", "Fecha de vencimiento"],
      ...["Fecha de la operación", "Periodo de servicio", "al 2026-10-31"],
      ...["Todos los importes en EUR", "Cliente", "Teléfono: +43 1 234567"],
      ...["NIF-IVA: ATU12345678", "Número fiscal: 12/345", "NIF-IVA: DE987654321"],
      ...["Descripción", "Cant.", "Precio unitario", "Importe", "Subtotal", "Descuento"],
      ...["Subtotal tras descuento", "IVA 19 %", "Exento de IVA", "Inversión del sujeto pasivo"],
      ...["Entrega intracomunitaria exenta", "Exportación exenta", "No sujeto a IVA"],
      ...["Total", "Importe pagado", "Importe pendiente", "Notas", "Condiciones de pago: TERMS"],
      "Inversión del sujeto pasivo: el cliente declara e ingresa el IVA.",
      "Factura en PDF con XML incrustado (ZUGFeRD/Factur-X). Total 119,00 €",
    ],
    credit_note: [
      ...["NOTA DE CRÉDITO", "Fecha de la nota de crédito", "Factura rectificada"],
      "del 2026-10-05",
    ],
  },
  tr: {
    invoice: [
      ...["FATURA", "No", "Fatura tarihi", "Son ödeme tarihi", "Teslim/hizmet tarihi"],
      ...["Hizmet dönemi", "- 2026-10-31", "Tüm tutarlar EUR cinsindendir", "Müşteri"],
      ...["Telefon: +43 1 234567", "KDV numarası: ATU12345678", "Vergi numarası: 12/345"],
      ...["KDV numarası: DE987654321", "Açıklama", "Miktar", "Birim fiyat", "Tutar"],
      ...["Ara toplam", "İndirim", "İndirim sonrası ara toplam", "KDV %19", "KDV'den istisna"],
      ...["Reverse charge", "AB içi teslim, KDV'den istisna", "İhracat, KDV'den istisna"],
      ...["KDV kapsamı dışında", "Toplam", "Ödenen tutar", "Ödenecek tutar", "Notlar"],
      "Ödeme koşulları: TERMS",
      "Reverse charge: KDV alıcı tarafından beyan edilir ve ödenir.",
      "Fatura, XML dosyası PDF'in içindedir (ZUGFeRD/Factur-X). Toplam €119,00",
    ],
    credit_note: ["ALACAK DEKONTU", "Alacak dekontu tarihi", "İlgili fatura", "(2026-10-05)"],
  },
};
const TYPED = /^(STUDIO|Ring 1|1010 Wien|AT|DE|studio@example.com|Customer|Street 2|10115 Berlin)$/;
const VALUE = /^(Work|THANKS|\d+|2026-\d+|2026-\d\d-\d\d|(- )?[€\d][\d.,]*( €)?)$/;

describe("the page is in the language of the document", () => {
  for (const language of LANGUAGES) {
    test(`${language}: every word of an invoice and a credit note`, async () => {
      const words = (runs: string[]) =>
        [...new Set(runs.filter((run) => !TYPED.test(run) && !VALUE.test(run)))].sort();
      const { invoice: own, credit_note } = WORDS[language];
      expect(words(await page(invoice(language, everything)))).toEqual([...new Set(own)].sort());
      const credit = await page(invoice(language, { ...everything, ...correction }));
      for (const word of credit_note) expect(credit).toContain(word);
      // It asks for no money, and has none of the words of the invoice.
      expect(credit.join("\n")).not.toContain("TERMS");
      for (const word of [own[0], own[2], own[3]]) expect(credit).not.toContain(word);
    });
  }

  test("a tax has the name you gave it, with its rate once", async () => {
    const taxes = async (language: DocumentLanguage, ...items: Partial<XmlLineItem>[]) => {
      const runs = await page(invoice(language, { items: items.map(line) }));
      return runs.slice(runs.lastIndexOf(WORDS[language].invoice[0]) + 1);
    };
    const rows = await taxes(
      "de",
      { tax_name: "MwSt." },
      { tax_name: "Umsatzsteuer 7 % (ermäßigt)", tax_rate: 7, tax_amount: 7 },
      { tax_name: "TVA 5,5 %", tax_rate: 5.5, tax_amount: 5.5 },
      { tax_name: "Alt 16%", tax_rate: 17, tax_amount: 17 },
      untaxed("E", "Steuerfrei nach § 4 Nr. 21 UStG"),
      untaxed("Z", "Nullsatz"),
      untaxed("Z", "No Tax"),
    );
    for (const row of [
      "MwSt. 19 %",
      "Umsatzsteuer 7 % (ermäßigt)",
      "TVA 5,5 %",
      "Alt 16% (17 %)",
      "Steuerfrei nach § 4 Nr. 21 UStG",
      "Nullsatz 0 %",
      "Ohne Steuer",
    ]) {
      expect(rows.filter((run) => run === row)).toEqual([row]);
    }
    expect(await taxes("en", { tax_rate: 9.975, tax_amount: 9.98 })).toContain("VAT 9.975%");
    // The label in Settings is what the paper says too.
    const igic = invoice("es", { supplier: { tax_label: "IGIC" } });
    expect(await page(igic)).toContain("IGIC 19 %");
  });

  test("a name that only says 0 % doesn't hide why nothing is charged", () => {
    const row = (category: string, tax_name: string, language: DocumentLanguage = "en") => {
      const items = [untaxed(category, tax_name)];
      const data = invoice(language, { tax_total: 0, total: 100, items });
      return einvoicePdfWords(data).taxes.map(([name]) => name);
    };
    const reasons = {
      E: "VAT exempt",
      AE: "Reverse charge",
      K: "Intra-community supply, VAT exempt",
      G: "Export, VAT exempt",
      O: "Not subject to VAT",
    };
    const bare = ["VAT 0%", "VAT", "No Tax", "0 %", "Umsatzsteuer 0 %", "MwSt.", "TVA 0,00 %"];
    for (const [category, reason] of Object.entries(reasons)) {
      for (const name of [...bare, "KDV %0", "BTW", "ΦΠΑ 0%", "Sans taxe", "GST/HST"]) {
        expect(row(category, name)).toEqual([reason]);
      }
      // A name that says more is yours to choose.
      for (const name of ["VAT exempt, art. 132", "Taxi", "Reverse Charge (§ 13b UStG)"]) {
        expect(row(category, name)).toEqual([name]);
      }
    }
    expect(row("Z", "VAT 0%")).toEqual(["VAT 0%"]);
    expect(row("Z", "VAT")).toEqual(["VAT 0%"]);
    expect(row("Z", "No Tax", "fr")).toEqual(["Sans taxe"]);
    expect(row("K", "KDV'siz", "tr")).not.toEqual(["KDV'siz"]);
  });

  test("the taxes add up to the total, also when an import is a cent off", () => {
    const items = [line({}), line({ tax_name: "Reduced", tax_rate: 7, tax_amount: 7 })];
    const taxes = (tax_total: number) =>
      einvoicePdfWords(invoice("en", { items, tax_total })).taxes.map(([, amount]) => amount);
    expect(taxes(26)).toEqual([19, 7]);
    expect(taxes(26.01)).toEqual([19.01, 7]);
    // Further off it is no rounding, and such an invoice gets no e-invoice.
    expect(taxes(27)).toEqual([19, 7]);
  });

  test("a Turkish document has Turkish capitals and says that it is no e-Fatura", async () => {
    const turkish = { supplier: { name: "Işık İnci Dağıtım ve Şişe", country: "TR" } };
    const runs = await page(invoice("tr", { ...turkish, ...correction }));
    expect(runs).toContain("IŞIK İNCİ DAĞITIM VE ŞİŞE");
    expect(runs).toContain("ALACAK DEKONTU");
    expect(runs.join(" ")).toContain(
      "Bu belge e-Fatura, e-Arşiv Fatura veya e-Serbest Meslek Makbuzu yerine geçmez.",
    );
    // The name is Turkish on every document, "i" in another name isn't.
    expect(await page(invoice("en", turkish))).toContain("IŞIK İNCİ DAĞITIM VE ŞİŞE");
    const austrian = await page(invoice("tr", { supplier: { name: "Digital" } }));
    expect(austrian).toContain("DIGITAL");
    expect(austrian.join(" ")).not.toContain("e-Fatura");
  });

  test("so are the file's properties and the name of the XML, also with a PDF renderer", async () => {
    const names = async (pdfBytes: Uint8Array) => {
      const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
      const xml = pdf.catalog.lookup(PDFName.of("AF"), PDFArray).lookup(0, PDFDict);
      const description = xml.lookup(PDFName.of("Desc"), PDFHexString).decodeText();
      return [pdf.getTitle(), pdf.getSubject(), description];
    };
    const blank = await PDFDocument.create();
    blank.addPage();
    const printed = await blank.save();
    const old = ["Rechnungskorrektur 2026-7", "Credit note 2026-7"];
    for (const [data, title, subject] of [
      [invoice("fr", correction), "Avoir 2026-7", "Avoir 2026-7"],
      [invoice("tr"), "Fatura 2026-7", "Fatura 2026-7"],
      [invoice("de", { ...correction, before_0_9: true }), ...old],
    ] as const) {
      const expected = [title, subject, `Factur-X ${title}`];
      expect(await names(await pdfOf(data))).toEqual(expected);
      const stamped = await stampRendererPdf({ data, facturXml: "<xml/>", pdfBytes: printed });
      expect(await names(stamped)).toEqual(expected);
    }
  });
});

describe("what the law of the seller's country wants", () => {
  const GERMAN = "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).";
  const reverse = (language: DocumentLanguage, country: string, over: Changes = {}) =>
    invoice(language, {
      tax_total: 0,
      total: 100,
      items: [untaxed("AE")],
      ...over,
      supplier: { country },
    });

  test("reverse charge is in the document's language, with the seller's own words behind it", async () => {
    const english = "Reverse charge: the customer accounts for the VAT.";
    const french = "Autoliquidation : la TVA est due par le client.";
    for (const [language, country, sentence] of [
      ["en", "DE", `${english} ${GERMAN}`],
      ["de", "DE", GERMAN],
      ["en", "FR", `${english} Autoliquidation.`],
      ["fr", "FR", french],
      ["fr", "DE", `${french} ${GERMAN}`],
      ["en", "AT", english],
    ] as const) {
      const text = (await page(reverse(language, country))).join(" ");
      expect(text).toContain(` ${sentence} `);
      // Once, and in no third language.
      const said = [english, french, GERMAN].filter((own) => text.includes(own));
      expect(said).toEqual([english, french, GERMAN].filter((own) => sentence.includes(own)));
    }
  });

  test("the XML says it in the seller's language, or in English", () => {
    const notes = (data: XmlInvoiceData) => prepareEn16931(data).notes;
    expect(notes(reverse("en", "DE"))).toEqual([GERMAN]);
    expect(notes(reverse("en", "FR"))).toEqual(["Autoliquidation."]);
    expect(notes(reverse("de", "AT"))).toEqual(["Reverse charge."]);
    for (const country of ["DE", "FR", "AT"]) {
      expect(notes(reverse("de", country, { before_0_9: true }))).toEqual([GERMAN]);
    }
  });

  test("the franchise en base has its sentence once", async () => {
    const sentence = "TVA non applicable, article 293 B du CGI";
    const franchise = (over: Changes = {}) =>
      reverse("fr", "FR", { items: [untaxed("Z")], franchise_fr: true, ...over });
    const said = async (data: XmlInvoiceData) =>
      (await page(data)).filter((run) => /293 ?B|233-3/.test(run));
    expect(await said(franchise())).toEqual([sentence]);
    expect(await page(franchise())).toContain("Exonéré de TVA");
    // On a document in another language too: it is the sentence of the law.
    expect(await said({ ...franchise(), language: "en" })).toEqual([sentence]);
    const named = "TVA non applicable, art. 293 B du CGI";
    expect(await said(franchise({ items: [untaxed("E", named)] }))).toEqual([named]);
    expect(await said(franchise({ notes: "Art. 293B du CGI" }))).toEqual(["Art. 293B du CGI"]);
    // The article of the CIBS that may stand in its place.
    const cibs = "TVA non applicable, article L. 233-3 du CIBS";
    expect(await said(franchise({ notes: cibs }))).toEqual([cibs]);
    expect(await said(franchise({ items: [untaxed("E", cibs)] }))).toEqual([cibs]);
    expect(await said(franchise({ notes: "Art. L233-3 CIBS" }))).toEqual(["Art. L233-3 CIBS"]);
    expect(await said(franchise({ items: [untaxed("AE")] }))).toEqual([]);
    expect(await said(franchise({ before_0_9: true }))).toEqual([]);
    // The XML has it as the reason, as before.
    const [group] = prepareEn16931(franchise()).groups;
    expect(group.exemptionReason).toBe(sentence);
    expect(prepareEn16931(franchise()).notes).toEqual([]);
  });

  test("the sentence of a Kleinunternehmer stays German", async () => {
    const small = reverse("en", "DE", { items: [untaxed("E")], kleinunternehmer: true });
    const runs = await page(small);
    expect(runs).toContain(
      "Umsatzsteuerfrei nach § 19 UStG (Steuerbefreiung für Kleinunternehmer).",
    );
    expect(runs).not.toContain("VAT exempt");
  });
});

test("an invoice from before 0.9.0 keeps every word it had", async () => {
  // What 0.7.1 printed, in the order of the page.
  const tax = (tax_rate: number, category_code: string, tax_amount = 0) => ({
    ...{ tax_name: `Tax ${tax_rate}%`, tax_rate, category_code, tax_amount },
    taxable_amount: 100,
  });
  const old = {
    ...everything,
    before_0_9: true,
    tax_breakdown: [
      tax(5.5, "S", 5.5),
      ...["E", "AE", "K", "G", "O", "Z"].map((code) => tax(0, code)),
    ],
    items: [line({ quantity: 6.5, tax_name: "My VAT" })],
    between: [],
  };
  const data = invoice("de", { ...old, locale: "fr-FR", supplier: { bank_details: "IBAN: X" } });
  expect((await page(data)).sort()).toEqual(
    [
      ...["RECHNUNG", "Rechnungs-Nr.", "2026-7", "Datum", "2026-11-02", "Fällig am", "2026-11-16"],
      ...["Leistungsdatum", "2026-10-30", "Leistungszeitraum", "2026-10-01", "bis 2026-10-31"],
      ...["Währung", "EUR", "STUDIO", "Ring 1", "1010 Wien", "AT", "E-Mail: studio@example.com"],
      ...["Telefon: +43 1 234567", "USt-IdNr.: ATU12345678", "Steuernummer: 12/345"],
      ...["Rechnungsempfänger", "Customer", "Street 2", "10115 Berlin", "DE"],
      ...["USt-IdNr.: DE987654321", "Pos.", "Beschreibung", "Menge", "Einzelpreis", "Gesamt"],
      ...["1", "Work", "6.5", "100,00 €", "100,00 €", "Zwischensumme", "100,00 €"],
      ...["Rabatt", "- 10,00 €", "Netto nach Rabatt", "90,00 €", "Umsatzsteuer 5,5 %", "5,50 €"],
      ...["Steuerbefreit", "0,00 €", "Reverse Charge", "0,00 €", "0,00 €", "0,00 €", "0,00 €"],
      ...["Steuerfreie innergem. Lieferung", "Steuerfreie Ausfuhr", "Nicht steuerbar"],
      ...["Umsatzsteuer 0 %", "0,00 €", "Gesamtbetrag", "119,00 €", "Bereits beglichen"],
      ...["- 40,00 €", "Offener Betrag", "79,00 €", "Anmerkungen"],
      "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).",
      ...["Zahlungsbedingungen: TERMS", "THANKS", "IBAN: X"],
      "E-Rechnung (Rechnung · ZUGFeRD/Factur-X) mit eingebettetem XML. Gesamt 119,00 €",
    ].sort(),
  );
  const credit = await page(invoice("de", { ...old, ...correction }));
  for (const word of ["RECHNUNGSKORREKTUR", "Beleg-Nr.", "Zur Rechnung", "vom 2026-10-05"]) {
    expect(credit).toContain(word);
  }
});

describe("nothing lies on anything else or leaves the page", () => {
  let font: PDFFont;
  beforeAll(async () => {
    const pdf = await PDFDocument.create();
    pdf.registerFontkit(fontkit);
    font = await pdf.embedFont(
      readFileSync(join(import.meta.dir, "../assets/einvoice/DejaVuSans.ttf")),
    );
  });

  /** The texts that touch another one or stand outside the margins, on every page. */
  async function faults(pdfBytes: Uint8Array): Promise<string[]> {
    const found: string[] = [];
    const count = (await PDFDocument.load(pdfBytes)).getPageCount();
    for (let i = 0; i < count; i++) {
      const boxes = (await drawnTexts(pdfBytes, i)).map((run) => ({
        ...run,
        right: run.x + font.widthOfTextAtSize(run.text, run.size),
        top: run.y + run.size * 0.73,
      }));
      boxes.forEach((a, n) => {
        if (a.x < 49.9 || a.right > 545.4 || a.y < 27 || a.top > 806) found.push(a.text);
        for (const b of boxes.slice(n + 1)) {
          const beside = a.right + 2 <= b.x || b.right + 2 <= a.x;
          if (!beside && a.y < b.top && b.y < a.top) found.push(`${a.text} | ${b.text}`);
        }
      });
    }
    return found;
  }

  const long = "Gesellschaft für Gestaltung, Beratung und Veröffentlichung ".repeat(3).trim();
  const link = `https://example.com/${"path-".repeat(40)}`;
  const stress: Changes = {
    ...everything,
    invoice_number: "RECHNUNG-2026-MANDANT-0000000000042",
    currency: "USD",
    total: 12345678.9,
    subtotal: 12345678.9,
    supplier: { name: long, street: long, email: `${"a".repeat(70)}@example.com` },
    customer: { name: long, address_line1: link },
    notes: `${long}\n${link}`,
    items: [
      line({ description: `${long} ${link}`, unit_price: 1234567.89, line_total: 1234567.89 }),
      line({ tax_name: `${long} 19 %` }),
      ...everything.items,
    ],
  };

  for (const language of LANGUAGES) {
    test(`${language}: short and long texts, with both kinds of dates`, async () => {
      const turkish = { country: "TR", name: long };
      for (const over of [everything, stress, { ...stress, supplier: turkish }]) {
        for (const date_format of ["YYYY-MM-DD", "D MMMM YYYY"]) {
          const data = invoice(language, { ...over, date_format });
          expect(await faults(await pdfOf(data))).toEqual([]);
          expect(await faults(await pdfOf({ ...data, ...correction }))).toEqual([]);
        }
      }
    });
  }

  test("sixty lines take three pages, each with its number and the heads of the columns", async () => {
    const items = Array.from({ length: 60 }, (_, i) => line({ description: `Entry ${i + 1}` }));
    const numbers = {
      en: ["Page 1 of 3", "Page 2 of 3", "Page 3 of 3"],
      de: ["Seite 1 von 3", "Seite 2 von 3", "Seite 3 von 3"],
      fr: ["Page 1 sur 3", "Page 2 sur 3", "Page 3 sur 3"],
      es: ["Página 1 de 3", "Página 2 de 3", "Página 3 de 3"],
      tr: ["Sayfa 1/3", "Sayfa 2/3", "Sayfa 3/3"],
    };
    const quantity = { en: "Qty", de: "Menge", fr: "Qté", es: "Cant.", tr: "Miktar" };
    for (const language of LANGUAGES) {
      const pdfBytes = await pdfOf(invoice(language, { items }));
      expect(await faults(pdfBytes)).toEqual([]);
      for (const [i, number] of numbers[language].entries()) {
        const runs = await pdfTextRuns(pdfBytes, i);
        expect(runs).toContain(number);
        expect(runs).toContain(quantity[language]);
      }
    }
  });
});

describe("which language it is", () => {
  const TEST_DB = "./data/test-einvoice-pdf-language.db";
  let customer: string;
  let german: string;

  beforeAll(async () => {
    process.env.DATABASE_PATH = TEST_DB;
    process.env.ADMIN_USER = "admin";
    process.env.ADMIN_PASS = "testpass123456";
    process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
    resetEnvCache();
    initDatabase();
    runMigrations();
    await seed();
    updateSettings({
      company_name: "Studio",
      company_country: "AT",
      company_iban: "AT611904300234573201",
      company_account_holder: "Eva Muster",
      locale: "en-US",
    });
    customer = createCustomer({ name: "Customer", country: "AT" }).id;
    german = createCustomer({ name: "Kunde", country: "AT", language: "de-DE" }).id;
  });

  afterAll(() => {
    closeDatabase();
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        unlinkSync(`${TEST_DB}${suffix}`);
      } catch {}
    }
  });

  const sent = (customer_id: string, over: Record<string, unknown> = {}) => {
    const { id } = createInvoice({
      customer_id,
      issue_date: "2026-11-02",
      payment_terms: "Net 30",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
      ...over,
    });
    markSent(id);
    return id;
  };

  test("the document's own, the customer's, else the workspace's", () => {
    const language = (id: string) => buildXmlInvoiceData(id).language;
    expect(language(sent(customer))).toBe("en");
    expect(language(sent(german))).toBe("de");
    expect(language(sent(german, { locale: "fr" }))).toBe("fr");
    // The paper is in English where it has no words for a language.
    expect(language(sent(customer, { locale: "it" }))).toBe("en");
    const { bank_details } = buildXmlInvoiceData(sent(german, { locale: "fr" })).supplier;
    expect(bank_details).toStartWith("Titulaire du compte: Eva Muster");
  });

  test("DIN 5008 is German in a workspace in English, with its payment terms", async () => {
    const template_id = listTemplates().find(({ name }) => name === "DIN 5008")!.id;
    const data = buildXmlInvoiceData(sent(customer, { template_id }));
    expect(data.language).toBe("de");
    const runs = await page(data);
    expect(runs).toContain("RECHNUNG");
    expect(runs).toContain("Zahlungsbedingungen: Zahlbar innerhalb von 30 Tagen ohne Abzug");
    // Amounts keep the number format of Settings, as on the paper.
    expect(data.locale).toBeNull();
    // A customer's language counts more than the template's.
    const french = createCustomer({ name: "Client", country: "FR", language: "fr" }).id;
    expect(buildXmlInvoiceData(sent(french, { template_id })).language).toBe("fr");
  });

  test("the name of the month is in its language, and the XML keeps its digits", async () => {
    updateSettings({ locale: "de-DE", date_format: "MMM D, YYYY" });
    const printed = async (id: string) => {
      const data = buildXmlInvoiceData(id);
      expect(data.issue_date).toBe("2026-11-02");
      return page(data);
    };
    // The workspace's own language, though nobody set one for the customer.
    expect(await printed(sent(customer))).toContain("2. Nov. 2026");
    expect(await printed(sent(customer, { locale: "en-US" }))).toContain("Nov 2, 2026");
    expect(await printed(sent(customer, { locale: "nl-NL" }))).toContain("Nov 2, 2026");
    const before = sent(customer, { locale: "fr" });
    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [before]);
    expect(await printed(before)).toContain("2. Nov. 2026");
    updateSettings({ locale: "en-US", date_format: "YYYY-MM-DD" });
  });

  test("German for everybody before 0.9.0, with the terms as they were", () => {
    const id = sent(customer, { locale: "fr" });
    getDb().run("UPDATE invoices SET issued_locale = 'none' WHERE id = ?", [id]);
    const { language, locale, supplier, payment_terms } = buildXmlInvoiceData(id);
    expect([language, locale, payment_terms]).toEqual(["de", "fr", "Paiement à 30 jours"]);
    expect(supplier.bank_details).toStartWith("Kontoinhaber: Eva Muster");
  });
});
