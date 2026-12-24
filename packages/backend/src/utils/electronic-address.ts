/**
 * The electronic address of a business in an e-invoice (BT-34 for the seller,
 * BT-49 for the buyer) and on the Peppol network: a scheme, which is a code of
 * the EAS list, and the number under it.
 */

/** The EAS codes the validators of EN 16931 accept. */
const EAS_CODES = new Set(
  (
    "0002 0007 0009 0037 0060 0088 0096 0097 0106 0130 0135 0142 0147 0151 0154 0158 0170 0177 " +
    "0183 0184 0188 0190 0191 0192 0193 0194 0195 0196 0198 0199 0200 0201 0202 0203 0204 0205 " +
    "0208 0209 0210 0211 0212 0213 0215 0216 0217 0218 0219 0220 0221 0225 0230 0235 0240 0242 " +
    "0244 0245 0246 0248 9910 9913 9914 9915 9918 9919 9920 9922 9923 9924 9925 9926 9927 9928 " +
    "9929 9930 9931 9932 9933 9934 9935 9936 9937 9938 9939 9940 9941 9942 9943 9944 9945 9946 " +
    "9947 9948 9949 9950 9951 9952 9953 9957 9959 AN AQ AS AU EM"
  ).split(" "),
);

/** The names of the Peppol participant identifier code list, which people write for a code. */
const CODE_BY_NAME: Record<string, string> = {
  "FR:SIRENE": "0002",
  "SE:ORGNR": "0007",
  "FR:SIRET": "0009",
  "FI:OVT": "0037",
  DUNS: "0060",
  GLN: "0088",
  "DK:P": "0096",
  "NL:KVK": "0106",
  "AU:ABN": "0151",
  "SK:ICO": "0158",
  "CH:UIDB": "0183",
  "DK:DIGST": "0184",
  "JP:SST": "0188",
  "NL:OINO": "0190",
  "EE:CC": "0191",
  "NO:ORG": "0192",
  "SG:UEN": "0195",
  "IS:KTNR": "0196",
  "DK:ERST": "0198",
  LEI: "0199",
  "LT:LEC": "0200",
  "IT:CUUO": "0201",
  "DE:LWID": "0204",
  "BE:EN": "0208",
  GS1: "0209",
  "IT:CFI": "0210",
  "IT:IVA": "0211",
  "FI:OVT2": "0216",
  "LV:URN": "0218",
  "JP:IIN": "0221",
  "FR:CTC": "0225",
  "MY:EIF": "0230",
  "AE:TIN": "0235",
  "LU:MAT": "0240",
  "NG:TID": "0244",
  "SK:DIC": "0245",
  "DE:GEBA": "0246",
  "OM:VAT": "0248",
  "HU:VAT": "9910",
  "AT:VAT": "9914",
  "AT:GOV": "9915",
  "AT:KUR": "9919",
  "ES:VAT": "9920",
  "AD:VAT": "9922",
  "AL:VAT": "9923",
  "BA:VAT": "9924",
  "BE:VAT": "9925",
  "BG:VAT": "9926",
  "CH:VAT": "9927",
  "CY:VAT": "9928",
  "CZ:VAT": "9929",
  "DE:VAT": "9930",
  "EE:VAT": "9931",
  "GB:VAT": "9932",
  "GR:VAT": "9933",
  "HR:VAT": "9934",
  "IE:VAT": "9935",
  "LI:VAT": "9936",
  "LT:VAT": "9937",
  "LU:VAT": "9938",
  "LV:VAT": "9939",
  "MC:VAT": "9940",
  "ME:VAT": "9941",
  "MK:VAT": "9942",
  "MT:VAT": "9943",
  "NL:VAT": "9944",
  "PL:VAT": "9945",
  "PT:VAT": "9946",
  "RO:VAT": "9947",
  "RS:VAT": "9948",
  "SI:VAT": "9949",
  "SK:VAT": "9950",
  "SM:VAT": "9951",
  "TR:VAT": "9952",
  "VA:VAT": "9953",
  "FR:VAT": "9957",
  "US:EIN": "9959",
};

/** Accepted by EN 16931, but not on the EAS list of PEPPOL BIS Billing 3.0 (PEPPOL-EN16931-CL008). */
const NOT_ON_PEPPOL = new Set(
  (
    "0037 0147 0154 0170 0177 0193 0194 0202 0203 0205 0212 0213 0215 0217 0219 0220 " +
    "AN AQ AS AU EM"
  ).split(" "),
);

/**
 * Schemes whose identifiers may have dots or hyphens (0204, 0225, 0242, 0246),
 * those without a clear format, and the ones for email and other networks.
 */
const KEEPS_SEPARATORS = new Set(
  "0130 0135 0142 0204 0209 0225 0230 0242 0246 9913 9936 AN AQ AS AU EM".split(" "),
);

export interface ElectronicAddress {
  /** The EAS code, or what was typed when that is none. Null when none is known. */
  scheme: string | null;
  id: string;
}

export function isEasCode(scheme: string): boolean {
  return EAS_CODES.has(scheme);
}

