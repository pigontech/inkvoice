/** What a scheme's number is; the text is `peppol.scheme_<kind>`. */
export type SchemeKind = "vat" | "company" | "tax" | "establishment" | "address" | "authority";

export interface PeppolScheme {
  /** The EAS code, as it goes into an e-invoice. */
  code: string;
  /** Its name in the Peppol code list, which people type too ("DE:VAT"). */
  name: string;
  /** ISO 3166-1 alpha-2, or null for one that works in every country. */
  country: string | null;
  /** Null for the international ones, which their `local` name explains. */
  kind: SchemeKind | null;
  /** What the number is called where it is used. */
  local?: string;
}

/**
 * The electronic address schemes (EAS) a business can have on the Peppol
 * network, from the Peppol participant identifier code list 9.8: active ones
 * only. A country's usual one comes first. The server knows the names and the
 * codes as well (utils/electronic-address.ts).
 */
export const PEPPOL_SCHEMES: PeppolScheme[] = [
  { code: "0088", name: "GLN", country: null, kind: null, local: "GLN" },
  { code: "0060", name: "DUNS", country: null, kind: null, local: "D-U-N-S" },
  { code: "0199", name: "LEI", country: null, kind: null, local: "LEI" },
  { code: "0209", name: "GS1", country: null, kind: null, local: "GS1" },
  { code: "9922", name: "AD:VAT", country: "AD", kind: "vat" },
  { code: "0235", name: "AE:TIN", country: "AE", kind: "tax", local: "TIN" },
  { code: "9923", name: "AL:VAT", country: "AL", kind: "vat" },
  { code: "9914", name: "AT:VAT", country: "AT", kind: "vat", local: "UID" },
  { code: "9919", name: "AT:KUR", country: "AT", kind: "company", local: "KUR" },
  { code: "9915", name: "AT:GOV", country: "AT", kind: "authority" },
  { code: "0151", name: "AU:ABN", country: "AU", kind: "company", local: "ABN" },
  { code: "9924", name: "BA:VAT", country: "BA", kind: "vat" },
  { code: "0208", name: "BE:EN", country: "BE", kind: "company", local: "KBO/BCE" },
  { code: "9925", name: "BE:VAT", country: "BE", kind: "vat" },
  { code: "9926", name: "BG:VAT", country: "BG", kind: "vat" },
  { code: "9927", name: "CH:VAT", country: "CH", kind: "vat", local: "MWST/TVA/IVA" },
  { code: "0183", name: "CH:UIDB", country: "CH", kind: "company", local: "UID" },
  { code: "9928", name: "CY:VAT", country: "CY", kind: "vat" },
  { code: "9929", name: "CZ:VAT", country: "CZ", kind: "vat", local: "DIČ" },
  { code: "9930", name: "DE:VAT", country: "DE", kind: "vat", local: "USt-IdNr." },
  { code: "0246", name: "DE:GEBA", country: "DE", kind: "address", local: "GEBA" },
  { code: "0204", name: "DE:LWID", country: "DE", kind: "authority", local: "Leitweg-ID" },
  { code: "0184", name: "DK:DIGST", country: "DK", kind: "company", local: "CVR" },
  { code: "0198", name: "DK:ERST", country: "DK", kind: "vat", local: "SE" },
  { code: "0096", name: "DK:P", country: "DK", kind: "establishment", local: "P" },
  { code: "0191", name: "EE:CC", country: "EE", kind: "company" },
  { code: "9931", name: "EE:VAT", country: "EE", kind: "vat" },
  { code: "9920", name: "ES:VAT", country: "ES", kind: "vat", local: "NIF" },
  { code: "0216", name: "FI:OVT2", country: "FI", kind: "company", local: "OVT" },
  { code: "0225", name: "FR:CTC", country: "FR", kind: "address" },
  { code: "0002", name: "FR:SIRENE", country: "FR", kind: "company", local: "SIREN" },
  { code: "0009", name: "FR:SIRET", country: "FR", kind: "establishment", local: "SIRET" },
  { code: "9957", name: "FR:VAT", country: "FR", kind: "vat" },
  { code: "9932", name: "GB:VAT", country: "GB", kind: "vat" },
  { code: "9933", name: "GR:VAT", country: "GR", kind: "vat", local: "ΑΦΜ" },
  { code: "9934", name: "HR:VAT", country: "HR", kind: "vat", local: "OIB" },
  { code: "9910", name: "HU:VAT", country: "HU", kind: "vat" },
  { code: "9935", name: "IE:VAT", country: "IE", kind: "vat" },
  { code: "0196", name: "IS:KTNR", country: "IS", kind: "company", local: "Kennitala" },
  { code: "0211", name: "IT:IVA", country: "IT", kind: "vat", local: "Partita IVA" },
  { code: "0210", name: "IT:CFI", country: "IT", kind: "tax", local: "Codice fiscale" },
  { code: "0201", name: "IT:CUUO", country: "IT", kind: "authority", local: "IPA" },
  { code: "0188", name: "JP:SST", country: "JP", kind: "company" },
  { code: "0221", name: "JP:IIN", country: "JP", kind: "tax" },
  { code: "9936", name: "LI:VAT", country: "LI", kind: "vat" },
  { code: "0200", name: "LT:LEC", country: "LT", kind: "company" },
  { code: "9937", name: "LT:VAT", country: "LT", kind: "vat" },
  { code: "9938", name: "LU:VAT", country: "LU", kind: "vat" },
  { code: "0240", name: "LU:MAT", country: "LU", kind: "company", local: "Matricule" },
  { code: "0218", name: "LV:URN", country: "LV", kind: "company" },
  { code: "9939", name: "LV:VAT", country: "LV", kind: "vat" },
  { code: "9940", name: "MC:VAT", country: "MC", kind: "vat" },
  { code: "9941", name: "ME:VAT", country: "ME", kind: "vat" },
  { code: "9942", name: "MK:VAT", country: "MK", kind: "vat" },
  { code: "9943", name: "MT:VAT", country: "MT", kind: "vat" },
  { code: "0230", name: "MY:EIF", country: "MY", kind: "address" },
  { code: "0244", name: "NG:TID", country: "NG", kind: "tax", local: "TIN" },
  { code: "0106", name: "NL:KVK", country: "NL", kind: "company", local: "KVK" },
  { code: "9944", name: "NL:VAT", country: "NL", kind: "vat", local: "btw-id" },
  { code: "0190", name: "NL:OINO", country: "NL", kind: "authority", local: "OIN" },
  { code: "0192", name: "NO:ORG", country: "NO", kind: "company" },
  { code: "0248", name: "OM:VAT", country: "OM", kind: "vat" },
  { code: "9945", name: "PL:VAT", country: "PL", kind: "vat", local: "NIP" },
  { code: "9946", name: "PT:VAT", country: "PT", kind: "vat", local: "NIF" },
  { code: "9947", name: "RO:VAT", country: "RO", kind: "vat" },
  { code: "9948", name: "RS:VAT", country: "RS", kind: "vat", local: "PIB" },
  { code: "0007", name: "SE:ORGNR", country: "SE", kind: "company" },
  { code: "0195", name: "SG:UEN", country: "SG", kind: "company", local: "UEN" },
  { code: "9949", name: "SI:VAT", country: "SI", kind: "vat" },
  { code: "0245", name: "SK:DIC", country: "SK", kind: "tax", local: "DIČ" },
  { code: "0158", name: "SK:ICO", country: "SK", kind: "company", local: "IČO" },
  { code: "9950", name: "SK:VAT", country: "SK", kind: "vat", local: "IČ DPH" },
  { code: "9951", name: "SM:VAT", country: "SM", kind: "vat" },
  { code: "9952", name: "TR:VAT", country: "TR", kind: "vat", local: "VKN" },
  { code: "9959", name: "US:EIN", country: "US", kind: "tax", local: "EIN" },
  { code: "9953", name: "VA:VAT", country: "VA", kind: "vat" },
];

