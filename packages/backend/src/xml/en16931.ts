import { round2 } from "../utils/currency";
import { isSepaIban } from "../utils/epc-qr";
import { allocateProportionally } from "../utils/tax-calculator";
import { vatIdOf } from "../utils/tax-name";
import { isWorkedOutPrice } from "../utils/unit-price";
import type { XmlInvoiceData, XmlLineItem } from "./types";

// Shared EN 16931 view of an invoice for the XRechnung (UBL) and
// ZUGFeRD/Factur-X (CII) profiles and the peppol.sh request. It turns the app's
// stored numbers into what the standard expects:
// - credit notes carry positive amounts (the type code 381 says "credit"),
//   while the app stores them negative;
// - item net prices are never negative (BR-27): a negative line becomes a
//   negative quantity at a positive price;
// - VAT categories use the EN 16931 code list (no "AA"; 0 % "S" is "Z");
// - a document discount is split per VAT category so each VAT breakdown's
//   taxable amount is lines minus allowances (BR-S-08 and friends);
// - exempt and reverse-charge categories carry an exemption reason (BR-E-10…).

const VAT_CATEGORIES = new Set(["S", "Z", "E", "AE", "K", "G", "O", "L", "M"]);

export interface En16931Line {
  index: number;
  name: string;
  /** May be negative (a negative line), the price never is. */
  quantity: number;
  unit: string;
  /** With all its decimals, for a provider that works out the line's amount itself. */
  price: number;
  /** As the XML has it, see quantityAndPrice. */
  xmlPrice: number;
  net: number;
  category: string;
  rate: number;
  /** The heading above it and the texts at it (BT-127). */
  note: string | null;
}

export interface En16931VatGroup {
  category: string;
  rate: number;
  /** Sum of the line net amounts in this group. */
  net: number;
  /** Document level allowance on this group (negative means a charge). */
  allowance: number;
  taxable: number;
  tax: number;
  exemptionReason: string | null;
  exemptionCode: string | null;
}

export interface En16931Doc {
  credit: boolean;
  lines: En16931Line[];
  groups: En16931VatGroup[];
  notes: string[];
  lineTotal: number;
  allowanceTotal: number;
  chargeTotal: number;
  taxBasis: number;
  taxTotal: number;
  grandTotal: number;
  /** Already paid (BT-113) and what is left to pay (BT-115). */
  prepaid: number;
  due: number;
  /** VAT IDs as typed; none on an invoice not subject to VAT (BR-O-02). */
  sellerVatId: string | null;
  buyerVatId: string | null;
  /** An intra-community supply (category K): the customer's address is the deliver-to address (BG-15). */
  intraCommunity: boolean;
}

/** EN 16931 VAT category for a line (or a stored breakdown entry). */
export function en16931Category(
  code: string | null | undefined,
  rate: number,
  data: Pick<XmlInvoiceData, "kleinunternehmer" | "franchise_fr">,
): string {
  let c = (code || "").trim().toUpperCase();
  // "AA" (lower rate) is in UNCL 5305 but not in the EN 16931 subset: a
  // German 7 % line is standard rated at 7 %.
  if (c === "AA") c = "S";
  if (!VAT_CATEGORIES.has(c)) c = rate === 0 ? "Z" : "S";
  if (c === "S" && rate === 0) c = "Z";
  // Kleinunternehmer (§ 19 UStG) and the French franchise en base sell VAT
  // exempt; their 0 % lines are category E with an exemption reason.
  if (rate === 0 && (data.kleinunternehmer || data.franchise_fr) && (c === "Z" || c === "E")) {
    c = "E";
  }
  return c;
}

