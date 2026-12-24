/**
 * The decimals of each currency as documents and emails are written, which is
 * what Bun's Intl uses. Browsers differ: newer versions of Chrome round forints,
 * rupiahs, Colombian pesos and others to whole units, so the screen doesn't ask
 * them. All other currencies have two.
 */
const DECIMALS: Record<number, string> = {
  0: "BIF BYR CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF",
  3: "BHD IQD JOD KWD LYD OMR TND",
  4: "CLF",
};

const BY_CURRENCY = new Map(
  Object.entries(DECIMALS).flatMap(([decimals, codes]) =>
    codes.split(" ").map((code) => [code, Number(decimals)] as const),
  ),
);

/**
 * The decimals an amount in this currency is written with (JPY 0, USD 2, KWD 3).
 * Without a currency, as while a page still loads, two.
 */
export function currencyDecimals(currency: string | null | undefined): number {
  return BY_CURRENCY.get(currency?.toUpperCase() ?? "") ?? 2;
}
