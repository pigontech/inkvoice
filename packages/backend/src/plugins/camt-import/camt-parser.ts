// Small extractor for CAMT.053 (pain.002) bank statements: the incoming
// bookings with their reference candidates, amount, currency and date. The
// repo has no XML parser (the e-invoice XML is built by hand), and CAMT's
// structure is flat enough that targeted matching stays honest: tag names
// match with or without a namespace prefix. No pattern reads past the next
// "<", so a file of unclosed tags takes no longer than any other.
//
// A statement organises bookings as Statement > Ntry (entry) > NtryDtls;
// each entry carries its direction (CdtDbtInd CRDT/DBIT) and amount,
// <Amt Ccy="EUR">123.45</Amt>, currency as an attribute.

/** A statement this size and larger is refused rather than parsed. */
export const MAX_CAMT_BYTES = 5 * 1024 * 1024;
/** Statements carry far fewer bookings; the cap bounds the parse. */
const MAX_ENTRIES = 5000;
const PENDING = /<(?:[\w.-]+:)?Sts>\s*(?:<(?:[\w.-]+:)?Cd>\s*)?PDNG/;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export interface CamtTransaction {
  /**
   * Where the invoice number may be, best first: EndToEndId (what German banks
   * fill), PmtInfId, then the remittance texts (others bury it in prose).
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
  for (const part of xml.split(/<(?:[\w.-]+:)?Ntry(?=[\s>])/).slice(1)) {
    const end = part.search(/<\/(?:[\w.-]+:)?Ntry>/);
    if (end < 0) continue;
    const entry = part.slice(0, end);
    // Only money that came in settles invoices: no debits, no payment of ours
    // coming back, nothing the bank has yet to book.
    if (firstTag(entry, "CdtDbtInd") !== "CRDT") continue;
    if (/^(true|1)$/.test(firstTag(entry, "RvslInd") ?? "") || PENDING.test(entry)) continue;
    if (transactions.length >= MAX_ENTRIES) {
      return { error: "The statement carries too many bookings to import" };
    }
    transactions.push(toTransaction(entry));
  }

  if (!transactions.length) {
    return { error: "No incoming (CRDT) bookings found in this file" };
  }
  return { transactions };
}

function firstTag(block: string, name: string): string | null {
  // The content must be text, so wrapper elements around the value are
  // stepped over to the value itself.
  const m = block.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^<>]*)?>([^<]+)<`));
  return m ? textOf(m[1]) : null;
}

const textOf = (xml: string) =>
  xml.replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name]).trim();

function toTransaction(entry: string): CamtTransaction {
  const refs: string[] = [];
  for (const name of ["EndToEndId", "PmtInfId"]) {
    const value = firstTag(entry, name);
    // Banks write NOTPROVIDED when the payer gave no reference.
    if (value && value !== "NOTPROVIDED") refs.push(value);
  }
  for (const m of entry.matchAll(/<(?:[\w.-]+:)?Ustrd(?:\s[^<>]*)?>([^<]+)</g)) {
    const text = textOf(m[1]);
    if (text) refs.push(text);
  }

  // The booking amount: <Amt Ccy="EUR">123.45</Amt>, with a <Ccy> child as
  // fallback for files that spell the currency out instead.
  const amt = entry.match(/<(?:[\w.-]+:)?Amt(\s[^<>]*)?>([^<]+)</);
  const amountRaw = amt ? amt[2].trim() : null;
  const currency = amt?.[1]?.match(/\bCcy="([^"]+)"/)?.[1] ?? firstTag(entry, "Ccy") ?? "";
  const amount = amountRaw !== null ? Number(amountRaw) : Number.NaN;
  const date = isoDate(
    dateInside(entry, "ValDt") ?? dateInside(entry, "BookgDt") ?? firstTag(entry, "Dt"),
  );

  return {
    refs: [...new Set(refs)],
    amount: Number.isFinite(amount) ? amount : 0,
    currency,
    date,
    incomplete: amountRaw === null || !currency || !date,
  };
}

/** The first <Dt> or <DtTm> inside a <ValDt>/<BookgDt> wrapper, as written. */
function dateInside(entry: string, wrapper: string): string | null {
  const m = entry.match(
    new RegExp(
      `<(?:[\\w.-]+:)?${wrapper}(?:\\s[^<>]*)?>\\s*<(?:[\\w.-]+:)?Dt(?:Tm)?(?:\\s[^<>]*)?>([^<]+)<`,
    ),
  );
  return m ? m[1].trim() : null;
}

/** The day of a date (YYYY-MM-DD or YYYYMMDD) or a timestamp; anything else is dropped. */
function isoDate(raw: string | null): string {
  const m = raw?.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/) ?? raw?.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}
