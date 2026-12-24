import { round2 } from "../utils/currency";
import { taxSummary } from "../utils/tax-calculator";
import type { DocumentLanguage } from "../utils/tax-name";
import {
  en16931Category,
  franchiseNote,
  percent,
  reverseChargeNote,
  smallBusinessNote,
} from "../xml/en16931";
import type { XmlInvoiceData } from "../xml/types";
import { documentTexts, fill } from "./document-words";

// The words of the page that einvoice-pdf.service.ts draws. They are those of
// the other documents (document-words.ts), in the language of this one. Only
// what no other document says is here.

interface PageWords {
  /** Why a tax of 0 % is one, by its EN 16931 category, when it has no name of its own. */
  untaxed: Record<string, string>;
  reverse_charge: string;
  page: string;
  footer: string;
}

// The Turkish and the Spanish footer don't say "e-Fatura" or "factura
// electrónica": those are the names of official systems.
const PAGE_WORDS: Record<DocumentLanguage, PageWords> = {
  en: {
    untaxed: {
      E: "VAT exempt",
      AE: "Reverse charge",
      K: "Intra-community supply, VAT exempt",
      G: "Export, VAT exempt",
      O: "Not subject to VAT",
    },
    reverse_charge: "Reverse charge: the customer accounts for the VAT.",
    page: "Page {page} of {pages}",
    footer: "{title} as a PDF with embedded XML (ZUGFeRD/Factur-X). Total {total}",
  },
  de: {
    untaxed: {
      E: "Steuerbefreit",
      AE: "Reverse Charge",
      K: "Steuerfreie innergem. Lieferung",
      G: "Steuerfreie Ausfuhr",
      O: "Nicht steuerbar",
    },
    reverse_charge: "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).",
    page: "Seite {page} von {pages}",
    footer: "E-Rechnung ({title} · ZUGFeRD/Factur-X) mit eingebettetem XML. Gesamt {total}",
  },
  fr: {
    untaxed: {
      E: "Exonéré de TVA",
      AE: "Autoliquidation",
      K: "Livraison intracommunautaire exonérée",
      G: "Exportation exonérée",
      O: "Hors champ de la TVA",
    },
    reverse_charge: "Autoliquidation\u00a0: la TVA est due par le client.",
    page: "Page {page} sur {pages}",
    footer: "{title} au format PDF avec XML intégré (Factur-X/ZUGFeRD). Total {total}",
  },
  es: {
    untaxed: {
      E: "Exento de IVA",
      AE: "Inversión del sujeto pasivo",
      K: "Entrega intracomunitaria exenta",
      G: "Exportación exenta",
      O: "No sujeto a IVA",
    },
    reverse_charge: "Inversión del sujeto pasivo: el cliente declara e ingresa el IVA.",
    page: "Página {page} de {pages}",
    footer: "{title} en PDF con XML incrustado (ZUGFeRD/Factur-X). Total {total}",
  },
  tr: {
    untaxed: {
      E: "KDV'den istisna",
      AE: "Reverse charge",
      K: "AB içi teslim, KDV'den istisna",
      G: "İhracat, KDV'den istisna",
      O: "KDV kapsamı dışında",
    },
    reverse_charge: "Reverse charge: KDV alıcı tarafından beyan edilir ve ödenir.",
    page: "Sayfa {page}/{pages}",
    footer: "{title}, XML dosyası PDF'in içindedir (ZUGFeRD/Factur-X). Toplam {total}",
  },
};

export interface EinvoicePdfWords {
  /** The names in the file's properties, which a PDF reader shows. */
  file: { title: string; subject: string; attachment: string };
  title: string;
  /** Under the title, on a Turkish document of a business in Türkiye. */
  notice: string;
  seller: string;
  email: (address: string) => string;
  phone: (number: string) => string;
  tax_id: (id: string) => string;
  tax_number: (number: string) => string;
  customer_tax_id: (id: string) => string;
  number: string;
  issue_date: string;
  corrected_invoice: string;
  dated: (date: string) => string;
  due_date: string;
  service_date: string;
  service_period: string;
  until: (date: string) => string;
  /** A label and its value, or one sentence. */
  currency: [string, string];
  bill_to: string;
  /** Over the table: position, description, quantity, unit price, amount. */
  columns: [string, string, string, string, string];
  subtotal: string;
  discount: string;
  subtotal_after_discount: string;
  /** The rows of the taxes with what each comes to. */
  taxes: [string, number][];
  total: string;
  amount_paid: string;
  amount_due: string;
  small_business: string | null;
  reverse_charge: string | null;
  payment_terms: (terms: string) => string;
  notes: string;
  footer: (total: string) => string;
  page: (page: number, pages: number) => string;
}

