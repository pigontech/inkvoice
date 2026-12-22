import { round2 } from "./currency";

interface LineItemInput {
  quantity: number;
  unit_price: number;
  tax_rate: number;
  /**
   * The rates of a combined tax (two or more, such as GST and QST), each
   * worked out on the line amount, side by side. `tax_rate` is then their
   * sum. Left out for a line with one tax.
   */
  tax_rates?: number[] | null;
}

interface CalculatedLineItem {
  line_total: number;
  tax_amount: number;
}

interface MultiTaxLineItemInput {
  quantity: number;
  unit_price: number;
  tax_rates: number[];
}

interface CalculatedMultiTaxLineItem {
  line_total: number;
  tax_amounts: number[];
  total_tax: number;
}

export interface InvoiceTotals {
  subtotal: number;
  tax_total: number;
  discount_amount: number;
  total: number;
}

/**
 * How a document's tax is rounded to cents. "rate": once per tax rate, on the
 * net total after the document discount, as EN 16931 works VAT out (BR-CO-17).
 * "line": on every line, then added up, which drifts from that by up to half a
 * cent per line. Every invoice was "line" until tax_rounding was stored with
 * it; an issued one stays what it is.
 */
export type TaxRounding = "line" | "rate";

export function calculateLineItem(item: LineItemInput): CalculatedLineItem {
  const lineTotal = round2(item.quantity * item.unit_price);
  const taxAmount = round2(lineTotal * (item.tax_rate / 100));
  return { line_total: lineTotal, tax_amount: taxAmount };
}

export function calculateLineItemTaxInclusive(item: LineItemInput): CalculatedLineItem {
  const gross = round2(item.quantity * item.unit_price);
  const rate = item.tax_rate / 100;
  const net = round2(gross / (1 + rate));
  const taxAmount = round2(gross - net);
  return { line_total: net, tax_amount: taxAmount };
}

/**
 * The net unit price stored for a line entered with a tax-inclusive (gross)
 * price. Lines are always stored net, so PDFs and e-invoices show net prices;
 * six decimals keep the gross price recoverable with grossUnitPrice.
 */
export function netUnitPrice(gross: number, taxRate: number): number {
  return Math.round((gross / (1 + taxRate / 100)) * 1e6) / 1e6;
}

/** The gross unit price a stored tax-inclusive line was entered with. */
export function grossUnitPrice(net: number, taxRate: number): number {
  return Math.round(net * (1 + taxRate / 100) * 1e4) / 1e4;
}

export function calculateLineItemMultiTax(item: MultiTaxLineItemInput): CalculatedMultiTaxLineItem {
  const lineTotal = round2(item.quantity * item.unit_price);
  const taxAmounts = item.tax_rates.map((rate) => round2(lineTotal * (rate / 100)));
  const totalTax = round2(taxAmounts.reduce((sum, a) => sum + a, 0));
  return { line_total: lineTotal, tax_amounts: taxAmounts, total_tax: totalTax };
}

export function calculateLineItemMultiTaxInclusive(
  item: MultiTaxLineItemInput,
): CalculatedMultiTaxLineItem {
  const gross = round2(item.quantity * item.unit_price);
  const combinedRate = item.tax_rates.reduce((sum, r) => sum + r, 0) / 100;
  const net = round2(gross / (1 + combinedRate));
  const totalTax = round2(gross - net);
  // The tax inside the gross price is split over the rates in proportion, so
  // the parts add up to it and net plus tax is still the gross price.
  const taxAmounts = allocateProportionally(totalTax, item.tax_rates);
  return { line_total: net, tax_amounts: taxAmounts, total_tax: totalTax };
}

/** The rates a line is taxed at: the parts of its combined tax, or its one rate. */
export function lineRates(item: { tax_rate: number; tax_rates?: number[] | null }): number[] {
  return item.tax_rates && item.tax_rates.length > 1 ? item.tax_rates : [item.tax_rate];
}

/** The sum of a combined tax's rates, without floating-point dust. */
export function combinedRate(rates: number[]): number {
  return Math.round(rates.reduce((sum, r) => sum + r, 0) * 1e6) / 1e6;
}

export interface PricedLine {
  line_total: number;
  tax_amount: number;
  /** The tax at each of the line's rates, in the order of lineRates. */
  tax_amounts: number[];
}

/**
 * Net amount and tax of one line, entered net or gross. A line with one tax
 * is priced exactly as before combined taxes existed.
 */
