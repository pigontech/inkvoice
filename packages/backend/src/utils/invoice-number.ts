import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { getSetting, updateSettings } from "../services/settings.service";
import { HttpError } from "./http-error";

export function generateDraftNumber(): string {
  const taken = getDb().query("SELECT 1 FROM invoices WHERE invoice_number = ?");
  let number: string;
  do {
    number = `DRAFT-${crypto.randomBytes(3).toString("hex")}`;
  } while (taken.get(number));
  return number;
}

export function isDraftNumber(invoiceNumber: string): boolean {
  return invoiceNumber.startsWith("DRAFT-");
}

const DEFAULT_INVOICE_NUMBER_PATTERN = "INV-{YYYY}-{SEQ4}";
const DEFAULT_QUOTE_NUMBER_PATTERN = "QT-{YYYY}-{SEQ4}";
const DEFAULT_PROFORMA_NUMBER_PATTERN = "PRO-{YYYY}-{SEQ4}";
const DEFAULT_CREDIT_NOTE_NUMBER_PATTERN = "CN-{YYYY}-{SEQ4}";

/** The documents that number themselves from a pattern. */
export const NUMBER_KINDS = ["invoice", "quote", "proforma", "credit_note"] as const;
export type NumberKind = (typeof NUMBER_KINDS)[number];

const KINDS: Record<NumberKind, { fallback: string; nextSequence: (prefix: string) => number }> = {
  invoice: { fallback: DEFAULT_INVOICE_NUMBER_PATTERN, nextSequence: getNextSequenceNumber },
  quote: { fallback: DEFAULT_QUOTE_NUMBER_PATTERN, nextSequence: getNextQuoteSequenceNumber },
  // Kept with the quotes: under the same pattern the two go on from each other.
  proforma: { fallback: DEFAULT_PROFORMA_NUMBER_PATTERN, nextSequence: getNextQuoteSequenceNumber },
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

/** The sequence in `start`, a number made of `prefix` and a sequence; null for any other. */
function sequenceIn(start: string | null, prefix: string): number | null {
  if (!start?.startsWith(prefix)) return null;
  const rest = start.slice(prefix.length);
  return /^\d+$/.test(rest) ? parseInt(rest, 10) : null;
}

/**
 * The sequence set on a customer whose invoices are counted under `prefix`.
 * Customers with the same initials share a sequence, and so its start.
 */
function customerStart(prefix: string): number | null {
  const rows = getDb()
    .query("SELECT invoice_number_start AS start FROM customers WHERE invoice_number_start LIKE ?")
    .all(`${prefix}%`) as { start: string }[];
  const starts = rows.map((row) => sequenceIn(row.start, prefix)).filter((n) => n !== null);
  return starts.length > 0 ? Math.max(...starts) : null;
}

/**
 * The sequence the next document takes: one above the highest in use, or the
 * start someone set when that is higher. A customer's own start comes before
 * the one in Settings, which is for every customer.
 */
function nextSequence(kind: NumberKind, seq: { prefix: string; startPrefix: string }): number {
  const start =
    (kind === "invoice" ? customerStart(seq.prefix) : null) ?? startFor(kind, seq.startPrefix);
  return Math.max(KINDS[kind].nextSequence(seq.prefix), start);
}

function renderPattern(kind: NumberKind, pattern: string, customerName?: string | null): string {
  const { text, seq } = renderTokens(pattern, customerName);
  if (!seq) return text;
  return text.replace(seq.token, padSequence(nextSequence(kind, seq), seq.pad));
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

export function generateProformaNumber(customerName?: string | null): string {
  return renderPattern("proforma", numberPattern("proforma"), customerName);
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
 * the number it gives at `next`, or at the sequence it is due for. With a
 * customer's name, that customer's sequence.
 */
export function numberSequence(
  kind: NumberKind,
  pattern?: string,
  next?: number,
  customerName?: string | null,
): NumberSequence {
  const { text, seq } = renderTokens(numberPattern(kind, pattern), customerName);
  if (!seq) return { number: text, next: null, min: null };
  const min = KINDS[kind].nextSequence(seq.prefix);
  const sequence = next ?? nextSequence(kind, seq);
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

/**
 * Whether the invoice pattern counts each customer's invoices on their own:
 * {CUSTOMER} comes before {SEQ}. Random digits there make every number the
 * first of its sequence, so those have nothing to go on from.
 */
export function customersHaveOwnSequence(): boolean {
  const [head, tail] = numberPattern("invoice").split(/\{SEQ\d*\}/);
  return tail !== undefined && head.includes("{CUSTOMER}") && !head.includes("{RAND4}");
}

/**
 * The start to store for a customer so that their next invoice takes sequence
 * `next`. Throws a 400 when it can't.
 */
export function customerInvoiceStart(name: string, next: number): string {
  const { seq } = renderTokens(numberPattern("invoice"), name);
  if (!seq || !customersHaveOwnSequence()) {
    throw new HttpError(
      400,
      "invoice_number_next can't be set: the invoice number pattern needs {CUSTOMER} before {SEQ}",
    );
  }
  const min = getNextSequenceNumber(seq.prefix);
  if (next < min) {
    throw new HttpError(
      400,
      `invoice_number_next must be at least ${min}, lower numbers are already in use`,
    );
  }
  return `${seq.prefix}${padSequence(next, seq.pad)}`;
}

/**
 * A start just set for `customerId` is the one of its sequence, so customers
 * with the same initials let go of theirs: a higher one would win over it.
 */
export function dropSharedInvoiceStarts(name: string, customerId: string): void {
  const { seq } = renderTokens(numberPattern("invoice"), name);
  if (!seq) return;
  const db = getDb();
  const others = db
    .query(
      "SELECT id, invoice_number_start AS start FROM customers WHERE id != ? AND invoice_number_start LIKE ?",
    )
    .all(customerId, `${seq.prefix}%`) as { id: string; start: string }[];
  for (const { id, start } of others) {
    if (sequenceIn(start, seq.prefix) === null) continue;
    db.run("UPDATE customers SET invoice_number_start = NULL WHERE id = ?", [id]);
  }
}

/**
 * The start of a customer who is renamed. New initials are a new sequence, so a
 * start that no invoice has taken yet moves there; one in use has done its work.
 */
export function renamedInvoiceStart(start: string, from: string, to: string): string | null {
  const pattern = numberPattern("invoice");
  const before = renderTokens(pattern, from).seq;
  const after = renderTokens(pattern, to).seq;
  if (!before || !after || before.prefix === after.prefix) return start;
  const next = sequenceIn(start, before.prefix);
  const waiting = next !== null && next >= getNextSequenceNumber(before.prefix);
  return waiting && next >= getNextSequenceNumber(after.prefix)
    ? `${after.prefix}${padSequence(next, after.pad)}`
    : null;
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