/** What the page and the file say about one invoice or credit note. */
export const einvoicePdfWords = (data: XmlInvoiceData): EinvoicePdfWords =>
  data.before_0_9 ? wordsBefore(data) : wordsOf(data);

function wordsOf(data: XmlInvoiceData): EinvoicePdfWords {
  const { language, supplier } = data;
  const { labels, dated, until, taxTitle } = documentTexts({
    kind: data.type,
    locale: language,
    currency: (data.currency || "EUR").toUpperCase(),
    totals: { taxed: data.tax_total !== 0, discounted: data.discount_amount !== 0 },
    company: supplier,
    customer: data.customer,
  });
  const own = PAGE_WORDS[language];
  const name = `${labels.title} ${data.invoice_number}`;
  const labelled = (label: string) => (value: string) => `${label}${labels.colon} ${value}`;
  // The capital of "i" is "İ" in the name of a Turkish business, whatever the document's language.
  const turkishName = (supplier.country || language).toUpperCase() === "TR";

  return {
    file: { title: name, subject: name, attachment: `Factur-X ${name}` },
    title: labels.title.toLocaleUpperCase(language),
    notice: labels.not_an_e_document,
    seller: supplier.name.toLocaleUpperCase(turkishName ? "tr" : "en"),
    email: (address) => address,
    phone: labelled(labels.phone),
    tax_id: labelled(labels.tax_id),
    tax_number: labelled(labels.tax_number),
    customer_tax_id: labelled(labels.customer_tax_id),
    number: labels.number,
    issue_date: labels.issue_date,
    corrected_invoice: labels.corrected_invoice,
    dated,
    due_date: labels.due_date,
    service_date: labels.service_date,
    service_period: labels.service_period,
    until,
    currency: [labels.amounts_in, ""],
    bill_to: labels.bill_to,
    columns: [
      labels.number,
      labels.description,
      labels.quantity,
      labels.unit_price,
      labels.line_total,
    ],
    subtotal: labels.subtotal,
    discount: labels.discount,
    subtotal_after_discount: labels.subtotal_after_discount,
    taxes: taxRows(data, taxTitle),
    total: labels.total,
    amount_paid: labels.amount_paid,
    amount_due: labels.amount_due,
    small_business: smallBusinessNote(data) ?? franchiseNote(data),
    reverse_charge: reverseChargeSentence(data),
    payment_terms: labelled(labels.payment_terms),
    notes: labels.notes,
    footer: (total) => fill(own.footer, { title: labels.title, total }),
    page: (page, pages) => fill(own.page, { page: String(page), pages: String(pages) }),
  };
}

/**
 * "VAT 0%", "MwSt." or "No Tax": a name that only says that nothing is charged,
 * and not why, which an invoice has to say (§ 14 UStG, art. 242 nonies A, art.
 * 226 of the VAT directive).
 */
const SAYS_NO_REASON = new RegExp(
  `^(?:${[
    ...["no", "not", "zero", "ohne", "keine?", "null", "sans", "aucune", "sin", "cero", "yok"],
    ...[
      "s[ıi]f[ıi]r",
      "['’]?s[ıi]z",
      "tax(?:es|e)?",
      "sales",
      "rate",
      "steuer",
      "(?:umsatz|mehrwert)steuer",
    ],
    ...["impuestos?", "vergi", "vat", "gst", "hst", "ust", "mwst", "tva", "tvh", "tps", "iva"],
    ...["igic", "ipsi", "kdv", "btw", "moms", "mva", "alv", "dph", "pdv", "ddv", "pvm", "pvn"],
    ...["áfa", "ддс", "φπα", "km", "vsk", "[\\s\\d.,:/%()-]"],
  ].join("|")})*$`,
  "iu",
);

/**
 * The taxes as the paper names them. It leaves out those of 0 %, but here they
 * say why nothing is charged.
 */
function taxRows(
  data: XmlInvoiceData,
  taxTitle: (name: string | null, rate: number) => string,
): [string, number][] {
  const lines = data.items.map((item) => ({ ...item, taxes: [item] }));
  const charged = taxSummary(lines, data.discount_amount).map(
    ({ name, rate, amount }): [string, number] => [
      withRate(taxTitle(name, rate), rate, data.language),
      amount,
    ],
  );
  // An imported total can be a cent off. The XML puts it into the largest tax as well.
  const cents = round2(data.tax_total - charged.reduce((sum, [, amount]) => sum + amount, 0));
  if (cents !== 0 && Math.abs(cents) <= 0.05 && charged.length > 0) {
    const largest = charged.reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a));
    largest[1] = round2(largest[1] + cents);
  }

  const { untaxed } = PAGE_WORDS[data.language];
  const reasons = data.items
    .filter((item) => item.tax_rate === 0)
    .map(({ tax_name, tax_category_code }) => {
      const reason = untaxed[en16931Category(tax_category_code, 0, data)];
      const title = taxTitle(tax_name || null, 0);
      if (reason) return tax_name && !SAYS_NO_REASON.test(tax_name) ? title : reason;
      // "No Tax" says it without a rate.
      return tax_name && title !== tax_name ? title : withRate(title, 0, data.language);
    });
  return [...charged, ...[...new Set(reasons)].map((reason): [string, number] => [reason, 0])];
}

