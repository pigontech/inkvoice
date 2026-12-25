// Names other apps write that are not what Intl calls the country today.
const OTHER_NAMES: Record<string, string> = {
  usa: "US",
  "united states of america": "US",
  uk: "GB",
  el: "GR",
  "great britain": "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  "northern ireland": "GB",
  "republic of ireland": "IE",
  holland: "NL",
  "the netherlands": "NL",
  "czech republic": "CZ",
  turkey: "TR",
  macedonia: "MK",
  "korea, republic of": "KR",
  "russian federation": "RU",
  "viet nam": "VN",
};

// Codes that are no longer in use. Intl gives them the name of today's country.
const OLD_CODES = new Set("AN BU CS DD DY FX HV NH RH SU TP UK VD YD YU ZR".split(" "));

const LANGUAGES = ["en", "de", "fr", "es", "tr"];
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

let codes: Map<string, string> | null = null;

function codesByName(): Map<string, string> {
  if (codes) return codes;
  codes = new Map(Object.entries(OTHER_NAMES));
  for (const language of LANGUAGES) {
    const names = new Intl.DisplayNames([language], { type: "region", fallback: "none" });
    for (const a of LETTERS) {
      for (const b of LETTERS) {
        const name = OLD_CODES.has(a + b) ? null : names.of(a + b)?.toLowerCase();
        if (name && !codes.has(name)) codes.set(name, a + b);
      }
    }
  }
  return codes;
}

/** The ISO 3166-1 code of a country given as a code or a name, or null. */
export function countryCode(raw: string): string | null {
  const name = raw.trim().toLowerCase();
  if (/^[a-z]{2}$/.test(name) && name !== "uk" && name !== "el") return name.toUpperCase();
  return codesByName().get(name) ?? null;
}