const REASONS_DE: Record<string, [string, string]> = {
  AE: ["VATEX-EU-AE", "Steuerschuldnerschaft des Leistungsempfängers"],
  K: ["VATEX-EU-IC", "Steuerfreie innergemeinschaftliche Lieferung"],
  G: ["VATEX-EU-G", "Steuerfreie Ausfuhrlieferung"],
  O: ["VATEX-EU-O", "Nicht im Inland steuerbare Leistung"],
};
const REASONS_EN: Record<string, [string, string]> = {
  AE: ["VATEX-EU-AE", "Reverse charge"],
  K: ["VATEX-EU-IC", "Intra-community supply"],
  G: ["VATEX-EU-G", "Export outside the EU"],
  O: ["VATEX-EU-O", "Not subject to VAT"],
};

// § 34a UStDV and art. 293 E, II CGI ask for these on the invoice.
const SMALL_BUSINESS_DE = "Umsatzsteuerfrei nach § 19 UStG (Steuerbefreiung für Kleinunternehmer)";
const SMALL_BUSINESS_FR = "TVA non applicable, article 293 B du CGI";
/** That article, or the one of the CIBS that may stand in its place. */
const FRANCHISE_ARTICLE = /293\s*B|L\.?\s*233-3\b/i;

/** A new invoice of a business in France, which has its fixed words in French. */
export const inFrench = (data: Pick<XmlInvoiceData, "supplier" | "before_0_9">): boolean =>
  !data.before_0_9 && (data.supplier.country || "").toUpperCase() === "FR";

/** The sentence a Kleinunternehmer's invoice needs, unless nothing on it is exempt or its notes have it. */
export function smallBusinessNote(data: XmlInvoiceData): string | null {
  if (!data.kleinunternehmer) return null;
  if (data.before_0_9) return "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";
  const exempt = data.items.some(
    (item) => en16931Category(item.tax_category_code, item.tax_rate, data) === "E",
  );
  return exempt && !/§\s*19(?!\d)/.test(data.notes ?? "") ? `${SMALL_BUSINESS_DE}.` : null;
}

/**
 * The sentence of the franchise en base for the paper, unless nothing on it is
 * exempt, or its notes or the name of the tax have it. The XML has it as the
 * reason of the exemption.
 */
export function franchiseNote(data: XmlInvoiceData): string | null {
  if (!data.franchise_fr) return null;
  const exempt = data.items.filter(
    (item) => en16931Category(item.tax_category_code, item.tax_rate, data) === "E",
  );
  const said = [data.notes, ...exempt.map((item) => item.tax_name)];
  return exempt.length > 0 && !said.some((text) => FRANCHISE_ARTICLE.test(text ?? ""))
    ? SMALL_BUSINESS_FR
    : null;
}

const REVERSE_CHARGE_DE = "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).";

/** What an invoice with reverse charge says for the law of the seller's country (§ 14a UStG, art. 242 nonies A). */
export function reverseChargeNote(data: Pick<XmlInvoiceData, "supplier" | "before_0_9">): string {
  if (inFrench(data)) return "Autoliquidation.";
  const german = data.before_0_9 || (data.supplier.country || "").toUpperCase() === "DE";
  return german ? REVERSE_CHARGE_DE : "Reverse charge.";
}

function exemption(
  category: string,
  taxName: string | null | undefined,
  data: XmlInvoiceData,
): { reason: string | null; code: string | null } {
  if (category === "E") {
    const old = data.before_0_9;
    if (data.franchise_fr) {
      return {
        reason: old ? "TVA non applicable, art. 293 B du CGI" : SMALL_BUSINESS_FR,
        code: null,
      };
    }
    if (data.kleinunternehmer) {
      return { reason: old ? "Kleinunternehmer gemäß § 19 UStG" : SMALL_BUSINESS_DE, code: null };
    }
    return {
      reason: taxName?.trim() || (inFrench(data) ? "Exonération de TVA" : "Steuerbefreit"),
      code: null,
    };
  }
  const table = (data.supplier.country || "").toUpperCase() === "DE" ? REASONS_DE : REASONS_EN;
  const hit = table[category];
  return hit ? { code: hit[0], reason: hit[1] } : { reason: null, code: null };
}

/** What an e-invoice says about an item: the heading it stands under, and the texts at it. */
interface ItemTexts {
  heading: string | null;
  texts: string[];
}

