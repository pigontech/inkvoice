import { plainLetters } from "./plain-letters";

// Names people and other apps write that are not what Intl calls the country today, folded.
const OTHER_NAMES: Record<string, string> = {
  us: "US",
  usa: "US",
  "united states of america": "US",
  eeuu: "US",
  uk: "GB",
  el: "GR",
  "great britain": "GB",
  grossbritannien: "GB",
  "grande bretagne": "GB",
  "gran bretana": "GB",
  "buyuk britanya": "GB",
  england: "GB",
  angleterre: "GB",
  inglaterra: "GB",
  ingiltere: "GB",
  scotland: "GB",
  wales: "GB",
  "northern ireland": "GB",
  "republic of ireland": "IE",
  holland: "NL",
  "czech republic": "CZ",
  "ceska republika": "CZ",
  oesterreich: "AT",
  svizzera: "CH",
  turkey: "TR",
  macedonia: "MK",
  "korea, republic of": "KR",
  "russian federation": "RU",
  "viet nam": "VN",
  "ivory coast": "CI",
  uae: "AE",
  "hong kong": "HK",
  macau: "MO",
};

// Codes that are no longer in use. Intl gives them the name of today's country.
const OLD_CODES = new Set("AN BU CS DD DY FX HV NH RH SU TP UK VD YD YU ZR".split(" "));

const LANGUAGES = ["en", "de", "fr", "es", "tr"];
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const CODES = LETTERS.flatMap((a) => LETTERS.map((b) => a + b)).filter((c) => !OLD_CODES.has(c));

/** "The Côte d’Ivoire" is "cote d'ivoire", "St. Lucia" is "saint lucia", "U.S.A." is "usa". */
const fold = (name: string) =>
  plainLetters(name)
    .replace(/[’‘ʼ`´]/g, "'")
    .replaceAll("ß", "ss")
    .replaceAll("&", " and ")
    .replace(/\bst\b\.?/g, "saint")
    .replace(/\.\s?/g, "")
    .replace(/[\s-]+/g, " ")
    .trim()
    .replace(/^the /, "");

let codes: Map<string, string> | null = null;

/** The codes by name in the app's languages, and in each country's own. The first name counts. */
function codesByName(): Map<string, string> {
  if (codes) return codes;
  codes = new Map(Object.entries(OTHER_NAMES));
  const add = (language: string, countries: string[]) => {
    const names = new Intl.DisplayNames([language], { type: "region", fallback: "none" });
    for (const code of countries) {
      const name = fold(names.of(code) ?? "");
      if (name && !codes!.has(name)) codes!.set(name, code);
    }
  };
  for (const language of LANGUAGES) add(language, CODES);
  for (const code of CODES) add(new Intl.Locale(`und-${code}`).maximize().language, [code]);
  return codes;
}

/** The ISO 3166-1 code of a country given as a code or a name, or null. */
export function countryCode(raw: string): string | null {
  const name = raw.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(name) && name !== "uk" && name !== "el") return name.toUpperCase();
  return codesByName().get(fold(raw)) ?? null;
}