export function priceLine(item: LineItemInput, pricesIncludeTax: boolean): PricedLine {
  const rates = lineRates(item);
  if (rates.length === 1) {
    const single = { quantity: item.quantity, unit_price: item.unit_price, tax_rate: rates[0] };
    const calc = pricesIncludeTax
      ? calculateLineItemTaxInclusive(single)
      : calculateLineItem(single);
    return { ...calc, tax_amounts: [calc.tax_amount] };
  }
  const multi = { quantity: item.quantity, unit_price: item.unit_price, tax_rates: rates };
  const calc = pricesIncludeTax
    ? calculateLineItemMultiTaxInclusive(multi)
    : calculateLineItemMultiTax(multi);
  return { line_total: calc.line_total, tax_amount: calc.total_tax, tax_amounts: calc.tax_amounts };
}

/**
 * Key of the set of rates a line carries. Lines with the same set share a
 * document discount's share, so the VAT on that share comes off each rate.
 * A line with one tax is keyed by its rate alone, as before.
 */
export function rateSetKey(rates: number[]): string {
  return rates.length === 1 ? String(rates[0]) : [...rates].sort((a, b) => a - b).join("+");
}

/** The size of a document discount: a percentage of the subtotal, or a fixed amount. */
function discountAmountOf(
  subtotal: number,
  discountType?: string | null,
  discountValue?: number,
): number {
  if (discountType === "percentage" && discountValue) {
    return round2(subtotal * (Math.min(discountValue, 100) / 100));
  }
  if (discountType === "amount" && discountValue) {
    // Capped at the size of the subtotal and signed like it, so a credit note
    // (negative lines) reverses a fixed discount instead of taking it again.
    const capped = Math.min(Math.abs(discountValue), Math.abs(subtotal));
    return round2(subtotal < 0 ? -capped : capped);
  }
  return 0;
}

interface RateSet {
  /** The rates its lines carry: one, or the parts of a combined tax. */
  rates: number[];
  /** Net total of its lines. */
  net: number;
  /** Its share of the document discount. */
  discount: number;
}

/**
 * The document discount per set of rates, in proportion to the sets' net
 * totals, in first-seen order. A line with a combined tax gives its share to
 * each of its rates.
 */
function discountPerRateSet(
  lines: { rates: number[]; net: number }[],
  discountAmount: number,
): RateSet[] {
  const sets = new Map<string, RateSet>();
  for (const line of lines) {
    const key = rateSetKey(line.rates);
    const set = sets.get(key) ?? { rates: line.rates, net: 0, discount: 0 };
    set.net += line.net;
    sets.set(key, set);
  }
  const result = Array.from(sets.values(), (set) => ({ ...set, net: round2(set.net) }));
  const shares = allocateProportionally(
    discountAmount,
    result.map((set) => set.net),
  );
  result.forEach((set, i) => {
    set.discount = shares[i];
  });
  return result;
}

/**
 * Rounds amounts to cents so that they add up to `target`. The cents that
 * plain rounding is short of or over go, one each, to the amounts it moved the
 * most; between equal ones the larger amount and then the earlier one is first.
 */
export function roundToSum(exact: number[], target: number): number[] {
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

/**
 * Takes the tax out of gross lines once per set of rates, so that the lines'
 * nets and taxes add up to what is inside the set's gross total. Each line
 * still makes its gross amount and stays within a cent of its own share.
 */
function takeTaxOutPerRate(items: LineItemInput[], lines: PricedLine[]): void {
  const sets = new Map<string, number[]>();
  items.forEach((item, i) => {
    const key = rateSetKey(lineRates(item));
    sets.set(key, [...(sets.get(key) ?? []), i]);
  });
  for (const indexes of sets.values()) {
    const rates = lineRates(items[indexes[0]]);
    const factor = 1 + rates.reduce((sum, r) => sum + r, 0) / 100;
    const gross = indexes.map((i) => round2(items[i].quantity * items[i].unit_price));
    const netTotal = round2(round2(gross.reduce((sum, g) => sum + g, 0)) / factor);
    const nets = roundToSum(
      gross.map((g) => g / factor),
      netTotal,
    );
    indexes.forEach((i, k) => {
      const tax = round2(gross[k] - nets[k]);
      const lineRatesInOrder = lineRates(items[i]);
      lines[i] = {
        line_total: nets[k],
        tax_amount: tax,
        tax_amounts:
          lineRatesInOrder.length === 1 ? [tax] : allocateProportionally(tax, lineRatesInOrder),
      };
    });
  }
}

/**
 * Works the tax out once per rate on the net total after the discount, and
 * splits it over the lines. A line's tax is still the tax before the discount,
 * as it always was: the lines' taxes at a rate, less the tax on the rate's
 * share of the discount (taxByRate), are the tax charged at that rate.
 */
function shareTaxPerRate(items: LineItemInput[], lines: PricedLine[], sets: RateSet[]): void {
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
    const parts: { line: PricedLine; part: number }[] = [];
    items.forEach((item, i) => {
      lineRates(item).forEach((r, part) => {
        if (r === rate) parts.push({ line: lines[i], part });
      });
    });
    const shares = roundToSum(
      parts.map(({ line }) => line.line_total * (rate / 100)),
      round2(round2(round2(taxable) * (rate / 100)) + discountTax),
    );
    parts.forEach(({ line, part }, k) => {
      line.tax_amounts[part] = shares[k];
    });
  }
  for (const line of lines) {
    line.tax_amount = round2(line.tax_amounts.reduce((sum, tax) => sum + tax, 0));
  }
}

