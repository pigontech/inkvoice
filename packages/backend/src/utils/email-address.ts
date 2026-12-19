/** Whether a value is one email address, by the loose check below. */
export function isEmailAddress(value: string): boolean {
  return value.length <= MAX_ADDRESS_LENGTH && ADDRESS_RE.test(value);
}

// A loose check that catches typos without rejecting real addresses: one @,
// no spaces or list separators, and a dot in the domain.
const ADDRESS_RE = /^[^\s@,;<>"]+@[^\s@,;<>".]+(?:\.[^\s@,;<>".]+)+$/;

/** The longest address mail servers take (RFC 5321). */
const MAX_ADDRESS_LENGTH = 254;

/** The most copy (CC or BCC) addresses one email takes. */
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
    if (!isEmailAddress(part)) return null;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(part);
  }
  return list;
}

/** A copy list (CC or BCC) a send request asks for, or the error to answer with. */
function readCopyList(value: unknown, label: "CC" | "BCC"): { list: string[] } | { error: string } {
  if (value === undefined || value === null || value === "") return { list: [] };
  if (typeof value !== "string") return { error: `${label} must be a list of email addresses` };
  const list = parseAddressList(value);
  if (!list) return { error: `Check the ${label} addresses and separate them with commas` };
  if (list.length > MAX_CC) return { error: `Add at most ${MAX_CC} ${label} addresses` };
  return { list };
}

/** The CC list a send request asks for, or the error to answer with. */
export function readCc(value: unknown): { cc: string[] } | { error: string } {
  const result = readCopyList(value, "CC");
  return "error" in result ? result : { cc: result.list };
}

/** The BCC list a send request asks for, or the error to answer with. */
export function readBcc(value: unknown): { bcc: string[] } | { error: string } {
  const result = readCopyList(value, "BCC");
  return "error" in result ? result : { bcc: result.list };
}
