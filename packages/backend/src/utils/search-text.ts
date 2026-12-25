/**
 * Finds a name however it is typed: "celik" finds "Çelik", "MÜLLER" "Müller",
 * "strasse" "Straße" and "soeurs" "sœurs". SQLite's LIKE knows capitals only
 * from A to Z and no marks, so a search is a GLOB pattern with a class of
 * letters for each letter that was typed. The app's own lists fold the same
 * way, see `lib/search-text.ts` in the frontend.
 */

const MARKS = /[\u0300-\u036f]/g;

/** What Unicode doesn't take apart, or not the way people type it. */
const TYPED_AS: Record<string, string> = {
  ß: "ss",
  œ: "oe",
  æ: "ae",
  ı: "i",
  ł: "l",
  đ: "d",
  ð: "d",
  ø: "o",
  ħ: "h",
  ŧ: "t",
  ς: "σ",
};

/** Small letters without marks, and one kind of apostrophe, hyphen and space. */
export const foldSearch = (text: string) =>
  text
    .normalize("NFD")
    .replace(MARKS, "")
    // Korean and Japanese letters go back together.
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ßœæıłđðøħŧς]/g, (letter) => TYPED_AS[letter])
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00a0\u2009\u202f]/g, " ");

/**
 * The same for two names whose only difference is their capitals, such as the
 * tags "ÖNCELİKLİ" and "Öncelikli": the small letter of "İ" has a dot of its
 * own. Marks count here, "Cote" and "Côte" are two names.
 */
export const nameKey = (name: string) => name.toLowerCase().replaceAll("i\u0307", "i");

/** Latin, Greek and Cyrillic with their extensions, and the signs above. */
const RANGES = [
  [0x20, 0x2ff],
  [0x370, 0x52f],
  [0x1e00, 0x1fff],
  [0x2000, 0x206f],
  [0x2212, 0x2212],
];

/** By folded letter, every other letter that folds to it. */
const SAME = new Map<string, string[]>();
/** What is two letters in a search, and the marks of text that is stored in parts. */
const REWRITTEN = new Map<string, string>();
for (const [from, to] of RANGES) {
  for (let code = from; code <= to; code++) {
    const letter = String.fromCharCode(code);
    const folded = foldSearch(letter);
    for (const [mark] of letter.normalize("NFD").matchAll(MARKS)) REWRITTEN.set(mark, "");
    if (folded.length === 2) REWRITTEN.set(letter, folded);
    if (folded.length !== 1 || folded === letter) continue;
    SAME.set(folded, [...(SAME.get(folded) ?? []), letter]);
  }
}

/** Letters for a GLOB class, with neighbors as a range: SQLite compares them one after the other. */
function ranges(letters: Iterable<string>): string {
  const runs: string[][] = [];
  for (const letter of [...letters].sort()) {
    const run = runs.at(-1);
    if (run && letter.charCodeAt(0) === run[run.length - 1].charCodeAt(0) + 1) run.push(letter);
    else runs.push([letter]);
  }
  return runs
    .map((run) => (run.length > 2 ? `${run[0]}-${run[run.length - 1]}` : run.join("")))
    .join("");
}

const CLASSES = new Map(
  [...SAME].map(([letter, others]) => [letter, `[${letter}${ranges(others)}]`]),
);
for (const sign of "*?[") CLASSES.set(sign, `[${sign}]`);

const REWRITTEN_CLASS = `[${[...REWRITTEN.keys()].filter((letter) => REWRITTEN.get(letter)).join("")}\u0300-\u036f]`;

/** SQLite refuses a pattern of more than 50,000 bytes. */
const MAX_LETTERS = 200;

/** The GLOB pattern for what was typed, or null when there is nothing to look for. */
export function searchPattern(typed: string | undefined): string | null {
  // SQLite reads a text only as far as a NUL.
  const plain = foldSearch((typed ?? "").replaceAll("\0", "")).trim();
  const letters = [...plain].slice(0, MAX_LETTERS);
  if (letters.length === 0) return null;
  return `*${letters.map((letter) => CLASSES.get(letter) ?? letter).join("")}*`;
}

/** SQL that is true when this column holds what its parameter, a pattern from above, looks for. */
export function foundIn(column: string): string {
  let plain = column;
  for (const [from, to] of REWRITTEN) plain = `replace(${plain}, '${from}', '${to}')`;
  return `CASE WHEN ${column} GLOB '*${REWRITTEN_CLASS}*' THEN ${plain} ELSE ${column} END GLOB ?`;
}
