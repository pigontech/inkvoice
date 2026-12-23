import { decimalMark } from "@/lib/utils";

/** Digits in groups of three with one mark between them, twice or more: "1,234,567". */
const GROUPED = /^\d{1,3}([.,])\d{3}(\1\d{3})+$/;

/** One comma before exactly three digits: 1234 or 1.234, "0,125" is only the latter. */
const EITHER_WAY = /^[1-9]\d{0,2},\d{3}$/;

/**
 * Reads a number as somebody types or pastes it: "6,5", "1.234,56", "1,234.56"
 * or "1 234,5". Where a comma can mean both, as in "1,234", the number format
 * of the workspace decides. A single point is always the decimal point, since
 * number fields show their value with one. NaN when there is no digit.
 */
export function readNumber(text: string): number {
  // Only digits and marks between them; a mark at the end has nothing to say yet.
  const digits = text.replace(/[^\d.,]/g, "").replace(/[.,]+$/, "");
  const sign = /^\s*[-\u2212]/.test(text) ? -1 : 1;
  if (GROUPED.test(digits) || (EITHER_WAY.test(digits) && decimalMark() !== ",")) {
    return sign * Number(digits.replace(/[.,]/g, ""));
  }
  const point = digits.lastIndexOf(".");
  const comma = digits.lastIndexOf(",");
  // With both marks the last one is the decimal mark, else the first of a kind.
  const mark = point >= 0 && comma >= 0 ? Math.max(point, comma) : digits.search(/[.,]/);
  if (mark < 0) return sign * Number.parseFloat(digits);
  const whole = digits.slice(0, mark).replace(/[.,]/g, "");
  return sign * Number.parseFloat(`${whole}.${digits.slice(mark + 1).replace(/[.,]/g, "")}`);
}
