// The same loose check the server makes: one @, no spaces or list
// separators, and a dot in the domain.
const ADDRESS_RE = /^[^\s@,;<>"]+@[^\s@,;<>".]+(?:\.[^\s@,;<>".]+)+$/;

/** The longest address mail servers take (RFC 5321). */
const MAX_ADDRESS_LENGTH = 254;

/** The most copy (CC) addresses one email takes. */
export const MAX_CC = 10;

/** The most extra addresses a customer has. */
export const MAX_EXTRA_EMAILS = 10;

/**
 * Addresses typed as a list (commas, semicolons, spaces or line breaks
 * between them), without repeats, or null when one is not an address.
 */
export function parseAddressList(value: string): string[] | null {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of value.split(/[\s,;]+/)) {
    if (!part) continue;
    if (part.length > MAX_ADDRESS_LENGTH || !ADDRESS_RE.test(part)) return null;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(part);
  }
  return list;
}
