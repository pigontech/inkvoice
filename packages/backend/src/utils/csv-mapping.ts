import { plainLetters } from "./plain-letters";

/** A header name to compare: lowercase plain letters, with punctuation folded to spaces. */
export const normHeader = (h: string) =>
  plainLetters(h)
    .replaceAll("ß", "ss")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Column index to field, for headers that match a known name. Each field
 *  goes to one column, and each column gets the field it names most exactly:
 *  the names of a field are listed best first. */
export function suggestMapping<F extends string>(
  headers: string[],
  aliases: Record<F, string[]>,
): Record<string, F> {
  const normalized = headers.map(normHeader);
  const out: Record<string, F> = {};
  const taken = new Set<F>();
  // Rank every (column, field) match by alias position, best first.
  const matches: { col: number; field: F; rank: number }[] = [];
  normalized.forEach((h, col) => {
    for (const field of Object.keys(aliases) as F[]) {
      const rank = aliases[field].indexOf(h);
      if (rank >= 0) matches.push({ col, field, rank });
    }
  });
  matches.sort((a, b) => a.rank - b.rank || a.col - b.col);
  for (const m of matches) {
    if (taken.has(m.field) || out[String(m.col)]) continue;
    out[String(m.col)] = m.field;
    taken.add(m.field);
  }
  return out;
}
