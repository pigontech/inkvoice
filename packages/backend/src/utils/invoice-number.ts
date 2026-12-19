import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { getSetting, updateSettings } from "../services/settings.service";

export function generateDraftNumber(): string {
  return `DRAFT-${crypto.randomBytes(3).toString("hex")}`;
}

export function isDraftNumber(invoiceNumber: string): boolean {
  return invoiceNumber.startsWith("DRAFT-");
}

const DEFAULT_INVOICE_NUMBER_PATTERN = "INV-{YYYY}-{SEQ4}";
const DEFAULT_QUOTE_NUMBER_PATTERN = "QT-{YYYY}-{SEQ4}";
const DEFAULT_CREDIT_NOTE_NUMBER_PATTERN = "CN-{YYYY}-{SEQ4}";

/** The documents that number themselves from a pattern. */
export const NUMBER_KINDS = ["invoice", "quote", "credit_note"] as const;
export type NumberKind = (typeof NUMBER_KINDS)[number];

const KINDS: Record<NumberKind, { fallback: string; nextSequence: (prefix: string) => number }> = {
  invoice: { fallback: DEFAULT_INVOICE_NUMBER_PATTERN, nextSequence: getNextSequenceNumber },
  quote: { fallback: DEFAULT_QUOTE_NUMBER_PATTERN, nextSequence: getNextQuoteSequenceNumber },
  credit_note: {
    fallback: DEFAULT_CREDIT_NOTE_NUMBER_PATTERN,
    nextSequence: getNextSequenceNumber,
  },
};

/**
 * The pattern of a kind: `pattern` when given (empty for the default), else
 * the stored one, else the default.
 */
export function numberPattern(kind: NumberKind, pattern?: string): string {
  if (pattern !== undefined) return pattern || KINDS[kind].fallback;
  return getSetting(`${kind}_number_pattern`) || KINDS[kind].fallback;
}

/**
 * The pattern with every token but the sequence filled in, and where the
 * sequence goes. The prefix (the text left of {SEQ}) is what the sequence is
 * counted under, so it comes from the rendered text, not the raw pattern: a
 * pattern like "AN-{RAND4}-{SEQ4}" looks its sequence up against the number it
 * is actually about to produce instead of the literal "AN-{RAND4}-".
 * {CUSTOMER} is the customer's initials. Without a customer, as in a Settings
 * preview, it stays as it is: so does startPrefix, the prefix the "Next number"
 * of Settings was stored under.
 */
function renderTokens(
  pattern: string,
  customerName?: string | null,
): {
  text: string;
  seq: { token: string; prefix: string; startPrefix: string; pad: number } | null;
} {
  const now = new Date();

  let text = pattern;
  text = text.replace("{YYYY}", String(now.getFullYear()));
  text = text.replace("{YY}", String(now.getFullYear()).slice(-2));
  text = text.replace("{MM}", String(now.getMonth() + 1).padStart(2, "0"));
  text = text.replace("{DD}", String(now.getDate()).padStart(2, "0"));
  text = text.replace("{RAND4}", String(Math.floor(Math.random() * 10000)).padStart(4, "0"));
  const withCustomer = (part: string) =>
    customerName === undefined
      ? part
      : part.replaceAll("{CUSTOMER}", customerInitials(customerName));

  const match = text.match(/\{SEQ(\d*)\}/);
  if (!match) return { text: withCustomer(text), seq: null };
  const startPrefix = text.slice(0, match.index);
  return {
    text: withCustomer(text),
    seq: {
      token: match[0],
      prefix: withCustomer(startPrefix),
      startPrefix,
      pad: match[1] ? parseInt(match[1], 10) : 0,
    },
  };
}

/** Latin letters that Unicode does not split into a plain letter and an accent. */
const PLAIN_LETTERS: Record<string, string> = {
  Ø: "O",
  Ł: "L",
  Đ: "D",
  Ð: "D",
  Æ: "A",
  Œ: "O",
  Þ: "T",
};

/**
 * The first letters of up to four words of a customer's name, such as "AWC" for
 * Acme Widgets Company, or "X" for a name without letters. Accents are dropped
 * (Ö gives O), as bookkeeping exports take plain letters only. Four keeps the
 * number short, and no customer can spell the DRAFT- of an unsent invoice.
 */
