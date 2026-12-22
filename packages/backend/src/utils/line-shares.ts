import { round2 } from "./currency";
import {
  allocateProportionally,
  type RateTax,
  type StoredTaxLine,
  storedLineTaxes,
  taxByRate,
} from "./tax-calculator";

/** What a line of a document comes to once the document discount is off. */
export interface LineShare {
  /** The line's part of `subtotal - discount_amount`. */
  net: number;
  /** What its tax was charged on: `net`, or all of the line where the discount left the tax alone. */
  taxable: number;
  /** Its parts of `tax_total`, one per tax, in the order of storedLineTaxes. */
  taxes: number[];
}

const sum = (amounts: number[]) => round2(amounts.reduce((total, amount) => total + amount, 0));

/**
 * Splits `amount` over many lines in proportion. The rounding runs along with
 * the sum, so each share is within a cent of its exact part. Giving the rest to
 * the largest one (allocateProportionally) can move a line by many cents here.
 */
function split(amount: number, bases: number[]): number[] {
  const total = sum(bases);
  let base = 0;
  let given = 0;
  return bases.map((b) => {
    base += b;
    const before = given;
    given = total ? round2((amount * base) / total) : 0;
    return round2(given - before);
  });
}

/**
 * Spreads a document's discount over its lines, for reports and exports that
 * need amounts per line or per tax. The lines are stored as they were before
 * the discount, and only the document's totals know what was charged: the nets
 * add up to `subtotal - discount_amount` and the taxes to `tax_total`, to the
 * cent. So an invoice from before 0.3.4, when a discount did not lower the tax,
 * counts with the tax it was issued with.
 *
 * Each tax rate gets the same discount as on the invoice (taxByRate).
 */
export function lineShares(
  lines: StoredTaxLine[],
  document: { discount_amount: number | null; tax_total: number },
): LineShare[] {
  const discount = document.discount_amount || 0;
  const nets = lines.map((line) => line.line_total);
  if (discount !== 0) {
    const sets = new Map<string, number[]>();
    lines.forEach((line, i) => {
      const rates = storedLineTaxes(line).map((tax) => tax.tax_rate);
      const key = rates.sort((a, b) => a - b).join("+");
      sets.set(key, [...(sets.get(key) ?? []), i]);
    });
    const groups = [...sets.values()];
    const totals = groups.map((group) => sum(group.map((i) => lines[i].line_total)));
    allocateProportionally(discount, totals).forEach((share, g) => {
      const parts = split(
        share,
        groups[g].map((i) => lines[i].line_total),
      );
      groups[g].forEach((i, n) => {
        nets[i] = round2(nets[i] - parts[n]);
      });
    });
  }

  const full = taxByRate(lines, 0);
  const lowered = discount === 0 ? full : taxByRate(lines, discount);
  const offBy = (rates: RateTax[]) =>
    Math.abs(sum(rates.map((rate) => rate.tax)) - document.tax_total);
  const byRate = offBy(full) < offBy(lowered) ? full : lowered;

  const parts = lines.flatMap((line, i) =>
    storedLineTaxes(line).map((tax) => ({ line: i, rate: tax.tax_rate, tax: tax.tax_amount })),
  );
  const takeOff = (from: typeof parts, amount: number) => {
    const taxes = from.map((part) => part.tax);
    split(amount, taxes).forEach((share, n) => {
      from[n].tax = round2(from[n].tax - share);
    });
  };
  for (const { rate, tax } of byRate) {
    const own = parts.filter((part) => part.rate === rate);
    takeOff(own, round2(sum(own.map((part) => part.tax)) - tax));
  }
  // A document from elsewhere can have a tax total its lines don't make.
  takeOff(parts, round2(sum(parts.map((part) => part.tax)) - document.tax_total));

  return lines.map((line, i) => ({
    net: nets[i],
    taxable: byRate === lowered ? nets[i] : line.line_total,
    taxes: parts.filter((part) => part.line === i).map((part) => part.tax),
  }));
}
