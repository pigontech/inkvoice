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

type RoundingMode = "line" | "total";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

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
function rateSetKey(rates: number[]): string {
  return rates.length === 1 ? String(rates[0]) : [...rates].sort((a, b) => a - b).join("+");
}

export function calculateInvoiceTotals(
  items: LineItemInput[],
  discountType?: string | null,
  discountValue?: number,
  options?: { roundingMode?: RoundingMode; pricesIncludeTax?: boolean },
): InvoiceTotals {
  const roundingMode = options?.roundingMode ?? "line";
  const pricesIncludeTax = options?.pricesIncludeTax ?? false;

  let subtotal = 0;
  let taxTotal = 0;
  // Net amount per set of rates (one rate for a line with one tax), in
  // first-seen order, so a document discount can be taken off each rate's
  // taxable amount.
  const netByRates = new Map<string, { rates: number[]; net: number }>();

  for (const item of items) {
    const rates = lineRates(item);
    const calc = priceLine(item, pricesIncludeTax);
    subtotal += calc.line_total;
    if (roundingMode === "line") {
      taxTotal += calc.tax_amount;
    } else if (pricesIncludeTax) {
      // Accumulate unrounded for "total" rounding mode
      const gross = round2(item.quantity * item.unit_price);
      const rate = rates.reduce((sum, r) => sum + r, 0) / 100;
      const net = gross / (1 + rate);
      taxTotal += gross - net;
    } else {
      // Accumulate unrounded
      const lineTotal = item.quantity * item.unit_price;
      for (const rate of rates) taxTotal += lineTotal * (rate / 100);
    }
    const key = rateSetKey(rates);
    const entry = netByRates.get(key) ?? { rates, net: 0 };
    entry.net += calc.line_total;
    netByRates.set(key, entry);
  }

  subtotal = round2(subtotal);

  let discountAmount = 0;
  if (discountType === "percentage" && discountValue) {
    discountAmount = round2(subtotal * (Math.min(discountValue, 100) / 100));
  } else if (discountType === "amount" && discountValue) {
    // Capped at the size of the subtotal and signed like it, so a credit note
    // (negative lines) reverses a fixed discount instead of taking it again.
    const capped = Math.min(Math.abs(discountValue), Math.abs(subtotal));
    discountAmount = round2(subtotal < 0 ? -capped : capped);
  }

  // A document discount lowers the taxable amount, so the VAT on each rate's
  // share of the discount comes off the tax total (EN 16931 BR-S-08/BR-CO-17).
  // A line with a combined tax gives its share to each of its rates.
  if (discountAmount !== 0) {
    const sets = Array.from(netByRates.values());
    const shares = allocateProportionally(
      discountAmount,
      sets.map((set) => round2(set.net)),
    );
    sets.forEach((set, i) => {
      for (const rate of set.rates) {
        const discountTax = shares[i] * (rate / 100);
        taxTotal -= roundingMode === "line" ? round2(discountTax) : discountTax;
      }
    });
  }
  taxTotal = round2(taxTotal);

  const total = round2(subtotal - discountAmount + taxTotal);

  return { subtotal, tax_total: taxTotal, discount_amount: discountAmount, total };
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
  const netByRates = new Map<string, { rates: number[]; net: number }>();
  for (const line of lines) {
    const taxes = storedLineTaxes(line);
    for (const tax of taxes) {
      const entry = byRate.get(tax.tax_rate) ?? { net: 0, tax: 0 };
      entry.net += line.line_total;
      entry.tax += tax.tax_amount;
      byRate.set(tax.tax_rate, entry);
    }
    const rates = taxes.map((t) => t.tax_rate);
    const key = rateSetKey(rates);
    const set = netByRates.get(key) ?? { rates, net: 0 };
    set.net += line.line_total;
    netByRates.set(key, set);
  }

  const sets = Array.from(netByRates.values());
  const shares = allocateProportionally(
    discountAmount,
    sets.map((set) => round2(set.net)),
  );
  const discountByRate = new Map<number, number>();
  const discountTaxByRate = new Map<number, number>();
  sets.forEach((set, i) => {
    for (const rate of set.rates) {
      discountByRate.set(rate, (discountByRate.get(rate) ?? 0) + shares[i]);
      discountTaxByRate.set(
        rate,
        (discountTaxByRate.get(rate) ?? 0) + round2(shares[i] * (rate / 100)),
      );
    }
  });

  return Array.from(byRate.entries()).map(([rate, entry]) => ({
    rate,
    net: round2(entry.net),
    discount: round2(discountByRate.get(rate) ?? 0),
    tax: round2(entry.tax - (discountTaxByRate.get(rate) ?? 0)),
  }));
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