function customerInitials(name: string | null): string {
  const words = (name ?? "").replace(/['’]s(?!\p{L})/giu, "").match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];
  const initials = words.slice(0, 4).map((word) => {
    const letter = [...[...word][0].toUpperCase()][0];
    const plain = PLAIN_LETTERS[letter] ?? letter.normalize("NFKD")[0];
    return /[A-Z]/.test(plain) ? plain : letter;
  });
  return initials.join("") || "X";
}

function padSequence(sequence: number, pad: number): string {
  return pad > 0 ? String(sequence).padStart(pad, "0") : String(sequence);
}

/**
 * The sequence someone set the next number to ("Next number" in Settings),
 * stored as the number it makes, such as "INV-2026-0457". It only counts while
 * the prefix is the same, so a new year or pattern starts over as usual.
 */
function startFor(kind: NumberKind, prefix: string): number {
  const start = getSetting(`${kind}_number_start`);
  if (!start?.startsWith(prefix)) return 0;
  const digits = start.slice(prefix.length).match(/^\d+/);
  return digits ? parseInt(digits[0], 10) : 0;
}

function renderPattern(kind: NumberKind, pattern: string, customerName?: string | null): string {
  const { text, seq } = renderTokens(pattern, customerName);
  if (!seq) return text;
  const next = Math.max(KINDS[kind].nextSequence(seq.prefix), startFor(kind, seq.startPrefix));
  return text.replace(seq.token, padSequence(next, seq.pad));
}

// Each takes the customer's name for {CUSTOMER}: null when there is none, left
// out for a preview that keeps the token.
export function generateInvoiceNumber(customerName?: string | null): string {
  return renderPattern("invoice", numberPattern("invoice"), customerName);
}

export function generateCreditNoteNumber(customerName?: string | null): string {
  return renderPattern("credit_note", numberPattern("credit_note"), customerName);
}

export function generateQuoteNumber(customerName?: string | null): string {
  return renderPattern("quote", numberPattern("quote"), customerName);
}

export interface NumberSequence {
  /** The number the next document gets (or would get, at `next`). */
  number: string;
  /** Its sequence; null when the pattern has no {SEQ} token. */
  next: number | null;
  /** The lowest the next sequence can be set to: one above the highest in use. */
  min: number | null;
}

/**
 * Where the sequence of a kind stands under `pattern` (see numberPattern), and
 * the number it gives at `next`, or at the sequence it is due for.
 */
export function numberSequence(kind: NumberKind, pattern?: string, next?: number): NumberSequence {
  const { text, seq } = renderTokens(numberPattern(kind, pattern));
  if (!seq) return { number: text, next: null, min: null };
  const min = KINDS[kind].nextSequence(seq.prefix);
  const sequence = next ?? Math.max(min, startFor(kind, seq.prefix));
  return { number: text.replace(seq.token, padSequence(sequence, seq.pad)), next: sequence, min };
}

/**
 * Why the next document of a kind can't take sequence `next` under `pattern`
 * (see numberPattern), or null when it can.
 */
export function nextSequenceError(kind: NumberKind, next: number, pattern?: string): string | null {
  const { seq } = renderTokens(numberPattern(kind, pattern));
  if (!seq) return "can't be set: the pattern has no {SEQ} token";
  const min = KINDS[kind].nextSequence(seq.prefix);
  return next < min ? `must be at least ${min}, lower numbers are already in use` : null;
}

/**
 * Makes the next document of a kind take sequence `next` under `pattern` (see
 * numberPattern), for continuing from another tool. Check nextSequenceError
 * first.
 */
export function setNextSequence(kind: NumberKind, next: number, pattern?: string): void {
  const { seq } = renderTokens(numberPattern(kind, pattern));
  if (!seq) return;
  updateSettings({ [`${kind}_number_start`]: `${seq.prefix}${padSequence(next, seq.pad)}` });
}

// Both lookups take the already-rendered prefix (everything left of {SEQ}) and
// continue from the highest existing number sharing it, so the sequence resets
// whenever the prefix changes (a new year, month, or day). The highest is taken
// numerically, and numbers whose remainder does not start with a digit are
// skipped: those are neighbours that merely share the prefix, such as credit
// notes counted off the invoices table under a pattern nested inside the
// invoice prefix. They carry no sequence to continue.
function nextSequenceFrom(numbers: string[], prefix: string): number {
  let highest = 0;
  for (const number of numbers) {
    const digits = number.substring(prefix.length).match(/^\d+/);
    if (!digits) continue;
    const num = parseInt(digits[0], 10);
    if (num > highest) highest = num;
  }
  return highest + 1;
}

function getNextSequenceNumber(prefix: string): number {
  const rows = getDb()
    .query("SELECT invoice_number FROM invoices WHERE invoice_number LIKE ?")
    .all(`${prefix}%`) as { invoice_number: string }[];

  return nextSequenceFrom(
    rows.map((r) => r.invoice_number),
    prefix,
  );
}

function getNextQuoteSequenceNumber(prefix: string): number {
  const rows = getDb()
    .query("SELECT quote_number FROM quotes WHERE quote_number LIKE ?")
    .all(`${prefix}%`) as { quote_number: string }[];

  return nextSequenceFrom(
    rows.map((r) => r.quote_number),
    prefix,
  );
}