/**
 * Where the headings and texts between the items go in an e-invoice, whose
 * lines all have a price. A text belongs to the item above it, or right below a
 * heading to the next one. A heading belongs to every item up to the next
 * heading or subtotal, since it can be all that tells two of them apart. What
 * has no item goes to the document. Subtotals stay out: they can be worked out.
 */
export function lineTexts(data: Pick<XmlInvoiceData, "items" | "between">): {
  items: ItemTexts[];
  document: string[];
} {
  const items: ItemTexts[] = data.items.map(() => ({ heading: null, texts: [] }));
  const document: string[] = [];
  let heading: string | null = null;
  // The heading and the texts right below it, until an item takes them.
  let waiting: string[] | null = null;
  let next = 0;
  const goTo = (end: number) => {
    for (; next < end; next++) {
      items[next] = { heading, texts: waiting?.slice(1) ?? [] };
      waiting = null;
    }
  };
  const endSection = () => {
    document.push(...(waiting ?? []));
    heading = null;
    waiting = null;
  };

  for (const line of data.between ?? []) {
    goTo(line.after);
    if (line.kind !== "text") endSection();
    // Nothing is left of a text that has only characters XML doesn't allow.
    const text = xmlText(line.text).trim();
    if (!text || line.kind === "subtotal") continue;
    if (line.kind === "heading") {
      heading = text;
      waiting = [text];
    } else (waiting ?? items[next - 1]?.texts ?? document).push(text);
  }
  goTo(items.length);
  endSection();
  return { items, document };
}

/** The note of an item (BT-127), of which there is only one. */
export const itemNote = ({ heading, texts }: ItemTexts): string | null =>
  [heading, ...texts].filter(Boolean).join("\n") || null;

