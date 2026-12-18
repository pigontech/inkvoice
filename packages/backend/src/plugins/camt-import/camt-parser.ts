// Small extractor for CAMT.053 (pain.002) bank statements: the credit-transfer
// transactions with their reference candidates, amount, currency and value
// date. The repo has no XML parser (the e-invoice XML is built by hand), and
// CAMT's structure is flat enough that targeted matching stays honest: tag
// names match with or without a namespace prefix, and everything is bounded so
// a hostile file cannot tie up the process.

/** A statement this size and larger is refused rather than parsed. */
export const MAX_CAMT_BYTES = 5 * 1024 * 1024;
/** Statements carry far fewer transactions; the cap bounds the parse. */
const MAX_TRANSACTIONS = 5000;

export interface CamtTransaction {
  /**
   * Reference candidates, best first: EndToEndId (what German banks fill),
   * PmtInfId, then the remittance text whole and token by token (others bury
   * the invoice number in prose).
   */
  refs: string[];
  amount: number;
  currency: string;
  /** The value date as YYYY-MM-DD, or the booking date when there is none. */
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
  const blockRe = /<(?:[\w.-]+:)?CdtTrfTxInf(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?CdtTrfTxInf>/g;
  for (const block of xml.matchAll(blockRe)) {
    if (transactions.length >= MAX_TRANSACTIONS) {
      return { error: "The statement carries too many transactions to import" };
    }
    transactions.push(toTransaction(block[1]));
  }

  if (!transactions.length) {
    return { error: "No credit-transfer transactions found in this file" };
  }
  return { transactions };
}

function firstTag(block: string, name: string): string | null {
  // The content must be text, so the <Amt> wrapper around <Ccy>/<Amt> is
  // stepped over to the value itself.
  const m = block.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([^<]+)<`));
  return m ? m[1].trim() : null;
}

function toTransaction(block: string): CamtTransaction {
  const refs: string[] = [];
  for (const name of ["EndToEndId", "PmtInfId"]) {
    const value = firstTag(block, name);
    if (value && !refs.includes(value)) refs.push(value);
  }
  for (const m of block.matchAll(/<(?:[\w.-]+:)?Ustrd(?:\s[^>]*)?>([^<]+)</g)) {
    const text = m[1].trim();
    if (!text) continue;
    if (!refs.includes(text)) refs.push(text);
    for (const token of text.split(/\s+/)) {
      if (token && !refs.includes(token)) refs.push(token);
    }
  }

  const amountRaw = firstTag(block, "Amt");
  const amount = amountRaw !== null ? Number(amountRaw) : Number.NaN;
  const currency = firstTag(block, "Ccy") ?? "";
  const date = isoDate(
    dateInside(block, "ValDt") ?? dateInside(block, "BookgDt") ?? firstTag(block, "Dt"),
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
function dateInside(block: string, wrapper: string): string | null {
  const m = block.match(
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
