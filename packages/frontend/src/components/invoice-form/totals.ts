import type { LineItem, LineTaxPart } from "@/components/invoice-form/types";
import { round2 } from "@/lib/utils";

export interface TaxLine {
  /** The tax definition id; empty for lines without one. */
  taxId: string;
  rate: number;
  amount: number;
}

export interface InvoiceTotals {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  /** Tax per tax definition (each tax of a combined one), for rates other than zero. */
  taxLines: TaxLine[];
}

/**
 * The gross unit price a tax-inclusive line is edited with. The server stores
 * every line with its net unit price (six decimals), so the gross one is worked
 * back from it.
 */
export function grossUnitPrice(net: number, taxRate: number): number {
  return Math.round(net * (1 + taxRate / 100) * 1e4) / 1e4;
}

/** The net unit price the server stores for a gross one. */
export function netUnitPrice(gross: number, taxRate: number): number {
  return Math.round((gross / (1 + taxRate / 100)) * 1e6) / 1e6;
}

/** Stored lines in the prices the form edits: gross when prices include tax. */
export function editablePrices<T extends { unit_price: number; tax_rate?: number | null }>(
  items: T[],
  pricesIncludeTax: boolean,
): T[] {
  if (!pricesIncludeTax) return items;
  return items.map((item) => ({
    ...item,
    unit_price: grossUnitPrice(item.unit_price, item.tax_rate ?? 0),
  }));
}

/** A tax row while it is worked out: its tax before and after the discount. */
interface TaxRow extends TaxLine {
  before: number;
}

/**
 * Splits `amount` across `bases` in proportion, rounded to cents, so the
 * shares add up to `amount` exactly; the residue goes to the largest base.
 * The server's allocateProportionally, so the form splits the same way.
 */
function allocateProportionally(amount: number, bases: number[]): number[] {
  const total = bases.reduce((sum, b) => sum + b, 0);
  if (!amount || !total || bases.length === 0) return bases.map(() => 0);
  const shares = bases.map((b) => round2((amount * b) / total));
  const residue = round2(amount - shares.reduce((sum, s) => sum + s, 0));
  if (residue !== 0) {
    let largest = 0;
    for (let i = 1; i < bases.length; i++) {
      if (Math.abs(bases[i]) > Math.abs(bases[largest])) largest = i;
    }
    shares[largest] = round2(shares[largest] + residue);
  }
  return shares;
}

/**
 * The form's live totals, worked out the way the server prices the saved
 * document (backend utils/tax-calculator.ts), so the total beside Send is the
 * one that gets saved: each line is rounded to cents and each tax of a
 * combined tax on its own; with tax-inclusive prices the net is taken out of
 * each gross line; a fixed discount is capped at the subtotal and signed like
 * it; the discount lowers each rate's VAT base in proportion.
 */
export function computeTotals(
  items: (Pick<LineItem, "quantity" | "unit_price" | "tax_id" | "tax_rate"> & {
    taxes?: LineTaxPart[];
  })[],
  pricesIncludeTax: boolean,
  discountType: string,
  discountValue: number,
): InvoiceTotals {
  const lines = items.map((item) => {
    // A combined tax works out each of its taxes on the line amount.
    const parts =
      item.taxes && item.taxes.length > 1
        ? item.taxes
        : [{ tax_id: item.tax_id, tax_rate: item.tax_rate }];
    const rates = parts.map((part) => part.tax_rate);
    const amount = round2(item.quantity * item.unit_price);
    const rate = rates.reduce((sum, r) => sum + r, 0) / 100;
    if (pricesIncludeTax) {
      const net = round2(amount / (1 + rate));
      const tax = round2(amount - net);
      return {
        parts,
        rates,
        net,
        taxes: rates.length === 1 ? [tax] : allocateProportionally(tax, rates),
      };
    }
    return { parts, rates, net: amount, taxes: rates.map((r) => round2(amount * (r / 100))) };
  });
  const subtotal = round2(lines.reduce((sum, line) => sum + line.net, 0));

  let discount = 0;
  if (discountType === "percentage" && discountValue) {
    discount = round2(subtotal * (Math.min(discountValue, 100) / 100));
  } else if (discountType === "amount" && discountValue) {
    const capped = Math.min(Math.abs(discountValue), Math.abs(subtotal));
    discount = round2(subtotal < 0 ? -capped : capped);
  }

  // Lines with the same set of rates share the discount; the tax on each
  // share comes off each of its rates.
  const sets = new Map<string, { rates: number[]; net: number }>();
  for (const line of lines) {
    const key =
      line.rates.length === 1
        ? String(line.rates[0])
        : [...line.rates].sort((a, b) => a - b).join("+");
    const set = sets.get(key) ?? { rates: line.rates, net: 0 };
    set.net += line.net;
    sets.set(key, set);
  }
  const discountTax = new Map<number, number>();
  if (discount !== 0) {
    const list = [...sets.values()];
    const shares = allocateProportionally(
      discount,
      list.map((set) => round2(set.net)),
    );
    list.forEach((set, i) => {
      for (const r of set.rates) {
        discountTax.set(r, (discountTax.get(r) ?? 0) + round2(shares[i] * (r / 100)));
      }
    });
  }

  let tax = 0;
  for (const line of lines) tax += line.taxes.reduce((sum, t) => sum + t, 0);
  for (const t of discountTax.values()) tax -= t;
  tax = round2(tax);

  // One row per tax, after the discount. A rate's tax after the discount is
  // shared by its rows (two taxes at one rate) in proportion, as the saved
  // document's tax summary does it.
  const rows = new Map<string, TaxRow>();
  for (const line of lines) {
    line.parts.forEach((part, i) => {
      const key = part.tax_id || `rate:${part.tax_rate}`;
      const row = rows.get(key) ?? {
        taxId: part.tax_id,
        rate: part.tax_rate,
        before: 0,
        amount: 0,
      };
      row.before += line.taxes[i];
      rows.set(key, row);
    });
  }
  const rowsByRate = new Map<number, TaxRow[]>();
  for (const row of rows.values())
    rowsByRate.set(row.rate, [...(rowsByRate.get(row.rate) ?? []), row]);
  for (const [rate, list] of rowsByRate) {
    const after = round2(
      list.reduce((sum, row) => sum + row.before, 0) - (discountTax.get(rate) ?? 0),
    );
    const amounts =
      list.length === 1
        ? [after]
        : allocateProportionally(
            after,
            list.map((row) => round2(row.before)),
          );
    list.forEach((row, i) => {
      row.amount = amounts[i];
    });
  }
  // Rates in first-seen order, a rate's rows together, like the saved summary.
  const taxLines = [...rowsByRate.values()]
    .flat()
    .filter((row) => row.rate !== 0)
    .map(({ taxId, rate, amount }) => ({ taxId, rate, amount }));

  return { subtotal, discount, tax, total: round2(subtotal - discount + tax), taxLines };
}
