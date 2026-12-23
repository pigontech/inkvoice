/**
 * What a business's country calls its tax on sales, and its tax IDs, in the
 * languages documents are written in. A line or total with a tax definition
 * prints that one's name; these are for the column over them.
 */

export type DocumentLanguage = "en" | "tr" | "de" | "es" | "fr";

const EU = "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE";

/** Countries that number their VAT payers with a VAT ID, which starts with their code. */
const VAT_ID_COUNTRIES = new Set(`${EU} GB CH LI NO`.split(" "));

/** Countries with a value-added tax, whatever they call it at home. */
const VAT_COUNTRIES = new Set([
  ...VAT_ID_COUNTRIES,
  ..."TR IS MC RS BA ME MK AL MD UA GE AM IL ZA AE SA BH OM EG KE NG GH MA TN".split(" "),
  ..."MX AR CL CO EC UY PY BO GT SV CR VE TH VN PH KR ID CN KZ".split(" "),
]);

const GST_COUNTRIES = new Set(["AU", "NZ", "IN", "SG"]);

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

const code = (country: string | null | undefined) => (country || "").trim().toUpperCase();

/** "VAT", "GST", "Sales tax" or plain "Tax", for a business in `country`. */
export function taxName(country: string | null | undefined, language: DocumentLanguage): string {
  const words = TAX_WORDS[language];
  const seller = code(country);
  if (language === "de" && (seller === "CH" || seller === "LI")) return "MWST";
  if (VAT_COUNTRIES.has(seller)) return words.vat;
  if (GST_COUNTRIES.has(seller)) return words.gst;
  return seller === "US" ? words.sales_tax : words.tax;
}

/**
 * What a tax ID is called: a VAT ID where the country has them, or where the
 * number itself starts with the code of one that does.
 */
export function taxIdName(
  id: string | null | undefined,
  country: string | null | undefined,
  language: DocumentLanguage,
  whose: "own" | "customer" = "own",
): string {
  const words = TAX_WORDS[language];
  const prefix = code(id).slice(0, 2).replace("EL", "GR");
  const vat = VAT_ID_COUNTRIES.has(prefix) || VAT_ID_COUNTRIES.has(code(country));
  if (language === "es" && code(country) === "ES") {
    return whose === "customer" ? "NIF del cliente" : "NIF";
  }
  if (whose === "customer") return vat ? words.customer_vat_id : words.customer_tax_id;
  return vat ? words.vat_id : words.tax_id;
}
