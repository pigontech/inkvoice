/** The tax on sales of a country, as the first setup offers it. */
export interface CountryTaxes {
  /** What invoices call it. They print it with the rate: "USt. (19%)". */
  name: string;
  /** The rates, the standard one first. None where the business has to say its own. */
  rates: number[];
  /** The key of a text to read before choosing. */
  warning?: string;
}

/** In the language of a region ("fr-BE"), else in the first one. */
function inLanguage(text: string | Record<string, string>, locale: string): string {
  if (typeof text === "string") return text;
  return text[locale.split("-")[0].toLowerCase()] ?? Object.values(text)[0];
}

interface Row {
  /** The name on invoices, or one for each language of the country, the first for any other. */
  name: string | Record<string, string>;
  rates: number[];
  warning?: string;
}

/**
 * Checked in December 2026. A country is missing where one rate can't be right:
 * in the United States each state and city has its own, Brazil has several taxes
 * at once, and South Korea takes electronic tax invoices only.
 */
const TAXES: Record<string, Row> = {
  AE: { name: "VAT", rates: [5] },
  AT: { name: "USt.", rates: [20, 13, 10, 4.9] },
  AU: { name: "GST", rates: [10] },
  BE: { name: { nl: "BTW", fr: "TVA", de: "MwSt." }, rates: [21, 12, 6] },
  BG: { name: "ДДС", rates: [20, 9] },
  // The rate follows the customer's province: 5% GST, or 13% to 15% HST.
  CA: {
    name: { en: "GST/HST", fr: "TPS/TVH" },
    rates: [],
    warning: "settings.onboarding_tax_canada",
  },
  CH: { name: { de: "MWST", fr: "TVA", it: "IVA" }, rates: [8.1, 3.8, 2.6] },
  CY: { name: "ΦΠΑ", rates: [19, 9, 5] },
  CZ: { name: "DPH", rates: [21, 12] },
  DE: { name: "USt.", rates: [19, 7] },
  DK: { name: "Moms", rates: [25] },
  EE: { name: "KM", rates: [24, 13, 9] },
  ES: { name: "IVA", rates: [21, 10, 4] },
  FI: { name: "ALV", rates: [25.5, 13.5, 10] },
  FR: { name: "TVA", rates: [20, 10, 5.5] },
  GB: { name: "VAT", rates: [20, 5] },
  GR: { name: "ΦΠΑ", rates: [24, 13, 6], warning: "settings.onboarding_tax_greece" },
  HR: { name: "PDV", rates: [25, 13, 5] },
  HU: { name: "ÁFA", rates: [27, 18, 5] },
  IE: { name: "VAT", rates: [23, 13.5, 9] },
  IL: { name: "מע״מ", rates: [18] },
  // An invoice has to name CGST and SGST, or IGST, each with its own rate.
  IN: { name: "GST", rates: [], warning: "settings.onboarding_tax_india" },
  IS: { name: "VSK", rates: [24, 11] },
  IT: { name: "IVA", rates: [22, 10, 5, 4] },
  JP: { name: "消費税", rates: [10, 8] },
  LT: { name: "PVM", rates: [21, 12, 5] },
  LU: { name: "TVA", rates: [17, 14, 8, 3] },
  LV: { name: "PVN", rates: [21, 12, 5] },
  MT: { name: "VAT", rates: [18, 7, 5] },
  MX: { name: "IVA", rates: [16] },
  NL: { name: "BTW", rates: [21, 9] },
  NO: { name: "MVA", rates: [25, 15, 12] },
  NZ: { name: "GST", rates: [15] },
  PL: { name: "VAT", rates: [23, 8, 5] },
  PT: { name: "IVA", rates: [23, 13, 6] },
  RO: { name: "TVA", rates: [21, 11] },
  SE: { name: "Moms", rates: [25, 12, 6] },
  SG: { name: "GST", rates: [9] },
  SI: { name: "DDV", rates: [22, 9.5, 5] },
  SK: { name: "DPH", rates: [23, 19, 5] },
  TR: { name: "KDV", rates: [20, 10, 1] },
  ZA: { name: "VAT", rates: [15] },
};

/** Places with other rates than the rest of their country, by postal code. None: another tax, or none at all. */
const PLACES: [country: string, postalCode: RegExp, rates: number[]][] = [
  ["AT", /^(6691|699[123])$/, [19, 13, 10, 4.9]], // Jungholz, Mittelberg
  ["DE", /^(27498|78266)$/, []], // Heligoland, Büsingen
  ["ES", /^(35|38|51|52)/, []], // Canary Islands (IGIC), Ceuta and Melilla (IPSI)
  ["FR", /^97[124]/, [8.5, 2.1]], // Guadeloupe, Martinique, Réunion
  ["FR", /^97[35678]/, []], // French Guiana, Mayotte and others without TVA
  ["IT", /^(22061|23041)$/, []], // Campione, Livigno
  ["NO", /^917/, []], // Svalbard
  ["PT", /^9[0-4]/, [22, 12, 4]], // Madeira
  ["PT", /^9[5-9]/, [16, 9, 4]], // Azores
];

function placeRates(country: string, postalCode: string): number[] | undefined {
  // Also as "D-78266" or "9000-012".
  const code = postalCode.replace(/^\s*[A-Z]{1,2}\s*-/i, "").replace(/\s/g, "");
  return PLACES.find(([c, pattern]) => c === country && pattern.test(code))?.[2];
}

/** The tax a business in this place charges, in the language of its region ("fr-BE"). */
export function taxesOf(country: string, locale: string, postalCode = ""): CountryTaxes | null {
  const row = TAXES[country];
  if (!row) return null;
  const here = placeRates(country, postalCode);
  if (here?.length === 0) {
    return { name: "", rates: [], warning: "settings.onboarding_tax_place" };
  }
  return { ...row, rates: here ?? row.rates, name: inLanguage(row.name, locale) };
}