export function isPeppolCode(scheme: string): boolean {
  return EAS_CODES.has(scheme) && !NOT_ON_PEPPOL.has(scheme);
}

/** The characters of an identifier (Peppol policy 1); an email address has others. */
export function hasValidCharacters({ scheme, id }: ElectronicAddress): boolean {
  return /^[A-Z]{2}$/.test(scheme ?? "") || /^[A-Za-z0-9._~-]+$/.test(id);
}

/** The digits times their weights, added up. */
const weighted = (digits: string, weights: number[]): number =>
  weights.reduce((sum, weight, i) => sum + weight * Number(digits[i]), 0);

/**
 * The schemes whose numbers PEPPOL checks (PEPPOL-COMMON-R040 to -R056), each
 * with a number that passes.
 */
const FORMATS: Record<string, { example: string; fits: (id: string) => boolean }> = {
  // Sweden: the last digit is a check digit (Luhn).
  "0007": {
    example: "1234567897",
    fits: (id) => {
      const doubled = [...id].map((digit, i) => Number(digit) * (i % 2 ? 1 : 2));
      return (
        /^\d{10}$/.test(id) && doubled.reduce((sum, n) => sum + (n > 9 ? n - 9 : n), 0) % 10 === 0
      );
    },
  },
  "0088": { example: "1234567890128", fits: (id) => isGln(id) },
  "0106": { example: "12345678", fits: (id) => /^\d{8}$/.test(id) },
  // Australia: one off the first digit, then a sum that 89 divides.
  "0151": {
    example: "51824753556",
    fits: (id) =>
      /^\d{11}$/.test(id) &&
      (weighted(id, [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19]) - 10) % 89 === 0,
  },
  "0184": { example: "12345674", fits: (id) => /^(DK)?\d{8}$/.test(id) },
  "0190": { example: "00000001234567890000", fits: (id) => /^\d{20}$/.test(id) },
  // Norway: the last digit is a check digit (modulus 11).
  "0192": {
    example: "123456785",
    fits: (id) =>
      /^\d{9}$/.test(id) &&
      (11 - (weighted(id, [3, 2, 7, 6, 5, 4, 3, 2]) % 11)) % 11 === Number(id[8]),
  },
  // Belgium: the last two digits are 97 less the rest of the first eight.
  "0208": {
    example: "0123456749",
    fits: (id) =>
      /^[01]\d{9}$/.test(id) && 97 - (Number(id.slice(0, 8)) % 97) === Number(id.slice(8)),
  },
  "9944": { example: "NL123456789B01", fits: (id) => /^NL\d{9}B\d{2}$/.test(id) },
};

/** A valid number of the scheme for an identifier that PEPPOL refuses, or null when it is fine. */
export function exampleForInvalid({ scheme, id }: { scheme: string; id: string }): string | null {
  const format = FORMATS[scheme];
  return !format || format.fits(id) ? null : format.example;
}

/** The EAS code for what somebody typed: a code, or a name of the Peppol list such as "de:vat". */
function schemeCode(typed: string): string {
  const scheme = typed.replace(/\s+/g, "").toUpperCase();
  return CODE_BY_NAME[scheme] ?? scheme;
}

/** Business numbers of these countries have 13 digits too, so one may only look like a GLN. */
const OTHER_13_DIGITS = ["JP", "NG"];

/** A GLN has 13 digits, the last of which is a check digit. */
function isGln(id: string, country = ""): boolean {
  if (!/^\d{13}$/.test(id) || OTHER_13_DIGITS.includes(country.toUpperCase())) return false;
  const sum = [...id].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0);
  return sum % 10 === 0;
}

/**
 * A stored scheme and identifier as they go into an e-invoice and over the
 * network: the scheme as its code, the identifier without spaces and
 * separators. An identifier typed with its scheme in front
 * ("9930:DE123456789") is taken apart, unless another scheme is chosen. A
 * Belgian enterprise number (0208) is ten digits, so the "BE" of the VAT
 * number goes. Null without an identifier.
 *
 * Without a scheme only a GLN can be told by its check digit; `country` is
 * where the business is.
 */
export function electronicAddress(
  scheme: string | null | undefined,
  identifier: string | null | undefined,
  country?: string | null,
): ElectronicAddress | null {
  let id = (identifier ?? "").replace(/\s+/g, "").replace(/^iso6523-actorid-upis::/i, "");
  let code = schemeCode(scheme ?? "");
  for (let i = id.indexOf(":"); i > 0; i = id.indexOf(":", i + 1)) {
    const front = schemeCode(id.slice(0, i));
    if (!isEasCode(front)) continue;
    if (!code || code === front) {
      code = front;
      id = id.slice(i + 1);
    }
    break;
  }
  const digits = id.replace(/[.-]/g, "");
  if (!code && isGln(digits, country ?? "")) code = "0088";
  if (code && !KEEPS_SEPARATORS.has(code)) id = digits;
  if (code === "0208") id = id.replace(/^BE(?=\d)/i, "");
  return id ? { scheme: code || null, id } : null;
}
