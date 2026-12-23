import { grossUnitPrice, netUnitPrice } from "@/components/invoice-form/totals";
import { formatCurrency, round2 } from "@/lib/utils";

/** A line of a document, or a product: a product counts as one piece without tax. */
interface PricedItem {
  quantity?: number;
  unit_price: number;
  tax_rate?: number | null;
}

/** The most decimals a unit price is entered, stored and shown with. */
const MAX_DECIMALS = 6;

/** The decimals an amount in this currency is written with (JPY 0, USD 2, KWD 3). */
function usualDecimals(currency: string): number {
  try {
    const options = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions();
    return options.maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** The decimals a price has, at least `usual`, or null when it has more than six. */
function ownDecimals(price: number, usual: number): number | null {
  // Fifteen digits leave out the noise of binary floating point (0.1 + 0.2).
  const exact = Number(price.toPrecision(15));
  for (let decimals = usual; decimals <= MAX_DECIMALS; decimals++) {
    if (Number(exact.toFixed(decimals)) === exact) return decimals;
  }
  return null;
}

/** Whether a price is a gross price in cents without its tax: 8.403361 is 10.00 without 19 %. */
function isNetOfGross(unitPrice: number, taxRate: number): boolean {
  const price = Math.abs(unitPrice);
  const gross = grossUnitPrice(price, taxRate);
  return (
    taxRate > 0 &&
    round2(gross) === gross &&
    netUnitPrice(gross, taxRate) === price &&
    Number(price.toFixed(4)) !== price
  );
}

/**
 * The decimals a unit price is shown with, as documents print it (the rule and
 * its reasons are in the backend's utils/unit-price.ts): as many as the price
 * has, up to six and at least the usual ones of the currency. One that was
 * worked out gets the fewest that still make the line's amount, or the usual
 * ones when it was worked out from a price including tax.
 */
export function unitPriceDecimals(
  { quantity = 1, unit_price, tax_rate }: PricedItem,
  currency: string,
  pricesIncludeTax = false,
): number {
  const usual = usualDecimals(currency);
  if (pricesIncludeTax || isNetOfGross(unit_price, tax_rate ?? 0)) return usual;
  const own = ownDecimals(unit_price, usual);
  if (own !== null) return own;
  const amount = round2(quantity * unit_price);
  const fewest = [usual, 4].find(
    (decimals) => round2(quantity * Number(unit_price.toFixed(decimals))) === amount,
  );
  return fewest ?? MAX_DECIMALS;
}

/** The unit price of a line or a product, with its currency. */
export function formatUnitPrice(
  item: PricedItem,
  currency: string,
  pricesIncludeTax = false,
): string {
  const decimals = unitPriceDecimals(item, currency, pricesIncludeTax);
  return formatCurrency(item.unit_price, currency, undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}
