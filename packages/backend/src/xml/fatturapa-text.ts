import { bareTaxId, vatIdOf } from "../utils/tax-name";
import { xmlText } from "./en16931";

// The texts of a FatturaPA. Italy's SdI refuses a file (error 00200) with a
// character outside Latin-1 (Basic Latin alone in a number), such as the euro
// sign, a long dash or "ş", and one with a text that is too long. So every text
// goes through here: what the format doesn't have is written another way.

/** The most characters of each field. */
const MAX = {
  name: 80,
  address: 60,
  city: 60,
  description: 1000,
  reason: 200,
  number: 20,
  file: 10,
  id: 28,
};

const CURRENCIES: Record<string, string> = {
  "€": "EUR",
  "₺": "TRY",
  "₽": "RUB",
  "₴": "UAH",
  "₹": "INR",
  "₩": "KRW",
  "₪": "ILS",
  "₫": "VND",
  "₱": "PHP",
  "₦": "NGN",
  "₸": "KZT",
  "₾": "GEL",
  "₼": "AZN",
  "฿": "THB",
};
const CURRENCY = `[${Object.keys(CURRENCIES).join("")}]`;

/** Each of the characters before a colon is written as what follows it. */
const table = (rows: string) =>
  rows
    .trim()
    .split(/\s+/)
    .flatMap((row) => {
      const at = row.indexOf(":", 1);
      return [...row.slice(0, at)].map((from) => [from, row.slice(at + 1)] as const);
    });

const SIGNS = table(`
  ‘’‚‛′‹›:' “”„‟″:" ‐‑‒–—―−:- •‣⁃◦▪●■:- ⁄∕:/ →:-> ←:<- ↔:<-> ⇒:=> ≤:<= ≥:>= ≠:!= ≈:~ ⌀:Ø ‰:o/oo
`);

const LETTERS = table(`
  ı:i ł:l đ:d ħ:h ŧ:t ŋ:ng œ:oe ə:e ƒ:f ĸ:k
  α:a β:v γ:g δ:d ε:e ζ:z η:i θ:th ι:i κ:k λ:l μ:m ν:n ξ:x ο:o π:p ρ:r σς:s τ:t υ:y φ:f χ:ch ψ:ps ω:o
  а:a б:b в:v г:g ґ:g д:d ђ:dj е:e є:ye ж:zh з:z и:i і:i ї:yi ј:j к:k л:l љ:lj м:m н:n њ:nj о:o п:p
  р:r с:s т:t ћ:c у:u ф:f х:kh ц:ts ч:ch џ:dz ш:sh щ:shch ы:y э:e ю:yu я:ya ъь:
`);

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const WRITTEN = new Map<string, string>([
  ...Object.entries(CURRENCIES),
  ...SIGNS,
  ...LETTERS,
  ...LETTERS.map(([from, to]) => [from.toUpperCase(), capital(to)] as const),
  ["ẞ", "SS"],
]);

const isLatin1 = (char: string) => char <= "\u00FF";

/** One character that Latin-1 doesn't have, as readable as it gets. */
function written(char: string): string {
  const known = WRITTEN.get(char);
  if (known !== undefined) return known;
  // A letter without its marks (ş, ő, й), a ligature, "™" as TM, "½"-like signs.
  const plain = [...char.normalize("NFKD").replace(/\p{M}/gu, "")]
    .map((c) => (isLatin1(c) ? c : (WRITTEN.get(c) ?? "")))
    .join("");
  if (plain) return plain;
  // A letter or digit of another script leaves a trace. Emoji, marks and
  // characters nobody sees go.
  return /[\p{L}\p{N}\p{Sm}]/u.test(char) ? "?" : "";
}

