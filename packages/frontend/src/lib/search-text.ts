/**
 * Finds a name however it is typed: "celik" finds "Çelik", "istanbul"
 * "İstanbul" and "strasse" "Straße". The server searches its lists the same
 * way, see `utils/search-text.ts` in the backend. Never toLocaleLowerCase():
 * in a browser in Turkish it makes "ınr" of "INR".
 */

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
    .replace(/[\u0300-\u036f]/g, "")
    // Korean and Japanese letters go back together.
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ßœæıłđðøħŧς]/g, (letter) => TYPED_AS[letter])
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00a0\u2009\u202f]/g, " ");

/** Whether a text holds what somebody typed. Nothing typed is in every text. */
export const matchesSearch = (text: string | null | undefined, typed: string) =>
  foldSearch(text ?? "").includes(foldSearch(typed).trim());

/**
 * How well something with these names answers a search: a name being it first
 * ("us" finds the United States before Uzbekistan), then starting with it,
 * then a word of a name, then any part. "lira" finds the lira and not every
 * name holding l, i, r and a.
 */
export function searchScore(names: string[], typed: string): number {
  const query = foldSearch(typed).trim();
  const folded = names.map(foldSearch);
  if (folded.includes(query)) return 4;
  if (folded.some((name) => name.startsWith(query))) return 3;
  if (folded.some((name) => name.split(/[\s-]+/).some((word) => word.startsWith(query)))) return 2;
  if (folded.some((name) => name.includes(query))) return 1;
  return 0;
}

/** What answers a search, best matches first and otherwise in its own order. All of it when nothing is typed. */
export function bestMatches<T>(items: T[], names: (item: T) => string[], typed: string): T[] {
  const query = foldSearch(typed).trim();
  if (!query) return items;
  return items
    .map((item) => ({ item, score: searchScore(names(item), query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

/**
 * The same for two names whose only difference is their capitals, such as the
 * tags "ÖNCELİKLİ" and "Öncelikli" or the customers "YILDIZ" and "Yıldız": the
 * small letter of "İ" has a dot of its own, and "I" is the capital of "ı" too.
 * Marks count here, "Cote" and "Côte" are two names.
 */
export const nameKey = (name: string) => name.toLowerCase().replace(/i\u0307|ı/g, "i");
