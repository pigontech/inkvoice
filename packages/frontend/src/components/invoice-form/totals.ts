import type { LineItem } from "@/components/invoice-form/types";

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
  /** Tax per rate, for rates other than zero. */
  taxLines: TaxLine[];
}

/**
 * The form's live totals, with the backend calculator's rules: with
 * tax-inclusive prices the net is taken out of each gross line, a fixed
 * discount is capped at the subtotal and signed like it, and the discount
 * lowers each rate's VAT base in proportion.
 */
export function computeTotals(
  items: Pick<LineItem, "quantity" | "unit_price" | "tax_id" | "tax_rate">[],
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
    const amount = (net - discountShare) * (item.tax_rate / 100);
    const key = item.tax_id || `rate:${item.tax_rate}`;
    const line = byTax.get(key) ?? { taxId: item.tax_id, rate: item.tax_rate, amount: 0 };
    line.amount += amount;
    byTax.set(key, line);
  });
  const taxLines = [...byTax.values()].filter((line) => line.rate !== 0);
  const tax = taxLines.reduce((sum, line) => sum + line.amount, 0);

  return { subtotal, discount, tax, total: subtotal - discount + tax, taxLines };
}
