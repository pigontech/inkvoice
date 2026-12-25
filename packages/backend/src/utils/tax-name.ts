/**
 * What a business's country calls its tax on sales, and its tax IDs, in the
 * languages documents are written in. A line or total with a tax definition
 * prints that one's name; these are for the column over them.
 */

export type DocumentLanguage = "en" | "tr" | "de" | "es" | "fr";

export const EU =
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE";

/** Countries that number their VAT payers with a VAT ID, which starts with their code. */
const VAT_ID_COUNTRIES = new Set(`${EU} GB CH LI NO`.split(" "));

/** What a VAT ID starts with: such a country's code, EL in Greece, XI in Northern Ireland. */
const VAT_ID_PREFIXES = new Set([...VAT_ID_COUNTRIES, "EL", "XI"]);

export const hasVatIds = (country: string | null | undefined) =>
  VAT_ID_COUNTRIES.has(countryCode(country));

/** Countries with a value-added tax, whatever they call it at home. */
const VAT_COUNTRIES = new Set([
  ...VAT_ID_COUNTRIES,
  ..."TR IS MC RS BA ME MK AL MD UA GE AM IL ZA AE SA BH OM EG KE NG GH MA TN".split(" "),
  ..."MX AR CL CO EC UY PY BO GT SV CR NI VE TH VN PH KR ID CN KZ".split(" "),
]);

const GST_COUNTRIES = new Set(["AU", "NZ", "IN", "SG"]);

/** Las Palmas, Santa Cruz de Tenerife, Ceuta and Melilla: in Spain, but without its VAT. */
const SPAIN_WITHOUT_VAT = /^(35|38|51|52)/;

interface TaxWords {
  vat: string;
  gst: string;
  sales_tax: string;
  /** Any other country, one with several taxes (Canada), and none at all. */
  tax: string;
  vat_id: string;
  tax_id: string;
  customer_vat_id: string;
  customer_tax_id: string;
}

const TAX_WORDS: Record<DocumentLanguage, TaxWords> = {
  en: {
    vat: "VAT",
    gst: "GST",
    sales_tax: "Sales tax",
    tax: "Tax",
    vat_id: "VAT ID",
    tax_id: "Tax ID",
    customer_vat_id: "Customer VAT ID",
    customer_tax_id: "Customer tax ID",
  },
  tr: {
    vat: "KDV",
    gst: "GST",
    sales_tax: "Satış vergisi",
    tax: "Vergi",
    vat_id: "KDV numarası",
    tax_id: "Vergi numarası",
    customer_vat_id: "Müşterinin KDV numarası",
    customer_tax_id: "Müşterinin vergi numarası",
  },
  de: {
    vat: "USt.",
    gst: "GST",
    sales_tax: "Sales Tax",
    tax: "Steuer",
    vat_id: "USt-IdNr.",
    tax_id: "Steuernummer",
    customer_vat_id: "USt-IdNr. des Kunden",
    customer_tax_id: "Steuernummer des Kunden",
  },
  es: {
    vat: "IVA",
    gst: "GST",
    sales_tax: "Impuesto sobre ventas",
    tax: "Impuesto",
    vat_id: "NIF-IVA",
    tax_id: "Identificación fiscal",
    customer_vat_id: "NIF-IVA del cliente",
    customer_tax_id: "Identificación fiscal del cliente",
  },
  fr: {
    vat: "TVA",
    gst: "GST",
    sales_tax: "Taxe de vente",
    tax: "Taxe",
    vat_id: "Numéro de TVA",
    tax_id: "Identifiant fiscal",
    customer_vat_id: "Numéro de TVA du client",
    customer_tax_id: "Identifiant fiscal du client",
  },
};

export const countryCode = (country: string | null | undefined) =>
  (country || "").trim().toUpperCase();

/** A tax ID without the spaces, dots, hyphens and slashes people put into it, in capitals. */
export const bareTaxId = (id: string | null | undefined) =>
  (id ?? "").replace(/[\s.\-/]/g, "").toUpperCase();

/**
 * A VAT ID as the rules read it: without spaces, dots and hyphens, in capitals.
 * Null for a number without a country in front (BR-CO-09), such as a tax number
 * from the United States, for one from Mexico, see taxIdName(), and for a word
 * such as "none". An Italian codice fiscale has six letters in front, no VAT ID
 * more than four.
 */
export function vatIdOf(
  id: string | null | undefined,
  country: string | null | undefined,
): string | null {
  const vatId = bareTaxId(id);
  if (countryCode(country) === "MX" || !/^[A-Z]{2,4}\d/.test(vatId)) return null;
  const prefix = vatId.slice(0, 2);
  return VAT_ID_PREFIXES.has(prefix) || prefix === countryCode(country) ? vatId : null;
}

type TaxKind = "vat" | "gst" | "sales_tax" | "tax";

export interface TaxedBusiness {
  country: string | null | undefined;
  postal_code?: string | null;
  /** "Tax label" in Settings, "Tax" until someone changes it. */
  tax_label?: string | null;
}

function taxKind({ country, postal_code }: TaxedBusiness): TaxKind {
  const seller = countryCode(country);
  if (seller === "ES" && SPAIN_WITHOUT_VAT.test((postal_code || "").trim())) return "tax";
  if (VAT_COUNTRIES.has(seller)) return "vat";
  if (GST_COUNTRIES.has(seller)) return "gst";
  return seller === "US" ? "sales_tax" : "tax";
}

/**
 * What the business calls its tax: "VAT", "GST", "Sales tax" or plain "Tax" by
 * its country, or the label from Settings. A label from the list, such as
 * "VAT", is translated; any other is printed as typed.
 */
export function taxName(business: TaxedBusiness, language: DocumentLanguage): string {
  const label = (business.tax_label || "").trim();
  let kind = taxKind(business);
  if (label && label !== "Tax") {
    const kinds: TaxKind[] = ["vat", "gst", "sales_tax", "tax"];
    const known = kinds.find((k) => Object.values(TAX_WORDS).some((words) => words[k] === label));
    if (!known) return label;
    kind = known;
  }
  const seller = countryCode(business.country);
  if (language === "de" && kind === "vat" && (seller === "CH" || seller === "LI")) return "MWST";
  return TAX_WORDS[language][kind];
}

/**
 * What a tax ID is called. The number decides, as people type any number there:
 * a VAT ID starts with the code of a country that has them. Mexico's tax ID
 * starts with letters of the name, which can look like one.
 */
export function taxIdName(
  id: string | null | undefined,
  country: string | null | undefined,
  language: DocumentLanguage,
  whose: "own" | "customer" = "own",
): string {
  const words = TAX_WORDS[language];
  const number = countryCode(id);
  const vat = VAT_ID_PREFIXES.has(number.slice(0, 2)) && countryCode(country) !== "MX";
  if (language === "es" && countryCode(country) === "ES") {
    return whose === "customer" ? "NIF del cliente" : "NIF";
  }
  if (language === "de" && vat && number.startsWith("CHE")) {
    return whose === "customer" ? "MWST-Nr. des Kunden" : "MWST-Nr.";
  }
  if (whose === "customer") return vat ? words.customer_vat_id : words.customer_tax_id;
  return vat ? words.vat_id : words.tax_id;
}
