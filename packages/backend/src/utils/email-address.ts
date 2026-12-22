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

/** The most extra addresses a customer has. An invoice can go to all of them and the main one. */
export const MAX_EXTRA_EMAILS = 10;

/** Whether a value is empty or a list of at most `max` addresses. */
export function isAddressList(value: string | null | undefined, max: number): boolean {
  const list = parseAddressList(value ?? "");
  return list !== null && list.length <= max;
}

/**
 * Who an invoice's emails go to: the customer's addresses picked on it, the
 * main one first, or only the main one when none are picked. A picked address
 * the customer no longer has gives way to the main one.
 */
export function invoiceRecipients(
  customer: { email: string | null; extra_emails: string | null },
  emailTo: string | null,
): string[] {
  const picked = new Set((parseAddressList(emailTo ?? "") ?? []).map((a) => a.toLowerCase()));
  const extras = (parseAddressList(customer.extra_emails ?? "") ?? []).filter((a) =>
    picked.has(a.toLowerCase()),
  );
  // Nothing picked, the main one picked, or a picked one gone.
  const withMain = picked.size === 0 || extras.length < picked.size;
  return customer.email && withMain ? [customer.email, ...extras] : extras;
}

/** Who a customer's statements go to: the addresses picked for them, by the same rule. */
export function statementRecipients(customer: {
  email: string | null;
  extra_emails: string | null;
  statement_to: string | null;
}): string[] {
  return invoiceRecipients(customer, customer.statement_to);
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