export function prepareEn16931(data: XmlInvoiceData): En16931Doc {
  const credit = data.type === "credit_note";
  // The app stores credit notes with negative prices and totals.
  const sign = credit && data.total < 0 ? -1 : 1;

  const limits = decimalLimits(data);
  const texts = lineTexts(data);
  const lines: En16931Line[] = data.items.map((item, i) => {
    const written = quantityAndPrice(item, data.prices_include_tax, limits);
    const price = exactPrice(item, written.quantity);
    const flip = price * sign < 0;
    return {
      index: i + 1,
      name: item.description,
      quantity: flip ? -written.quantity : written.quantity,
      unit: item.unit,
      price: Math.abs(price),
      xmlPrice: Math.abs(written.price),
      net: round2(item.line_total * sign),
      category: en16931Category(item.tax_category_code, item.tax_rate, data),
      rate: item.tax_rate,
      note: itemNote(texts.items[i]),
    };
  });

  // VAT groups by (category, rate), in first-seen order.
  const groups: En16931VatGroup[] = [];
  const lineTax = new Map<En16931VatGroup, number>();
  data.items.forEach((item, i) => {
    const line = lines[i];
    let group = groups.find((g) => g.category === line.category && g.rate === line.rate);
    if (!group) {
      const ex = exemption(line.category, item.tax_name, data);
      group = {
        category: line.category,
        rate: line.rate,
        net: 0,
        allowance: 0,
        taxable: 0,
        tax: 0,
        exemptionReason: ex.reason,
        exemptionCode: ex.code,
      };
      groups.push(group);
    }
    group.net = round2(group.net + line.net);
    lineTax.set(group, (lineTax.get(group) ?? 0) + item.tax_amount * sign);
  });

  // Split the document discount by rate (as the calculator does), then by
  // category within a rate.
  const discount = round2(data.discount_amount * sign);
  const rates = Array.from(new Set(groups.map((g) => g.rate)));
  const rateShares = allocateProportionally(
    discount,
    rates.map((r) => round2(groups.filter((g) => g.rate === r).reduce((s, g) => s + g.net, 0))),
  );
  rates.forEach((rate, i) => {
    const inRate = groups.filter((g) => g.rate === rate);
    const shares = allocateProportionally(
      rateShares[i],
      inRate.map((g) => g.net),
    );
    inRate.forEach((g, j) => {
      g.allowance = shares[j];
      g.taxable = round2(g.net - g.allowance);
      g.tax = round2((lineTax.get(g) ?? 0) - round2(g.allowance * (g.rate / 100)));
    });
  });

  // Keep the XML's VAT total equal to the stored one, which the customer sees:
  // an imported total, or a rate split over two categories, can be a cent or
  // two away. EN 16931 allows each group's VAT to deviate by less than one unit
  // (BR-CO-17); an invoice that is further off gets no e-invoice (vatRoundingIssue).
  // A 0 % group has no VAT at all (BR-Z-09).
  const storedTax = round2(data.tax_total * sign);
  const residue = round2(storedTax - groups.reduce((s, g) => s + g.tax, 0));
  const taxed = groups.filter((g) => g.rate !== 0);
  if (residue !== 0 && Math.abs(residue) <= 0.05 && taxed.length > 0) {
    const target = taxed.reduce((a, b) => (Math.abs(b.tax) > Math.abs(a.tax) ? b : a));
    target.tax = round2(target.tax + residue);
  }

  const lineTotal = round2(lines.reduce((s, l) => s + l.net, 0));
  const allowanceTotal = round2(groups.reduce((s, g) => s + Math.max(g.allowance, 0), 0));
  const chargeTotal = round2(groups.reduce((s, g) => s + Math.max(-g.allowance, 0), 0));
  const taxBasis = round2(lineTotal - allowanceTotal + chargeTotal);
  const taxTotal = round2(groups.reduce((s, g) => s + g.tax, 0));
  const grandTotal = round2(taxBasis + taxTotal);
  const prepaid = data.prepaid_amount ?? 0;

  const notes: string[] = [...texts.document];
  if (data.notes) notes.push(data.notes);
  const smallBusiness = smallBusinessNote(data);
  if (smallBusiness) notes.push(smallBusiness);
  if (groups.some((g) => g.category === "AE")) notes.push(reverseChargeNote(data));

  // An invoice with lines not subject to VAT (category O) carries no VAT
  // identifiers (BR-O-02); the tax number identifies the seller instead.
  const notSubject = groups.some((g) => g.category === "O");

  return {
    credit,
    lines,
    groups,
    notes,
    lineTotal,
    allowanceTotal,
    chargeTotal,
    taxBasis,
    taxTotal,
    grandTotal,
    prepaid,
    due: round2(grandTotal - prepaid),
    sellerVatId: notSubject ? null : data.supplier.tax_id || null,
    buyerVatId: notSubject ? null : data.customer.tax_id || null,
    intraCommunity: groups.some((g) => g.category === "K"),
  };
}

/**
 * The tax IDs in XRechnung and ZUGFeRD. A number of the seller that is no VAT
 * ID stands in for the tax number, as for a business in Türkiye or the United
 * States.
 */
export function taxIds(
  { supplier: s, customer: c }: Pick<XmlInvoiceData, "supplier" | "customer">,
  doc: Pick<En16931Doc, "sellerVatId" | "buyerVatId">,
): { sellerVatId: string | null; sellerTaxNumber: string | null; buyerVatId: string | null } {
  const sellerVatId = vatIdOf(doc.sellerVatId, s.country);
  return {
    sellerVatId,
    sellerTaxNumber: s.tax_number || (sellerVatId ? null : doc.sellerVatId),
    buyerVatId: vatIdOf(doc.buyerVatId, c.country),
  };
}

/** Amounts: two decimals. */
export function amt(n: number): string {
  return round2(n).toFixed(2);
}

/** Rounds to at most `decimals`, half away from zero, without floating-point noise (see round2). */
function roundTo(n: number, decimals: number): number {
  const [digits, exponent] = Math.abs(n).toExponential(14).split("e");
  const rounded = Math.round(Number(`${digits}e${Number(exponent) + decimals}`));
  return (Math.sign(n) * rounded) / 10 ** decimals || 0;
}

