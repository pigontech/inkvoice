import type { LineItem, LineTaxPart } from "@/components/invoice-form/types";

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

/**
 * The form's live totals, with the backend calculator's rules: with
 * tax-inclusive prices the net is taken out of each gross line, a fixed
 * discount is capped at the subtotal and signed like it, and the discount
 * lowers each rate's VAT base in proportion.
 */
export function computeTotals(
  items: (Pick<LineItem, "quantity" | "unit_price" | "tax_id" | "tax_rate"> & {
    taxes?: LineTaxPart[];
  })[],
  pricesIncludeTax: boolean,
  discountType: string,
  discountValue: number,
): InvoiceTotals {
  const nets = items.map((item) => {
    const gross = item.quantity * item.unit_price;
    return pricesIncludeTax ? gross / (1 + item.tax_rate / 100) : gross;
  });
  const subtotal = nets.reduce((sum, net) => sum + net, 0);

  let discount = 0;
  if (discountType === "percentage") {
    discount = subtotal * (discountValue / 100);
  } else if (discountType === "amount") {
    const capped = Math.min(Math.abs(discountValue), Math.abs(subtotal));
    discount = subtotal < 0 ? -capped : capped;
  }

  const byTax = new Map<string, TaxLine>();
  items.forEach((item, i) => {
    const net = nets[i];
    const discountShare = subtotal ? (discount * net) / subtotal : 0;
    // A combined tax works out each of its taxes on the line amount.
    const parts =
      item.taxes && item.taxes.length > 1
        ? item.taxes
        : [{ tax_id: item.tax_id, tax_rate: item.tax_rate }];
    for (const part of parts) {
      const amount = (net - discountShare) * (part.tax_rate / 100);
      const key = part.tax_id || `rate:${part.tax_rate}`;
      const line = byTax.get(key) ?? { taxId: part.tax_id, rate: part.tax_rate, amount: 0 };
      line.amount += amount;
      byTax.set(key, line);
    }
  });
  const taxLines = [...byTax.values()].filter((line) => line.rate !== 0);
  const tax = taxLines.reduce((sum, line) => sum + line.amount, 0);

  return { subtotal, discount, tax, total: subtotal - discount + tax, taxLines };
}