/** A document's lines, net and tax, and its totals. */
export function priceDocument(
  items: LineItemInput[],
  discountType?: string | null,
  discountValue?: number,
  options?: { pricesIncludeTax?: boolean; taxRounding?: TaxRounding },
): { totals: InvoiceTotals; lines: PricedLine[] } {
  const pricesIncludeTax = options?.pricesIncludeTax ?? false;
  const perRate = options?.taxRounding !== "line";

  const lines = items.map((item) => priceLine(item, pricesIncludeTax));
  if (perRate && pricesIncludeTax) takeTaxOutPerRate(items, lines);

  const subtotal = round2(lines.reduce((sum, line) => sum + line.line_total, 0));
  const discountAmount = discountAmountOf(subtotal, discountType, discountValue);
  const sets = discountPerRateSet(
    items.map((item, i) => ({ rates: lineRates(item), net: lines[i].line_total })),
    discountAmount,
  );
  // Without a discount, tax-inclusive lines already carry the tax inside their
  // gross total, and the document's total has to stay that gross total.
  if (perRate && (!pricesIncludeTax || discountAmount !== 0)) {
    shareTaxPerRate(items, lines, sets);
  }

  // A document discount lowers the taxable amount, so the VAT on each rate's
  // share of the discount comes off the tax total (EN 16931 BR-S-08/BR-CO-17).
  let taxTotal = lines.reduce((sum, line) => sum + line.tax_amount, 0);
  for (const set of sets) {
    for (const rate of set.rates) taxTotal -= round2(set.discount * (rate / 100));
  }
  taxTotal = round2(taxTotal);

  const total = round2(subtotal - discountAmount + taxTotal);
  return {
    totals: { subtotal, tax_total: taxTotal, discount_amount: discountAmount, total },
    lines,
  };
}

/** The totals of a document, as priceDocument works them out. */
export function calculateInvoiceTotals(...args: Parameters<typeof priceDocument>): InvoiceTotals {
  return priceDocument(...args).totals;
}

/** One tax of a stored line: a part of its combined tax, or its one tax. */
export interface StoredLineTax {
  tax_id?: string | null;
  /** The tax definition's name, when the line has one. */
  tax_name?: string | null;
  tax_rate: number;
  tax_amount: number;
}

export interface StoredTaxLine {
  line_total: number;
  tax_amount: number;
  tax_rate: number;
  tax_id?: string | null;
  /** The line's taxes; more than one for a combined tax. */
  taxes?: StoredLineTax[] | null;
}

/**
 * The taxes of a stored line: its combined tax's parts, or its one tax. A
 * line without `taxes` (or with none) counts at its own rate, 0 included, as
 * every line did before combined taxes existed.
 */
export function storedLineTaxes(line: StoredTaxLine): StoredLineTax[] {
  if (line.taxes && line.taxes.length > 0) return line.taxes;
  return [{ tax_id: line.tax_id ?? null, tax_rate: line.tax_rate, tax_amount: line.tax_amount }];
}

export interface RateTax {
  rate: number;
  /** Sum of line net amounts at this rate. */
  net: number;
  /** This rate's share of the document discount. */
  discount: number;
  /** VAT at this rate after the discount. */
  tax: number;
}

/**
 * VAT per rate for stored line items, with the document discount taken off
 * each rate's base the same way calculateInvoiceTotals does it. Rates come out
 * in first-seen order. A line with a combined tax counts at each of its rates.
 */
