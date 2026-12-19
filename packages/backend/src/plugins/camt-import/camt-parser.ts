// Small extractor for CAMT.053 (pain.002) bank statements: the incoming
// bookings with their reference candidates, amount, currency and date. The
// repo has no XML parser (the e-invoice XML is built by hand), and CAMT's
// structure is flat enough that targeted matching stays honest: tag names
// match with or without a namespace prefix, and everything is bounded so a
// hostile file cannot tie up the process.
//
// A statement organises bookings as Statement > Ntry (entry) > NtryDtls;
// each entry carries its direction (CdtDbtInd CRDT/DBIT) and amount —
// <Amt Ccy="EUR">123.45</Amt>, currency as an attribute.

/** A statement this size and larger is refused rather than parsed. */
export const MAX_CAMT_BYTES = 5 * 1024 * 1024;
/** Statements carry far fewer bookings; the cap bounds the parse. */
const MAX_ENTRIES = 5000;

export interface CamtTransaction {
  /**
   * Reference candidates, best first: EndToEndId (what German banks fill),
   * PmtInfId, then the remittance text whole and token by token (others bury
   * the invoice number in prose).
   */
  refs: string[];
  amount: number;
  currency: string;
  /** The booking or value date as YYYY-MM-DD, or "" when the file has none. */
  date: string;
  /** True when amount, currency or date could not be read from the file. */
  incomplete: boolean;
}

export function parseCamt053(xml: string): { transactions: CamtTransaction[] } | { error: string } {
  if (Buffer.byteLength(xml, "utf8") > MAX_CAMT_BYTES) {
    return { error: "The file is too large to be a bank statement" };
  }
  if (!/<(?:[\w.-]+:)?Document[\s>]/.test(xml)) {
    return { error: "This does not look like a CAMT.053 file" };
  }

  const transactions: CamtTransaction[] = [];
  const entryRe = /<(?:[\w.-]+:)?Ntry(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Ntry>/g;
  for (const entry of xml.matchAll(entryRe)) {
    if (transactions.length >= MAX_ENTRIES) {
      return { error: "The statement carries too many bookings to import" };
    }
    // Only incoming bookings settle invoices; debits and reversals are not ours.
    if (firstTag(entry[1], "CdtDbtInd") !== "CRDT") continue;
    transactions.push(toTransaction(entry[1]));
  }

  if (!transactions.length) {
    return { error: "No incoming (CRDT) bookings found in this file" };
  }
  return { transactions };
}

function firstTag(block: string, name: string): string | null {
  // The content must be text, so wrapper elements around the value are
  // stepped over to the value itself.
  const m = block.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([^<]+)<`));
  return m ? m[1].trim() : null;
}

function toTransaction(entry: string): CamtTransaction {
  const refs: string[] = [];
  for (const name of ["EndToEndId", "PmtInfId"]) {
    const value = firstTag(entry, name);
    if (value && !refs.includes(value)) refs.push(value);
  }
  for (const m of entry.matchAll(/<(?:[\w.-]+:)?Ustrd(?:\s[^>]*)?>([^<]+)</g)) {
    const text = m[1].trim();
    if (!text) continue;
    if (!refs.includes(text)) refs.push(text);
    for (const token of text.split(/\s+/)) {
      if (token && !refs.includes(token)) refs.push(token);
    }
  }

  // The booking amount: <Amt Ccy="EUR">123.45</Amt>, with a <Ccy> child as
  // fallback for files that spell the currency out instead.
  const attr = entry.match(/<(?:[\w.-]+:)?Amt\s[^>]*\bCcy="([^"]+)"[^>]*>([^<]+)</);
  const amountRaw = attr ? attr[2].trim() : firstTag(entry, "Amt");
  const currency = attr ? attr[1] : (firstTag(entry, "Ccy") ?? "");
  const amount = amountRaw !== null ? Number(amountRaw) : Number.NaN;
  const date = isoDate(
    dateInside(entry, "ValDt") ?? dateInside(entry, "BookgDt") ?? firstTag(entry, "Dt"),
  );

  return {
    refs,
    amount: Number.isFinite(amount) ? amount : 0,
    currency,
    date,
    incomplete: amountRaw === null || !currency || !date,
  };
}

/** The first <Dt> inside a <ValDt>/<BookgDt> wrapper, as written. */
function dateInside(entry: string, wrapper: string): string | null {
  const m = entry.match(
    new RegExp(
      `<(?:[\\w.-]+:)?${wrapper}(?:\\s[^>]*)?>\\s*<(?:[\\w.-]+:)?Dt(?:\\s[^>]*)?>([^<]+)<`,
    ),
  );
  return m ? m[1].trim() : null;
}

/** CAMT dates are YYYYMMDD; anything else is dropped. */
function isoDate(raw: string | null): string {
  if (!raw) return "";
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/) ?? raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}
