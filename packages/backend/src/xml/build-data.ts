import { getDb } from "../database/connection";
import { discountOffer } from "../services/discount-offer";
import { plainText, usesMarkdown } from "../services/document-text";
import { documentFormats, documentLanguage, earlyPaymentOffer } from "../services/document-words";
import { getBaseCurrency } from "../services/exchange-rate.service";
import { frenchDetails } from "../services/french-notes";
import { correctedInvoice } from "../services/invoice.service";
import { paidAtIssue } from "../services/payment.service";
import { getAllSettings } from "../services/settings.service";
import { printedLanguage } from "../services/template.service";
import type { Invoice } from "../types/invoice";
import { companyBankText } from "../utils/company-details";
import { countryCode } from "../utils/country";
import { round2 } from "../utils/currency";
import { electronicAddress, isEasCode } from "../utils/electronic-address";
import { isItem, subtotalAmounts } from "../utils/line-kinds";
import { localizePaymentTerms } from "../utils/payment-terms";
import { taxByRate } from "../utils/tax-calculator";
import type { XmlInvoiceData, XmlLineItem, XmlOtherLine, XmlTaxBreakdown } from "./types";

export function buildXmlInvoiceData(invoiceId: string): XmlInvoiceData {
  const db = getDb();
  const settings = getAllSettings();

  const invoice = db
    .query(`
    SELECT i.*, c.name as customer_name, c.email as customer_email, c.phone as customer_phone,
           c.address_line1, c.address_line2, c.city, c.state, c.postal_code, c.country,
           c.tax_id as customer_tax_id, c.tax_number as customer_tax_number,
           c.einvoice_format as customer_einvoice_format, c.leitweg_id as customer_leitweg_id,
           c.einvoice_receiver_id as customer_einvoice_receiver_id,
           c.einvoice_receiver_scheme as customer_einvoice_receiver_scheme,
           c.siren as customer_siren, c.siret as customer_siret, c.language as customer_language
    FROM invoices i
    LEFT JOIN customers c ON i.customer_id = c.id
    WHERE i.id = ?
  `)
    .get(invoiceId) as Record<string, unknown>;

  if (!invoice) throw new Error("Invoice not found");

  const rawItems = db
    .query(`
    SELECT ii.*, td.category_code, td.name as tax_name
    FROM invoice_items ii
    LEFT JOIN tax_definitions td ON ii.tax_id = td.id
    WHERE ii.invoice_id = ?
    ORDER BY ii.sort_order
  `)
    .all(invoiceId) as any[];
  const taxCounts = new Map(
    (
      db
        .query(
          `SELECT x.invoice_item_id AS id, COUNT(*) AS n FROM invoice_item_taxes x
           JOIN invoice_items ii ON ii.id = x.invoice_item_id
           WHERE ii.invoice_id = ? GROUP BY x.invoice_item_id`,
        )
        .all(invoiceId) as { id: string; n: number }[]
    ).map((row) => [row.id, row.n]),
  );

  const markdown = usesMarkdown(invoice as unknown as Invoice);

  // Before the VAT is grouped: a line that is no item has no rate.
  const items: XmlLineItem[] = rawItems.filter(isItem).map((it: any) => ({
    id: it.id,
    description: plainText(it.description, markdown),
    quantity: it.quantity,
    unit_price: it.unit_price,
    unit: it.unit || "piece",
    line_total: it.line_total,
    tax_rate: it.tax_rate || 0,
    tax_amount: it.tax_amount || 0,
    tax_category_code: it.category_code || defaultCategoryForRate(it.tax_rate || 0),
    tax_name: it.tax_name || null,
    ...((taxCounts.get(it.id) ?? 0) > 1 ? { tax_count: taxCounts.get(it.id) } : {}),
  }));

  const subtotals = subtotalAmounts(rawItems, (it) => it.line_total);
  const between: XmlOtherLine[] = [];
  let above = 0;
  rawItems.forEach((it, i) => {
    if (isItem(it)) above++;
    else {
      const amount = subtotals[i];
      between.push({
        kind: it.kind,
        text: plainText(it.description, markdown),
        after: above,
        ...(amount !== null && { amount }),
      });
    }
  });

  // Build tax breakdown from invoice_taxes if available, otherwise aggregate from items.
  let tax_breakdown: XmlTaxBreakdown[];
  const auditTaxes = db
    .query("SELECT * FROM invoice_taxes WHERE invoice_id = ?")
    .all(invoiceId) as any[];

  if (auditTaxes.length > 0) {
    tax_breakdown = auditTaxes.map((t: any) => ({
      tax_name: t.tax_name,
      tax_rate: t.tax_rate,
      category_code: t.category_code || defaultCategoryForRate(t.tax_rate),
      taxable_amount: t.taxable_amount,
      tax_amount: t.tax_amount,
    }));
  } else {
    // Fallback: aggregate from items by rate, with the document discount taken
    // off each rate's taxable amount and VAT (as the calculator does).
    const codeByRate = new Map<number, string>();
    for (const item of items) {
      if (!codeByRate.has(item.tax_rate)) codeByRate.set(item.tax_rate, item.tax_category_code);
    }
    tax_breakdown = taxByRate(items, Number(invoice.discount_amount) || 0).map((r) => ({
      tax_name: `Tax ${r.rate}%`,
      tax_rate: r.rate,
      category_code: codeByRate.get(r.rate) || defaultCategoryForRate(r.rate),
      taxable_amount: round2(r.net - r.discount),
      tax_amount: r.tax,
    }));
  }

  // Kleinunternehmer (§ 19 UStG) → no VAT, categories come out as exempt.
  const kleinunternehmer = settings.einvoice_kleinunternehmer === "true";
  // Franchise en base de TVA (art. 293 B CGI) → zero VAT with exemption reason.
  const franchiseFr = settings.einvoice_franchise_fr === "true";
  // France network enabled → drive FR-specific validation.
  const franceEnabled = settings.france_enabled === "true";

  // Of Settings → PEPPOL, which shows while PEPPOL is on. The older pair can
  // still be set over the API. A scheme and an ID only count together.
  const sender =
    settings.peppol_enabled === "true"
      ? electronicAddress(settings.peppol_sender_scheme, settings.peppol_sender_id)
      : null;
  const seller = sender?.scheme
    ? sender
    : electronicAddress(settings.company_peppol_scheme, settings.company_peppol_id);
  const receiver = electronicAddress(
    invoice.customer_einvoice_receiver_scheme as string | null,
    invoice.customer_einvoice_receiver_id as string | null,
    invoice.country as string | null,
  );
  const { locale, localeOverride, hadNoLanguage } = printedLanguage(
    invoice as unknown as Invoice,
    invoice.customer_language as string | null,
    settings,
  );
  // The e-invoice's own PDF was German for everybody before 0.9.0.
  const language = hadNoLanguage ? "de" : documentLanguage(locale);

  const currency = (invoice.currency as string) || "EUR";
  const offering = invoice as unknown as Invoice & Parameters<typeof discountOffer>[0];
  const offer = discountOffer(offering);
  const early_payment = offer && {
    text: earlyPaymentOffer(
      offering,
      offer,
      locale,
      documentFormats(currency, settings, localeOverride, documentLanguage(locale)),
    ),
    days: offering.cash_discount_days,
    until: offer.until,
    percentage: offering.cash_discount_type === "amount" ? null : offering.cash_discount_value,
    full_amount: offer.full_amount,
    reduced_amount: offer.reduced_amount,
  };
  const terms = [
    plainText(localizePaymentTerms(invoice.payment_terms as string | null, locale) ?? "", markdown),
    early_payment?.text,
  ].filter(Boolean);

  const needsEuroVat =
    currency !== "EUR" && !hadNoLanguage && settings.company_country?.toUpperCase() === "FR";

  return {
    invoice_number: String(invoice.invoice_number),
    issue_date: String(invoice.issue_date),
    due_date: invoice.due_date ? String(invoice.due_date) : null,
    service_date: invoice.service_date ? String(invoice.service_date) : null,
    service_period:
      invoice.service_period_start && invoice.service_period_end
        ? {
            start: String(invoice.service_period_start),
            end: String(invoice.service_period_end),
          }
        : null,
    currency,
    language,
    // Explicit invoice or customer locale overrides number_format; when neither
    // is set, leave locale null unless settings.number_format is absent.
    locale: localeOverride ?? (!settings.number_format && settings.locale ? settings.locale : null),
    number_format: settings.number_format || null,
    date_format: settings.date_format || null,
    type: (invoice.type as "invoice" | "credit_note") || "invoice",
    notes: plainText((invoice.notes as string) || "", markdown) || null,
    // In the invoice's language, chosen as for the PDF.
    payment_terms: terms.join("\n") || null,
    early_payment,
    subtotal: Number(invoice.subtotal) || 0,
    tax_total: Number(invoice.tax_total) || 0,
    discount_amount: Number(invoice.discount_amount) || 0,
    total: Number(invoice.total) || 0,
    prices_include_tax: !!invoice.prices_include_tax,
    before_0_9: hadNoLanguage,
    prepaid_amount: prepaidAmount(invoice),
    kleinunternehmer,
    franchise_fr: franchiseFr,
    french: frenchDetails(invoiceId),
    ...(needsEuroVat && { euro_rate: euroRate(invoice) }),
    france_enabled: franceEnabled,
    supplier: {
      name: settings.company_name || "",
      email: settings.company_email || null,
      phone: settings.company_phone || null,
      address: settings.company_address || null,
      street: settings.company_street || null,
      city: settings.company_city || null,
      postal_code: settings.company_postal_code || null,
      country: isoCountry(settings.company_country),
      tax_id: settings.company_tax_id?.trim() || null,
      tax_number: settings.company_tax_number?.trim() || null,
      tax_label: settings.tax_label || null,
      // Only the e-invoice's own PDF prints it.
      bank_details: companyBankText(settings, language) || null,
      iban: settings.company_iban || null,
      bic: settings.company_bic || null,
      account_holder: settings.company_account_holder || null,
      peppol_endpoint_id: seller?.id ?? null,
      // With a scheme that isn't one the validators refuse the document (BR-CL-25).
      peppol_scheme_id: seller?.scheme && isEasCode(seller.scheme) ? seller.scheme : null,
      siren: settings.france_sender_siren?.replace(/\s/g, "") || null,
    },
    customer: {
      name: (invoice.customer_name as string) || "",
      email: (invoice.customer_email as string) || null,
      phone: (invoice.customer_phone as string) || null,
      address_line1: (invoice.address_line1 as string) || null,
      address_line2: (invoice.address_line2 as string) || null,
      city: (invoice.city as string) || null,
      state: (invoice.state as string) || null,
      postal_code: (invoice.postal_code as string) || null,
      country: isoCountry(invoice.country as string | null),
      tax_id: (invoice.customer_tax_id as string | null)?.trim() || null,
      tax_number: (invoice.customer_tax_number as string) || null,
      einvoice_format: (invoice.customer_einvoice_format as string) || null,
      leitweg_id: (invoice.customer_leitweg_id as string | null)?.trim() || null,
      einvoice_receiver_id: receiver?.id ?? null,
      einvoice_receiver_scheme: receiver?.scheme ?? null,
      siren: (invoice.customer_siren as string) || null,
      siret: (invoice.customer_siret as string) || null,
    },
    // BT-25/BT-26
    preceding_invoice: correctedInvoice(invoice.reference_invoice_id as string | null),
    items,
    ...(between.length > 0 && { between }),
    tax_breakdown,
  };
}

/** A stored country as the formats want it (BR-CL-14): "UK" is GB, "EL" is GR. */
const isoCountry = (country: string | null | undefined): string | null =>
  countryCode(country ?? "") ?? (country?.trim().toUpperCase() || null);

/** The rate an invoice in another currency was issued with. A rate of 1 means that nobody gave it one. */
function euroRate(invoice: Record<string, unknown>): number | null {
  const rate = Number(invoice.exchange_rate);
  return getBaseCurrency() === "EUR" && rate > 0 && rate !== 1 ? rate : null;
}

/** What the customer had paid when the invoice was issued (BT-113). */
function prepaidAmount(invoice: Record<string, unknown>): number {
  if (invoice.type === "credit_note") return 0;
  const { amount_paid, cash_discount_applied } = paidAtIssue(invoice as unknown as Invoice);
  return round2(amount_paid + (cash_discount_applied || 0));
}

/** EN 16931 VAT category by rate (German 7 % is standard rated, "S"). */
function defaultCategoryForRate(rate: number): string {
  if (rate === 0) return "Z";
  return "S";
}