/** UBL and CII set no limit for quantities and prices; ten decimals are enough for any line. */
const MAX_DECIMALS = 10;

/** A number with the decimals it has, at least `min` and rounded to `max`; never as 1e-7. */
export function decimal(n: number, min = 0, max = MAX_DECIMALS): string {
  const rounded = roundTo(n, max);
  let decimals = min;
  while (decimals < max && Number(rounded.toFixed(decimals)) !== rounded) decimals++;
  return rounded.toFixed(decimals);
}

/** The most decimals a format takes for a quantity and a unit price. */
export interface DecimalLimits {
  quantity: number;
  price: number;
}

/** France does set one, for UBL and CII alike (BR-FR-DEC-02 and -03, G1.15 and G1.16). */
export function decimalLimits(data: Pick<XmlInvoiceData, "supplier">): DecimalLimits {
  return (data.supplier.country || "").toUpperCase() === "FR"
    ? { quantity: 4, price: 6 }
    : { quantity: MAX_DECIMALS, price: MAX_DECIMALS };
}

/**
 * A line's quantity and unit price as the XML has them. Whoever multiplies the
 * two gets the line's amount (SdI 00423 and PEPPOL-EN16931-R120 allow a cent or
 * two per line, but on 200 lines with prices including tax the cents add up), so
 * the quantity keeps all its decimals and the price those it is shown with, up
 * to six. A price that was worked out (the net price of a gross one, a share of
 * a quote) has four. Where that misses the amount, the price comes from the
 * amount, with as many decimals as it takes.
 */
export function quantityAndPrice(
  item: Pick<XmlLineItem, "quantity" | "unit_price" | "line_total" | "tax_rate">,
  pricesIncludeTax: boolean | undefined,
  max: DecimalLimits,
): { quantity: number; price: number } {
  const quantity = roundTo(item.quantity, max.quantity);
  const shown = roundTo(item.unit_price, isWorkedOutPrice(item, !!pricesIncludeTax) ? 4 : 6);
  if (!quantity || round2(quantity * shown) === round2(item.line_total)) {
    return { quantity, price: shown };
  }
  return { quantity, price: priceOfAmount(quantity, item.line_total, max.price) };
}

/** The price with the fewest decimals that makes a line's amount to the cent. */
function priceOfAmount(quantity: number, amount: number, maxDecimals: number): number {
  const exact = amount / quantity;
  let decimals = 2;
  while (decimals < maxDecimals && round2(quantity * roundTo(exact, decimals)) !== round2(amount)) {
    decimals++;
  }
  return roundTo(exact, decimals);
}

/**
 * The price for a provider that works out the line's amount itself: the stored
 * one, all its decimals, unless that gives another amount than the invoice has.
 */
function exactPrice(
  { unit_price, line_total }: Pick<XmlLineItem, "unit_price" | "line_total">,
  quantity: number,
): number {
  return !quantity || round2(quantity * unit_price) === round2(line_total)
    ? unit_price
    : priceOfAmount(quantity, line_total, MAX_DECIMALS);
}

/** Percent without trailing zeros (19, 7, 0, 5.5). */
export function percent(rate: number): string {
  return decimal(rate, 0, 4);
}

/** A text without the characters that XML doesn't allow, even escaped. */
export function xmlText(s: string): string {
  return s.replace(/[^\P{Cc}\t\n\r]|[\uFFFE\uFFFF]/gu, "");
}

export function esc(s: string | null | undefined): string {
  if (!s) return "";
  return xmlText(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** IBAN without spaces, upper case. */
export function cleanIban(iban: string | null | undefined): string {
  return (iban || "").replace(/\s+/g, "").toUpperCase();
}

/** UNCL4461 payment means: 58 = SEPA credit transfer, 30 = any other credit transfer. */
export function transferCode(iban: string): "58" | "30" {
  return isSepaIban(iban) ? "58" : "30";
}
