// OFX, as banks in North America and Britain offer it, also as QFX for Quicken.
// Version 1 is SGML, where a value has no end tag and goes to the next tag;
// version 2 is XML. Reading every value up to the next "<" fits both.

import { textOf } from "../../utils/xml-tags";
import {
  dropSharedIds,
  MAX_LINES,
  type Statement,
  type StatementLine,
  StatementRefused,
  textsOf,
  tooManyLines,
} from "./statement";

export const isOfx = (text: string): boolean => /<OFX>/i.test(text);

export function parseOfx(text: string): Statement {
  const lines: StatementLine[] = [];
  let position = 0;
  // One part for each account: a bank account (STMTRS) or a card (CCSTMTRS).
  for (const statement of text.split(/<(?:CC)?STMTRS>/i).slice(1)) {
    const [head, ...bookings] = statement.split(/<STMTTRN>/i);
    const currency = (value(head, "CURDEF") ?? "").toUpperCase();
    const own = textsOf([value(head, "BANKID"), value(head, "ACCTID")]).join("/") || null;
    for (const part of bookings) {
      const booking = part.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i, 1)[0];
      position++;
      // The day the bank wrote, whatever its time zone is.
      const day = value(booking, "DTPOSTED")?.match(/^(\d{4})(\d{2})(\d{2})/);
      const date = day ? `${day[1]}-${day[2]}-${day[3]}` : "";
      const amount = ofxAmount(value(booking, "TRNAMT"));
      if (amount === 0) continue;
      const refs = textsOf([value(booking, "MEMO"), value(booking, "CHECKNUM")]);
      const name = value(booking, "NAME");
      const account = value(booking, "ACCTID");
      lines.push({
        position,
        date,
        amount: amount ?? 0,
        currency,
        refs,
        name,
        account,
        marks: textsOf([...refs, name, account]),
        bankId: value(booking, "FITID"),
        own,
        problem: amount === null ? "amount" : !currency ? "currency" : !date ? "date" : null,
      });
      if (lines.length > MAX_LINES) throw tooManyLines();
    }
  }
  if (!lines.length) throw new StatementRefused("NO_LINES", "No bookings found in this file");
  return { format: "ofx", lines: dropSharedIds(lines), pending: 0 };
}

function value(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}>([^<]*)`, "i"));
  return (m && textOf(m[1])) || null;
}

/** "-29.00", "+480.50", and "1250,00" from banks that write a comma. */
function ofxAmount(raw: string | null): number | null {
  const plain = raw?.includes(".") ? raw.replaceAll(",", "") : raw?.replace(",", ".");
  return plain && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : null;
}