/** "VAT 19%", "TVA 20 %" or "KDV %20". A name with its rate in it stays as you typed it. */
function withRate(title: string, rate: number, language: DocumentLanguage): string {
  const numbers = title.match(/\d+(?:[.,]\d+)?/g) ?? [];
  if (numbers.some((number) => Number(number.replace(",", ".")) === rate)) return title;
  const written = new Intl.NumberFormat(language, {
    style: "percent",
    maximumFractionDigits: 4,
  }).format(rate / 100);
  // Another rate in the name, which somebody has changed since.
  return title.includes("%") ? `${title} (${written})` : `${title} ${written}`;
}

/** The language of the law that says which words an invoice with reverse charge has to have. */
const LAW: Record<string, DocumentLanguage> = { DE: "de", FR: "fr" };

/** In the language of the document, and behind it as the seller's law wants it. */
function reverseChargeSentence(data: XmlInvoiceData): string | null {
  const { items, language, supplier } = data;
  if (!items.some((item) => en16931Category(item.tax_category_code, item.tax_rate, data) === "AE"))
    return null;
  const sentence = PAGE_WORDS[language].reverse_charge;
  const law = LAW[(supplier.country || "").toUpperCase()];
  return law && law !== language ? `${sentence} ${reverseChargeNote(data)}` : sentence;
}

/**
 * The page of an invoice from before 0.9.0, which was German for everybody. It
 * went out like this, so never change or extend these words.
 */
function wordsBefore(data: XmlInvoiceData): EinvoicePdfWords {
  const credit = data.type === "credit_note";
  const title = credit ? "Rechnungskorrektur" : "Rechnung";
  const name = `${title} ${data.invoice_number}`;
  const untaxed = PAGE_WORDS.de.untaxed;
  const tax = ({ tax_rate, category_code }: XmlInvoiceData["tax_breakdown"][number]) =>
    tax_rate === 0
      ? (untaxed[(category_code || "").toUpperCase()] ?? "Umsatzsteuer 0 %")
      : `Umsatzsteuer ${percent(tax_rate).replace(".", ",")} %`;

  return {
    file: {
      title: name,
      subject: `${credit ? "Credit note" : "Invoice"} ${data.invoice_number}`,
      attachment: `Factur-X ${name}`,
    },
    title: title.toUpperCase(),
    notice: "",
    seller: data.supplier.name.toUpperCase(),
    email: (address) => `E-Mail: ${address}`,
    phone: (number) => `Telefon: ${number}`,
    tax_id: (id) => `USt-IdNr.: ${id}`,
    tax_number: (number) => `Steuernummer: ${number}`,
    customer_tax_id: (id) => `USt-IdNr.: ${id}`,
    number: credit ? "Beleg-Nr." : "Rechnungs-Nr.",
    issue_date: "Datum",
    corrected_invoice: "Zur Rechnung",
    dated: (date) => `vom ${date}`,
    due_date: "Fällig am",
    service_date: "Leistungsdatum",
    service_period: "Leistungszeitraum",
    until: (date) => `bis ${date}`,
    currency: ["Währung", (data.currency || "EUR").toUpperCase()],
    bill_to: "Rechnungsempfänger",
    columns: ["Pos.", "Beschreibung", "Menge", "Einzelpreis", "Gesamt"],
    subtotal: "Zwischensumme",
    discount: "Rabatt",
    subtotal_after_discount: "Netto nach Rabatt",
    taxes: data.tax_breakdown.map((row) => [tax(row), row.tax_amount]),
    total: "Gesamtbetrag",
    amount_paid: "Bereits beglichen",
    amount_due: "Offener Betrag",
    small_business: data.kleinunternehmer
      ? "Kleinunternehmer gemäß §19 Abs.1 UStG: keine Umsatzsteuer ausgewiesen."
      : null,
    reverse_charge: data.tax_breakdown.some(
      ({ category_code }) => (category_code || "").toUpperCase() === "AE",
    )
      ? "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge)."
      : null,
    payment_terms: (terms) => `Zahlungsbedingungen: ${terms}`,
    notes: "Anmerkungen",
    footer: (total) =>
      `E-Rechnung (${title} · ZUGFeRD/Factur-X) mit eingebettetem XML. Gesamt ${total}`,
    page: (page, pages) => `Seite ${page} von ${pages}`,
  };
}
