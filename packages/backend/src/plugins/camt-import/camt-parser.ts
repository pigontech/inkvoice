// Small extractor for CAMT.053 bank statements. The repo has no XML parser
// (the e-invoice XML is built by hand), and CAMT's structure is flat enough
// that targeted matching stays honest: tag names match with or without a
// namespace prefix. No pattern reads past the next "<", so a file of unclosed
// tags takes no longer than any other.
//
// A file organises bookings as Stmt > Ntry (entry) > NtryDtls > TxDtls. An
// entry carries its direction (CdtDbtInd CRDT/DBIT) and amount,
// <Amt Ccy="EUR">123.45</Amt>, currency as an attribute. A collective booking
// is one entry with a TxDtls for each payment in it.

import {
  dropSharedIds,
  MAX_LINES,
  type Statement,
  type StatementLine,
  StatementRefused,
  textOf,
  textsOf,
  tooManyLines,
} from "./statement";

const PENDING = /<(?:[\w.-]+:)?Sts>\s*(?:<(?:[\w.-]+:)?Cd>\s*)?PDNG/;
/** What banks write when there is nothing to say. */
const NOTHING = /^(NOTPROVIDED|NONREF|NOTAVAILABLE)$/i;

export const isCamt = (text: string): boolean => /<(?:[\w.-]+:)?Document[\s>]/.test(text);

export function parseCamt(xml: string): Statement {
  const lines: StatementLine[] = [];
  let pending = 0;
  let position = 0;
  // Several accounts can be in one file. What is before the first one has no bookings.
  for (const statement of split(xml, "Stmt|Rpt|Ntfctn")) {
    const [head, ...entries] = split(statement, "Ntry", true);
    const own = accountIn(inside(head, "Acct"));
    for (const part of entries) {
      const entry = upToEnd(part, "Ntry");
      if (entry === null) continue;
      position++;
      // A payment that was returned is no payment.
      if (/^(true|1)$/.test(firstTag(entry, "RvslInd") ?? "")) continue;
      if (PENDING.test(entry)) {
        pending++;
        continue;
      }
      for (const line of linesOf(entry)) {
        const marks = textsOf([...line.refs, line.name, line.account]);
        lines.push({ ...line, position, own, marks });
      }
      if (lines.length > MAX_LINES) throw tooManyLines();
    }
  }
  if (!lines.length) throw new StatementRefused("NO_LINES", "No bookings found in this file");
  return { format: "camt", lines: dropSharedIds(lines), pending };
}

/** The parts of a text that start with one of these tags, and with `head` what is before the first. */
function split(xml: string, names: string, head = false): string[] {
  const parts = xml.split(new RegExp(`<(?:[\\w.-]+:)?(?:${names})(?=[\\s>])`));
  return head || parts.length === 1 ? parts : parts.slice(1);
}

function upToEnd(part: string, name: string): string | null {
  const end = part.search(new RegExp(`</(?:[\\w.-]+:)?${name}>`));
  return end < 0 ? null : part.slice(0, end);
}

type Booking = Omit<StatementLine, "position" | "own" | "marks">;

/** One line for an entry, or one for each payment of a collective booking whose parts add up. */
function linesOf(entry: string): Booking[] {
  const total = amountIn(entry);
  const sign = firstTag(entry, "CdtDbtInd") === "DBIT" ? -1 : 1;
  const amount = total.value === null ? 0 : sign * total.value;
  const date = isoDate(
    dateInside(entry, "ValDt") ?? dateInside(entry, "BookgDt") ?? firstTag(entry, "Dt"),
  );
  const [head, ...rest] = split(entry, "TxDtls", true);
  const parts = rest.map((part) => upToEnd(part, "TxDtls") ?? "");
  const base = {
    date,
    currency: total.currency,
    problem: total.value === null ? "amount" : !total.currency ? "currency" : !date ? "date" : null,
  } as const;

  if (parts.length > 1 && !base.problem) {
    const payments = parts.map((part) => {
      const { value, currency } = amountIn(inside(part, "TxAmt") || part);
      const direction = firstTag(part, "CdtDbtInd");
      const signed = direction ? (direction === "DBIT" ? -1 : 1) : sign;
      return currency === total.currency && value !== null ? signed * value : null;
    });
    const sum = payments.reduce<number>((all, payment) => all + (payment ?? Number.NaN), 0);
    if (Math.abs(sum - amount) < 0.005) {
      return parts.map((part, i) => ({
        ...base,
        ...details(part, payments[i]!),
        amount: payments[i]!,
        // The entry's own id would be the same on every payment in it.
        bankId: given(firstTag(part, "AcctSvcrRef")),
      }));
    }
  }
  return [
    {
      ...base,
      ...details(entry, amount),
      amount,
      bankId: given(firstTag(head, "AcctSvcrRef")) ?? given(firstTag(entry, "AcctSvcrRef")),
    },
  ];
}

const given = (value: string | null): string | null =>
  value && !NOTHING.test(value) ? value : null;

/** The texts of a booking, and who is on the other side of it. */
function details(block: string, amount: number): Pick<StatementLine, "refs" | "name" | "account"> {
  // Best first: EndToEndId (what German banks fill), PmtInfId, a reference with
  // a field of its own, then the remittance texts (others bury it in prose).
  const refs = textsOf([
    given(firstTag(block, "EndToEndId")),
    given(firstTag(block, "PmtInfId")),
    given(firstTag(inside(block, "RfrdDocInf"), "Nb")),
    given(firstTag(inside(block, "CdtrRefInf"), "Ref")),
    ...allTags(block, "Ustrd"),
  ]);
  const side = amount < 0 ? "Cdtr" : "Dbtr";
  return {
    refs: refs.length ? refs : textsOf([firstTag(block, "AddtlNtryInf")]),
    name:
      firstTag(inside(block, side), "Nm") ?? firstTag(inside(block, `Ultmt${side}`), "Nm") ?? null,
    account: accountIn(inside(block, `${side}Acct`)),
  };
}

const accountIn = (block: string): string | null =>
  firstTag(block, "IBAN") ?? firstTag(inside(block, "Othr"), "Id");

/** <Amt Ccy="EUR">123.45</Amt>, or a <Ccy> beside it in files that spell the currency out. */
function amountIn(block: string): { value: number | null; currency: string } {
  const amt = block.match(/<(?:[\w.-]+:)?Amt(\s[^<>]*)?>([^<]+)</);
  const value = amt ? Number(amt[2].trim()) : Number.NaN;
  const currency =
    amt?.[1]?.match(/\bCcy\s*=\s*["']([^"']+)["']/)?.[1] ?? firstTag(block, "Ccy") ?? "";
  return { value: Number.isFinite(value) ? value : null, currency: currency.toUpperCase() };
}

/** What stands in the first element of this name, or "" without one. */
function inside(block: string, name: string): string {
  const start = block.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^<>]*)?>`));
  if (!start) return "";
  return upToEnd(block.slice(start.index! + start[0].length), name) ?? "";
}

const tagPattern = (name: string, flags = "") =>
  // The content must be text, so wrapper elements around the value are
  // stepped over to the value itself.
  new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^<>]*)?>([^<]+)<`, flags);

function firstTag(block: string, name: string): string | null {
  const m = block.match(tagPattern(name));
  return (m && textOf(m[1])) || null;
}

const allTags = (block: string, name: string): string[] =>
  [...block.matchAll(tagPattern(name, "g"))].map((m) => textOf(m[1]));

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
