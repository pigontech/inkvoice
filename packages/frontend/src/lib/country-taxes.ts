/** The tax on sales of a country, as the first setup offers it. */
export interface CountryTaxes {
  /** What invoices call it. They print it with the rate: "USt. (19%)". */
  name: string;
  /** The rates, the standard one first. */
  rates: number[];
  /** The key of a text to read before one is ticked. */
  warning?: string;
}

interface Row {
  /** The name on invoices, or one for each language of the country, the first for any other. */
  name: string | Record<string, string>;
  rates: number[];
  warning?: string;
}

/**
 * Checked in December 2026. Where a state, a province or a city adds a tax of
 * its own, there is no list, or a warning with it.
 */
const TAXES: Record<string, Row> = {
  AT: { name: "USt.", rates: [20, 13, 10] },
  AU: { name: "GST", rates: [10] },
  BE: { name: { nl: "BTW", fr: "TVA" }, rates: [21, 12, 6] },
  BG: { name: "ДДС", rates: [20, 9] },
  CA: {
    name: { en: "GST", fr: "TPS" },
    rates: [5],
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
  GR: { name: "ΦΠΑ", rates: [24, 13, 6] },
  HR: { name: "PDV", rates: [25, 13, 5] },
  HU: { name: "ÁFA", rates: [27, 18, 5] },
  IE: { name: "VAT", rates: [23, 13.5, 9] },
  IN: { name: "GST", rates: [18, 5] },
  IS: { name: "VSK", rates: [24, 11] },
  IT: { name: "IVA", rates: [22, 10, 5, 4] },
  LT: { name: "PVM", rates: [21, 12, 5] },
  LU: { name: "TVA", rates: [17, 14, 8, 3] },
  LV: { name: "PVN", rates: [21, 12, 5] },
  MT: { name: "VAT", rates: [18, 7, 5] },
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

/** The tax a business in this country charges, in the language of its region ("fr-BE"). */
export function taxesOf(country: string, locale: string): CountryTaxes | null {
  const row = TAXES[country];
  if (!row) return null;
  const { name } = row;
  return {
    ...row,
    name:
      typeof name === "string"
        ? name
        : (name[locale.split("-")[0].toLowerCase()] ?? Object.values(name)[0]),
  };
}

/** What a business calls the number that says who it is for the tax office, and how one looks. */
const TAX_IDS: Record<string, { name: string; example: string }> = {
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
  LT: { name: "PVM kodas", example: "LT123456789" },
  LU: { name: "N° TVA", example: "LU12345678" },
  LV: { name: "PVN numurs", example: "LV12345678901" },
  MT: { name: "VAT number", example: "MT12345678" },
  MX: { name: "RFC", example: "XAXX010101000" },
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

/** What the notes say for a business that charges no tax, and the setting that says it to an e-invoice. */
const EXEMPT: Record<string, { note: string; setting?: string }> = {
  DE: {
    note: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
    setting: "einvoice_kleinunternehmer",
  },
};

export function exemptionOf(country: string): { note: string; setting?: string } | null {
  return EXEMPT[country] ?? null;
}
