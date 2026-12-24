import type { LineItem, LineTaxPart } from "@/components/invoice-form/types";
import { isCounted, type LineKind } from "@/lib/line-kinds";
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
 * How a document's tax is rounded to cents: once per rate on the net total, or
 * on every line as invoices from before that are (the server's TaxRounding).
 */
export type TaxRounding = "line" | "rate";

/**
 * Rounds amounts to cents so that they add up to `target`. The cents that
 * plain rounding is short of or over go, one each, to the amounts it moved the
 * most; between equal ones the larger amount and then the earlier one is first.
 * The server's roundToSum.
 */
function roundToSum(exact: number[], target: number): number[] {
  const rounded = exact.map(round2);
  const cents = Math.round((target - rounded.reduce((sum, r) => sum + r, 0)) * 100);
  if (cents === 0 || exact.length === 0) return rounded;
  const step = Math.sign(cents) * 0.01;
  const moved = exact.map((e, i) => Math.round((e - rounded[i]) * Math.sign(cents) * 1e9));
  const order = exact
    .map((_, i) => i)
    .sort((a, b) => moved[b] - moved[a] || Math.abs(rounded[b]) - Math.abs(rounded[a]) || a - b);
  for (let k = 0; k < Math.abs(cents); k++) {
    const i = order[k % order.length];
    rounded[i] = round2(rounded[i] + step);
  }
  return rounded;
}

/** A line while it is priced: its amount as entered, its net and the tax at each of its rates. */
interface PricedLine {
  parts: { tax_id: string; tax_rate: number }[];
  rates: number[];
  amount: number;
  net: number;
  taxes: number[];
}

const rateSetKey = (rates: number[]) => [...rates].sort((a, b) => a - b).join("+");

/** Takes the tax out of gross lines once per set of rates (the server's takeTaxOutPerRate). */
function takeTaxOutPerRate(lines: PricedLine[]): void {
  const sets = new Map<string, PricedLine[]>();
  for (const line of lines) {
    const key = rateSetKey(line.rates);
    sets.set(key, [...(sets.get(key) ?? []), line]);
  }
  for (const set of sets.values()) {
    const factor = 1 + set[0].rates.reduce((sum, r) => sum + r, 0) / 100;
    const gross = round2(set.reduce((sum, line) => sum + line.amount, 0));
    const nets = roundToSum(
      set.map((line) => line.amount / factor),
      round2(gross / factor),
    );
    set.forEach((line, i) => {
      const tax = round2(line.amount - nets[i]);
      line.net = nets[i];
      line.taxes = line.rates.length === 1 ? [tax] : allocateProportionally(tax, line.rates);
    });
  }
}

interface RateSet {
  rates: number[];
  net: number;
  discount: number;
}

/**
 * Works the tax out once per rate on the net total after the discount, and
 * splits it over the lines (the server's shareTaxPerRate).
 */
function shareTaxPerRate(lines: PricedLine[], sets: RateSet[]): void {
  const perRate = new Map<number, { taxable: number; discountTax: number }>();
  for (const set of sets) {
    for (const rate of set.rates) {
      const entry = perRate.get(rate) ?? { taxable: 0, discountTax: 0 };
      entry.taxable += set.net - set.discount;
      entry.discountTax += round2(set.discount * (rate / 100));
      perRate.set(rate, entry);
    }
  }
  for (const [rate, { taxable, discountTax }] of perRate) {
    const parts = lines.flatMap((line) =>
      line.rates.flatMap((r, part) => (r === rate ? [{ line, part }] : [])),
    );
    const shares = roundToSum(
      parts.map(({ line }) => line.net * (rate / 100)),
      round2(round2(round2(taxable) * (rate / 100)) + discountTax),
    );
    parts.forEach(({ line, part }, i) => {
      line.taxes[part] = shares[i];
    });
  }
}

/**
 * The form's live totals, worked out the way the server prices the saved
 * document (backend utils/tax-calculator.ts), so the total beside Send is the
 * one that gets saved: each line's amount is rounded to cents; the tax is
 * worked out once per rate, on the net total less the discount; with
 * tax-inclusive prices it is taken out of the gross total; a fixed discount is
 * capped at the subtotal and signed like it, and lowers each rate's tax base in
 * proportion. An option of a quote only counts once it is chosen.
 * `taxRounding` "line" is for a credit note on an invoice whose tax was rounded
 * on every line.
 */
export function computeTotals(
  items: (Pick<LineItem, "quantity" | "unit_price" | "tax_id" | "tax_rate"> & {
    kind?: LineKind;
    is_optional?: boolean | number;
    is_selected?: boolean | number;
    taxes?: LineTaxPart[];
  })[],
  pricesIncludeTax: boolean,
  discountType: string,
  discountValue: number,
  taxRounding: TaxRounding = "rate",
): InvoiceTotals {
  const lines = items.filter(isCounted).map((item): PricedLine => {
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
        amount,
        net,
        taxes: rates.length === 1 ? [tax] : allocateProportionally(tax, rates),
      };
    }
    return {
      parts,
      rates,
      amount,
      net: amount,
      taxes: rates.map((r) => round2(amount * (r / 100))),
    };
  });
  const perRate = taxRounding === "rate";
  if (perRate && pricesIncludeTax) takeTaxOutPerRate(lines);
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
  const byRates = new Map<string, RateSet>();
  for (const line of lines) {
    const key = rateSetKey(line.rates);
    const set = byRates.get(key) ?? { rates: line.rates, net: 0, discount: 0 };
    set.net += line.net;
    byRates.set(key, set);
  }
  const sets = [...byRates.values()].map((set) => ({ ...set, net: round2(set.net) }));
  allocateProportionally(
    discount,
    sets.map((set) => set.net),
  ).forEach((share, i) => {
    sets[i].discount = share;
  });
  // Without a discount, tax-inclusive lines already carry the tax inside their
  // gross total, and the document's total has to stay that gross total.
  if (perRate && (!pricesIncludeTax || discount !== 0)) shareTaxPerRate(lines, sets);
  const discountTax = new Map<number, number>();
  for (const set of sets) {
    for (const r of set.rates) {
      discountTax.set(r, (discountTax.get(r) ?? 0) + round2(set.discount * (r / 100)));
    }
  }

  let tax = 0;
  for (const line of lines) tax += line.taxes.reduce((sum, t) => sum + t, 0);
  for (const t of discountTax.values()) tax -= t;
  tax = round2(tax);

  // One row per tax and rate, after the discount. A rate's tax after the discount is
  // shared by its rows (two taxes at one rate) in proportion, as the saved
  // document's tax summary does it.
  const rows = new Map<string, TaxRow>();
  for (const line of lines) {
    line.parts.forEach((part, i) => {
      const key = `${part.tax_id}:${part.tax_rate}`;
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