/** The table's row for a code or for a name of the Peppol list. */
export function findScheme(value: string): PeppolScheme | undefined {
  const wanted = value.replace(/\s+/g, "").toUpperCase();
  return PEPPOL_SCHEMES.find((s) => s.code === wanted || s.name === wanted);
}

/** Takes "9930:DE123456789" apart. Without a known scheme in front, `scheme` is empty. */
export function takeApart(address: string): { scheme: string; id: string } {
  const text = address.trim().replace(/^iso6523-actorid-upis::/i, "");
  for (let i = text.indexOf(":"); i > 0; i = text.indexOf(":", i + 1)) {
    const scheme = findScheme(text.slice(0, i));
    if (scheme) return { scheme: scheme.code, id: text.slice(i + 1).trim() };
  }
  return { scheme: "", id: text };
}

/** The scheme a business in this country usually has: a GLN where there is none of its own. */
export function usualScheme(country: string): PeppolScheme {
  const own = PEPPOL_SCHEMES.find((s) => s.country === country.toUpperCase());
  return own ?? PEPPOL_SCHEMES[0];
}

/** Whether a stored scheme is one that a business in this country can have. */
export function fitsCountry(value: string, country: string): boolean {
  const scheme = findScheme(value);
  return !!scheme && (scheme.country === null || scheme.country === country.toUpperCase());
}

/**
 * The schemes in the order a select shows them: the country's own, then the
 * international ones, then the other countries by name. Those of public
 * authorities are for customers only.
 */
export function schemeOptions(
  country: string,
  language: string,
  t: (key: string) => string,
  { authorities = false } = {},
): Array<{ value: string; label: string }> {
  const own = country.toUpperCase();
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([language], { type: "region" });
  } catch {
    // Older browsers show the country code.
  }
  const collator = new Intl.Collator(language);
  const rank = (s: PeppolScheme) => (s.country === own ? 0 : s.country === null ? 1 : 2);
  const place = (s: PeppolScheme) => (s.country ? (names?.of(s.country) ?? s.country) : "");
  return PEPPOL_SCHEMES.filter((s) => authorities || s.kind !== "authority")
    .sort((a, b) => rank(a) - rank(b) || collator.compare(place(a), place(b)))
    .map((s) => {
      const what = s.kind ? t(`peppol.scheme_${s.kind}`) : s.local;
      const local = s.kind && s.local && s.local !== what ? ` (${s.local})` : "";
      return {
        value: s.code,
        label: [s.code, place(s), `${what}${local}`].filter(Boolean).join(" · "),
      };
    });
}