/** What a business calls the number that says who it is for the tax office, and how one looks. */
const TAX_IDS: Record<string, { name: string; example: string }> = {
  AE: { name: "TRN", example: "100123456700003" },
  AT: { name: "UID-Nummer", example: "ATU12345678" },
  AU: { name: "ABN", example: "12 345 678 901" },
  BE: { name: "BTW-nummer / N° TVA", example: "BE0123456789" },
  BG: { name: "ИН по ДДС", example: "BG123456789" },
  CA: { name: "GST/HST number", example: "123456789 RT0001" },
  CH: { name: "UID", example: "CHE-123.456.789 MWST" },
  CY: { name: "Αριθμός ΦΠΑ", example: "CY12345678X" },
  CZ: { name: "DIČ", example: "CZ12345678" },
  DE: { name: "USt-IdNr.", example: "DE123456789" },
  DK: { name: "CVR-nr.", example: "DK12345678" },
  EE: { name: "KMKR", example: "EE123456789" },
  ES: { name: "NIF", example: "B12345678" },
  FI: { name: "ALV-numero", example: "FI12345678" },
  FR: { name: "Numéro de TVA", example: "FR12345678901" },
  GB: { name: "VAT number", example: "GB123456789" },
  GR: { name: "ΑΦΜ", example: "EL123456789" },
  HR: { name: "OIB", example: "HR12345678901" },
  HU: { name: "Adószám", example: "HU12345678" },
  IE: { name: "VAT number", example: "IE1234567WA" },
  IN: { name: "GSTIN", example: "22AAAAA0000A1Z5" },
  IS: { name: "VSK-númer", example: "12345" },
  IT: { name: "Partita IVA", example: "IT12345678901" },
  JP: { name: "登録番号", example: "T1234567890123" },
  LT: { name: "PVM kodas", example: "LT123456789" },
  LU: { name: "N° TVA", example: "LU12345678" },
  LV: { name: "PVN numurs", example: "LV12345678901" },
  MT: { name: "VAT number", example: "MT12345678" },
  MX: { name: "RFC", example: "ABC010203AB9" },
  NL: { name: "Btw-id", example: "NL123456789B01" },
  NO: { name: "Org.nr.", example: "NO 123 456 789 MVA" },
  NZ: { name: "GST number", example: "123-456-789" },
  PL: { name: "NIP", example: "PL1234567890" },
  PT: { name: "NIF", example: "PT123456789" },
  RO: { name: "CIF", example: "RO12345678" },
  SE: { name: "Momsreg.nr", example: "SE123456789001" },
  SG: { name: "GST Reg. No.", example: "M12345678X" },
  SI: { name: "ID za DDV", example: "SI12345678" },
  SK: { name: "IČ DPH", example: "SK1234567890" },
  TR: { name: "Vergi numarası", example: "1234567890" },
  US: { name: "EIN", example: "12-3456789" },
  ZA: { name: "VAT number", example: "4123456789" },
};

/** Countries whose number is a VAT ID, with their code in front. Spain's own invoices use the NIF. */
const VAT_ID =
  /^(AT|BE|BG|CH|CY|CZ|DE|DK|EE|FI|FR|GB|GR|HR|HU|IE|IT|LT|LU|LV|MT|NL|NO|PL|PT|RO|SE|SI|SK)$/;

/** The tax number of a business in this country: its name there, an example, and whether it is a VAT ID. */
export function taxIdOf(country: string): { name: string; example: string; vat: boolean } | null {
  const row = TAX_IDS[country];
  return row ? { ...row, vat: VAT_ID.test(country) } : null;
}

/**
 * What an invoice says for a small business that charges no VAT. Belgium and
 * France prescribe the words, the others only that the exemption is named. Only
 * a proposal: who is exempt for another reason writes that instead.
 */
const EXEMPT: Record<string, string | Record<string, string>> = {
  AT: "Steuerfrei gemäß § 6 Abs. 1 Z 27 UStG (Kleinunternehmer)",
  BE: {
    nl: "Bijzondere vrijstellingsregeling van belasting",
    fr: "Régime particulier de la franchise de taxe",
  },
  DE: "Umsatzsteuerfrei nach § 19 UStG (Steuerbefreiung für Kleinunternehmer).",
  FR: "TVA non applicable, article 293 B du CGI",
  IT: "Regime forfettario ai sensi dell'articolo 1, commi da 54 a 89, della Legge n. 190/2014",
  NL: "Vrijgesteld van btw (kleineondernemersregeling)",
};

/** The sentence for the notes of a business that charges no tax, empty where there is none to propose. */
export function exemptionNote(country: string, locale: string): string {
  return inLanguage(EXEMPT[country] ?? "", locale);
}

const EU = "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split(
  " ",
);

/**
 * How an e-invoice learns why a business charges no VAT. Germany's small
 * businesses have a setting for it. Elsewhere in the EU it is a tax of 0% that
 * is exempt (category E) and has the reason as its name; without one, 0% would
 * say that the sale is taxed at a zero rate.
 */
export function exemptionOf(
  country: string,
  note: string,
): { setting?: string; tax?: { name: string; rate: number; category_code: string } } {
  const reason = note.trim();
  if (country === "DE" && /§\s*19(?!\d)/.test(reason)) {
    return { setting: "einvoice_kleinunternehmer" };
  }
  if (!reason || !EU.includes(country)) return {};
  return { tax: { name: reason.slice(0, 100).trim(), rate: 0, category_code: "E" } };
}