/** A text on one line, with the characters of Latin-1 only. */
function latin1(text: string | null | undefined): string {
  const spaced = xmlText(text || "")
    .normalize("NFC")
    // €50 and 50€ as EUR 50 and 50 EUR, 1⅓ as 1 1/3, 10⁶ as 10^6.
    .replace(
      new RegExp(
        `(?<=[\\p{L}\\p{N}])(?=${CURRENCY})|(?<=${CURRENCY})(?=[\\p{L}\\p{N}])|(?<=\\d)(?=[⅐-⅞↉])`,
        "gu",
      ),
      " ",
    )
    .replace(/[⁰⁴-⁹]+/g, (power) => `^${power}`)
    // An ohm or a micro in Greek letters is a unit, not a word.
    .replace(/Ω(?!\p{L})/gu, "Ohm")
    .replace(/μ(?=[a-zA-Z])/g, "µ")
    .replace(/(?<=ο)[υύ]/giu, (u) => (u === u.toLowerCase() ? "u" : "U"));
  return [...spaced]
    .map((char) => (isLatin1(char) ? char : written(char)))
    .join("")
    .replace(/\?+/g, "?")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cut at a word, unless that would leave less than half. */
function cut(text: string, max: number, end = ""): string {
  if (text.length <= max) return text;
  const start = text.slice(0, max - end.length + 1);
  const space = start.lastIndexOf(" ");
  return start.slice(0, space > max / 2 ? space : max - end.length).trimEnd() + end;
}

export const nameText = (name: string) => cut(latin1(name), MAX.name) || "-";

export const cityText = (city: string | null) => cut(latin1(city), MAX.city) || "N/A";

export const descriptionText = (text: string) => cut(latin1(text), MAX.description, "...") || "-";

/** Causale, which can be there more than once: a long text takes several. */
export function reasonTexts(text: string): string[] {
  const parts: string[] = [];
  for (let rest = latin1(text); rest; rest = rest.slice(parts[parts.length - 1].length).trimStart())
    parts.push(cut(rest, MAX.reason));
  return parts;
}

/**
 * IdPaese and IdCodice: the country that gave the VAT ID has a field of its own,
 * for a number without one it is the country of the address. The letters of a
 * Swiss number belong to it, and "XI" is no country. Without a digit it is no
 * number ("none").
 */
export function fiscalId(id: string | null, address: string): { country: string; code: string } {
  const text = bareTaxId(xmlText(id ?? ""));
  const code = /\d/.test(text) ? text.slice(0, MAX.id) : "";
  const prefix = vatIdOf(text, address)?.slice(0, 2);
  if (!prefix || prefix === "XI") return { country: address, code };
  if (prefix === "CH") return { country: prefix, code };
  return { country: prefix === "EL" ? "GR" : prefix, code: code.slice(2) };
}

/**
 * Indirizzo and CAP. A CAP has five digits, so a postcode of another country
 * that has something else goes behind the street.
 */
export function addressText(street: string | null, postcode: string | null) {
  const code = latin1(postcode).replace(/^IT?-(?=\d{5}$)/i, "");
  if (!code || /^\d{5}$/.test(code)) {
    return { address: cut(latin1(street), MAX.address) || "N/A", cap: code || "00000" };
  }
  const behind = cut(code, MAX.address / 2);
  const line = cut(latin1(street), MAX.address - behind.length - 2);
  return { address: line ? `${line}, ${behind}` : behind, cap: "00000" };
}

/** The invoice number, with its letters without marks. */
export const numberText = (number: string) =>
  latin1(number).normalize("NFKD").replace(/\p{M}/gu, "");

/**
 * Whether the invoice number can be sent. One that is too long, or has a letter
 * nobody can write in ASCII, isn't changed: two invoices could end up with the
 * same number.
 */
export function numberFits(number: string): boolean {
  const text = numberText(number);
  return text.length <= MAX.number && /^[ -~]*\d[ -~]*$/.test(text) && !text.includes("?");
}

/** ProgressivoInvio, which tells the files of a sender apart: the end of the number. */
export const fileNumber = (number: string) =>
  numberText(number)
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(-MAX.file);
