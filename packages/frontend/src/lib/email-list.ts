// The same loose check the server makes: one @, no spaces or list
// separators, and a dot in the domain.
const ADDRESS_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

/** The most copy (CC) addresses one email takes. */
export const MAX_CC = 10;

/**
 * Addresses typed as a list (commas, semicolons, spaces or line breaks
 * between them), without repeats, or null when one is not an address.
 */
export function parseAddressList(value: string): string[] | null {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of value.split(/[\s,;]+/)) {
    if (!part) continue;
    if (!ADDRESS_RE.test(part)) return null;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(part);
  }
  return list;
}