export function taxByRate(lines: StoredTaxLine[], discountAmount: number): RateTax[] {
  const byRate = new Map<number, { net: number; tax: number }>();
  for (const line of lines) {
    for (const tax of storedLineTaxes(line)) {
      const entry = byRate.get(tax.tax_rate) ?? { net: 0, tax: 0 };
      entry.net += line.line_total;
      entry.tax += tax.tax_amount;
      byRate.set(tax.tax_rate, entry);
    }
  }

  const sets = discountPerRateSet(
    lines.map((line) => ({
      rates: storedLineTaxes(line).map((t) => t.tax_rate),
      net: line.line_total,
    })),
    discountAmount,
  );
  const discountByRate = new Map<number, number>();
  const discountTaxByRate = new Map<number, number>();
  for (const set of sets) {
    for (const rate of set.rates) {
      discountByRate.set(rate, (discountByRate.get(rate) ?? 0) + set.discount);
      discountTaxByRate.set(
        rate,
        (discountTaxByRate.get(rate) ?? 0) + round2(set.discount * (rate / 100)),
      );
    }
  }

  return Array.from(byRate.entries()).map(([rate, entry]) => ({
    rate,
    net: round2(entry.net),
    discount: round2(discountByRate.get(rate) ?? 0),
    tax: round2(entry.tax - (discountTaxByRate.get(rate) ?? 0)),
  }));
}

/**
 * The totals of a document from its lines as they are stored, for an issued
 * invoice that gets another line: what was charged on the others stays.
 */
export function storedTotals(
  lines: StoredTaxLine[],
  discountType?: string | null,
  discountValue?: number,
): InvoiceTotals {
  const subtotal = round2(lines.reduce((sum, line) => sum + line.line_total, 0));
  const discountAmount = discountAmountOf(subtotal, discountType, discountValue);
  const taxTotal = round2(
    taxByRate(lines, discountAmount).reduce((sum, rate) => sum + rate.tax, 0),
  );
  const total = round2(subtotal - discountAmount + taxTotal);
  return { subtotal, tax_total: taxTotal, discount_amount: discountAmount, total };
}

export interface TaxSummaryRow {
  /** The tax definition, when the row's lines have one. */
  tax_id: string | null;
  /** The tax definition's name; null for lines taxed without one. */
  name: string | null;
  rate: number;
  /** Tax charged after the document discount. */
  amount: number;
}

/**
 * The tax rows a document's totals show: one per tax, the parts of a
 * combined tax each on their own row, after the document discount. Zero
 * rates are left out. Rates come in first-seen order; a rate whose lines all
 * carry the same tax (or none) is one row, named after the first line's tax,
 * as before combined taxes existed. Two different taxes at the same rate,
 * such as two 1 % local taxes, get a row each, sharing that rate's tax in
 * proportion to their lines' tax.
 */
export function taxSummary(lines: StoredTaxLine[], discountAmount: number): TaxSummaryRow[] {
  const byRate = new Map<
    number,
    { rows: { tax_id: string | null; name: string | null; tax: number }[] }
  >();
  for (const line of lines) {
    for (const tax of storedLineTaxes(line)) {
      const entry = byRate.get(tax.tax_rate) ?? { rows: [] };
      byRate.set(tax.tax_rate, entry);
      const name = tax.tax_name ?? null;
      const tax_id = tax.tax_id ?? null;
      // A tax without a name joins the rate's first row, and so does any tax
      // while that row is the only one and has no name.
      const row = !name
        ? entry.rows[0]
        : (entry.rows.find((r) => r.name === name) ??
          (entry.rows.length === 1 && !entry.rows[0].name ? entry.rows[0] : undefined));
      if (row) row.tax += tax.tax_amount;
      else entry.rows.push({ tax_id, name, tax: tax.tax_amount });
    }
  }

  const afterDiscount = new Map(taxByRate(lines, discountAmount).map((r) => [r.rate, r.tax]));
  const result: TaxSummaryRow[] = [];
  for (const [rate, entry] of byRate) {
    if (rate === 0) continue;
    const total = afterDiscount.get(rate) ?? 0;
    const amounts =
      entry.rows.length === 1
        ? [total]
        : allocateProportionally(
            total,
            entry.rows.map((r) => round2(r.tax)),
          );
    entry.rows.forEach((row, i) => {
      result.push({ tax_id: row.tax_id, name: row.name, rate, amount: amounts[i] });
    });
  }
  return result;
}

/**
 * Splits `amount` across `bases` in proportion, rounded to cents, so the
 * shares add up to `amount` exactly (the rounding residue goes to the largest
 * base). Used for document discounts per VAT rate.
 */
export function allocateProportionally(amount: number, bases: number[]): number[] {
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
