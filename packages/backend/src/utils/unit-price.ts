import { formatCurrency, round2 } from "./currency";
import { grossUnitPrice, netUnitPrice } from "./tax-calculator";

/** What decides how a line's unit price is written. */
interface PricedItem {
  quantity: number;
  unit_price: number;
  tax_rate: number;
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

/**
 * Whether a price is what is left of a gross price in cents without its tax,
 * such as 8.403361 of 10.00 at 19 %. Invoices that a schedule or a merge made
 * from tax-inclusive ones up to 0.7.1 have such prices and don't say so. With
 * three or four decimals it can be a price of its own as well: 0.025 at 20 % is
 * 0.03 with tax.
 */
function isNetOfGross({ unit_price, tax_rate }: PricedItem): boolean {
  const price = Math.abs(unit_price);
  const gross = grossUnitPrice(price, tax_rate);
  return (
    tax_rate > 0 &&
    round2(gross) === gross &&
    netUnitPrice(gross, tax_rate) === price &&
    Number(price.toFixed(4)) !== price
  );
}

/** Whether a line's net price was worked out, from a gross price or from an amount. */
export function isWorkedOutPrice(item: PricedItem, pricesIncludeTax: boolean): boolean {
  return pricesIncludeTax || isNetOfGross(item) || ownDecimals(item.unit_price, 2) === null;
}

/**
 * The decimals a line's unit price is shown with: as many as the price has, up
 * to six and at least the usual ones of the currency, so 1,000 at 0.025 reads
 * 0.025 and not 0.03. A price with more than six was worked out (100 / 3): it
 * gets the fewest that still make the line's amount. The net prices of a
 * document with prices including tax are worked out from the gross ones (9.99
 * at 25 % is 7.992) and keep the usual decimals.
 *
 * The web app (lib/unit-price.ts) and the mobile app have the same rule.
 */
export function unitPriceDecimals(
  item: PricedItem,
  currency: string,
  pricesIncludeTax: boolean,
): number {
  const usual = usualDecimals(currency);
  if (pricesIncludeTax || isNetOfGross(item)) return usual;
  const own = ownDecimals(item.unit_price, usual);
  if (own !== null) return own;
  const amount = round2(item.quantity * item.unit_price);
  const fewest = [usual, 4].find(
    (decimals) => round2(item.quantity * Number(item.unit_price.toFixed(decimals))) === amount,
  );
  return fewest ?? MAX_DECIMALS;
}

/** A line's unit price with its currency, as documents print it. */
export function formatUnitPrice(
  item: PricedItem,
  pricesIncludeTax: boolean,
  currency: string,
  numberFormat?: string,
  localeOverride?: string,
): string {
  const decimals = unitPriceDecimals(item, currency, pricesIncludeTax);
  return formatCurrency(item.unit_price, currency, numberFormat, localeOverride, decimals);
}
