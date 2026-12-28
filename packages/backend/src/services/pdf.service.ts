import Mustache from "mustache";
import { getDb } from "../database/connection";
import type { FieldPlace, StoredField } from "../types/custom-field";
import type { Customer } from "../types/customer";
import type {
  InvoiceConsolidation,
  InvoiceConsolidationSource,
  InvoiceWithItems,
  LineTax,
} from "../types/invoice";
import type { QuoteWithItems } from "../types/quote";
import { cashDiscountOn } from "../utils/cash-discount";
import {
  companyAddressText,
  companyBankText,
  countryName,
  customerPlaceLines,
} from "../utils/company-details";
import { formatCurrency, formatQuantity, round2 } from "../utils/currency";
import { formatDateStr } from "../utils/date";
import { buildEpcPayload } from "../utils/epc-qr";
import { escapeHtml, escapeMultiline, inlineAddress, withDocumentCsp } from "../utils/html";
import { isDraftNumber } from "../utils/invoice-number";
import { statusForCustomer } from "../utils/invoice-status";
import { isCounted, type LineKind, subtotalAmounts } from "../utils/line-kinds";
import { localizePaymentTerms } from "../utils/payment-terms";
import { qrToDataUri } from "../utils/qr-code";
import type { TaxSummaryRow } from "../utils/tax-calculator";
import { countryCode } from "../utils/tax-name";
import { formatUnitPrice } from "../utils/unit-price";
import { localizeUnit } from "../utils/units";
import { BUILTIN_TEMPLATES, readTemplateFile } from "./builtin-templates";
import { documentFields, httpUrl, listCustomFields } from "./custom-fields.service";
import { textHtml } from "./document-text";
import {
  type DocumentKind,
  documentFormats,
  documentTexts,
  earlyPaymentOffer,
  type Formats,
  hidesTax,
  isSubtotalText,
} from "./document-words";
import { frenchDetails, printedFrenchNotes } from "./french-notes";
import { correctedInvoice, getConsolidation, getInvoice } from "./invoice.service";
import { creditedAmount } from "./open-amount";
import { listPayments, type Payment, paidAtIssue } from "./payment.service";
import { getQuote, isInvoiceIssued } from "./quote.service";
import { withOptions } from "./quote-options";
import { getAllSettings } from "./settings.service";
import { printedLanguage, templateFor } from "./template.service";

/**
 * A document's tax rows for its template: one per tax (a combined tax's parts
 * each on their own), after the document discount, as getInvoice and getQuote
 * work them out.
 */
function templateTaxSummary(
  rows: TaxSummaryRow[],
  format: (amount: number) => string,
  taxTitle: (name: string | null, rate: number) => string,
): { name: string; label: string; rate: number; formatted_amount: string }[] {
  return rows.map((row) => ({
    name: row.name || `Tax ${row.rate}%`,
    label: taxTitle(row.name, row.rate),
    rate: row.rate,
    formatted_amount: format(row.amount),
  }));
}

/**
 * A line's tax as its document prints it (`tax_label`). A combined tax names
 * each of its taxes with its own rate, "GST 5% + QST 9.975%": Revenu Québec
 * bars the summed rate (14.975%) from the document. On a document with a
 * combined tax, a line with one tax is named too ("GST 5%"), so every line
 * says which tax it carries; elsewhere a line shows its rate, as before.
 *
 * `tax_rate` stays the line's rate, except on a combined line: a template
 * written before `tax_label` prints `{{tax_rate}}%`, so there it gets the
 * label without its last % sign and still never shows the summed rate.
 * `tax_text` is the label for a place without a heading: "VAT 20%".
 */
function lineTax(
  item: { tax_rate: number; taxes?: LineTax[] },
  named: boolean,
  inWords: (label: string, named: boolean, name?: string | null) => string,
): { tax_rate: number | string; tax_label: string; tax_text: string } {
  const taxes = item.taxes ?? [];
  const combined = taxes.length > 1;
  if (!combined && !(named && taxes.length === 1 && taxes[0].tax_name)) {
    const rate = `${item.tax_rate || 0}%`;
    return {
      tax_rate: item.tax_rate,
      tax_label: rate,
      tax_text: inWords(rate, false, taxes[0]?.tax_name),
    };
  }
  const label = taxes
    .map((tax) => (tax.tax_name ? `${tax.tax_name} ${tax.tax_rate}%` : `${tax.tax_rate}%`))
    .join(" + ");
  return {
    tax_rate: combined ? label.slice(0, -1) : item.tax_rate,
    tax_label: label,
    tax_text: inWords(label, true),
  };
}

/** Whether a line has a combined tax, which makes every line of its document name its tax. */
const hasCombinedTax = (item: { taxes?: LineTax[] }) => (item.taxes?.length ?? 0) > 1;

/**
 * Your registration number for each tax the document charges that has one,
 * in the order the document first charges it: a Quebec invoice of $100 or more
 * must show both the GST and the QST number.
 */
function taxRegistrations(
  items: { taxes?: LineTax[] }[],
  labelFor: (name: string) => string,
): { name: string; label: string; number: string }[] {
  const ids = [
    ...new Set(
      items
        .flatMap((item) => item.taxes ?? [])
        .map((tax) => tax.tax_id)
        .filter((id): id is string => !!id),
    ),
  ];
  if (ids.length === 0) return [];
  const rows = getDb()
    .query(
      `SELECT id, name, vendor_tax_id FROM tax_definitions WHERE id IN (${ids.map(() => "?").join(",")})`,
    )
    .all(...ids) as { id: string; name: string; vendor_tax_id: string | null }[];
  const numbers = new Map<string, { name: string; label: string; number: string }>();
  for (const row of rows) {
    const number = row.vendor_tax_id?.trim();
    if (number) numbers.set(row.id, { name: row.name, label: labelFor(row.name), number });
  }
  return ids.flatMap((id) => numbers.get(id) ?? []);
}

function buildWatermarkContext(
  settings: Record<string, string>,
  status: string,
): { enabled: boolean; image: string; status: string } | null {
  const enabled = settings.watermark_enabled === "true" && !!settings.watermark_image;
  if (!enabled) return null;
  return {
    enabled: true,
    image: settings.watermark_image,
    status,
  };
}

/**
 * Build a QR code (as a data URI) pointing at the public share URL, if the
 * tenant has opted into PDF QR codes, configured a public base URL, and the
 * document has been published (has a share token).
 */
function buildQrContext(
  settings: Record<string, string>,
  shareToken: string | null | undefined,
  kind: "invoice" | "quote",
): { url: string; image: string } | null {
  if (settings.pdf_qr_code_enabled !== "true") return null;
  const baseUrl = (settings.public_url || "").trim().replace(/\/$/, "");
  if (!baseUrl || !shareToken) return null;
  const url = `${baseUrl}/public/${kind}/${shareToken}`;
  try {
    return { url, image: qrToDataUri(url) };
  } catch {
    return null;
  }
}

/**
 * What a template needs to call a credit note one. An invoice has none of it,
 * so `{{^document_title}}Invoice{{/document_title}}` works in every template.
 */
function creditNoteContext(
  invoice: { type: string; reference_invoice_id: string | null },
  formatDate: (day: string) => string,
  dated: (date: string) => string,
) {
  if (invoice.type !== "credit_note") return {};
  const corrected = correctedInvoice(invoice.reference_invoice_id);
  const date = corrected?.issue_date ? formatDate(corrected.issue_date) : null;
  return {
    is_credit_note: true,
    document_title: "Credit note",
    // Absent when the note names no invoice, such as an imported one.
    ...(corrected && {
      corrected_invoice: {
        number: corrected.number,
        date,
        dated: date && dated(date),
      },
    }),
  };
}

/**
 * Build an EPC ("GiroCode") QR code for what is open on the invoice, so European
 * banking apps can pre-fill a SEPA transfer from the printed invoice.
 *
 * Returns null whenever the payment could not actually be made this way — the
 * feature is off, no or invalid bank details, a non-euro invoice, nothing left
 * to pay. Printing no code is always better than printing a wrong one.
 *
 * `payload` is the raw EPC text the image encodes; templates normally only use
 * `image`.
 */
function buildEpcQrContext(
  settings: Record<string, string>,
  invoice: { invoice_number: string; currency: string; open_amount: number },
): { image: string; payload: string } | null {
  if (settings.pdf_epc_qr_enabled !== "true") return null;
  const iban = (settings.company_iban || "").trim();
  if (!iban) return null;
  try {
    const payload = buildEpcPayload({
      name: (settings.company_account_holder || settings.company_name || "").trim(),
      iban,
      bic: (settings.company_bic || "").trim() || undefined,
      amount: invoice.open_amount,
      currency: invoice.currency,
      remittance: invoice.invoice_number,
    });
    return { image: qrToDataUri(payload), payload };
  } catch {
    return null;
  }
}

/**
 * The `company` fields after name, email and phone, as documents in `locale`
 * print them. `before` is set on a document from before 0.9.0, which stays as
 * it went out.
 */
function companyContext(settings: Record<string, string>, locale: string, before?: string) {
  // German invoices need the VAT ID or the tax number (§ 14 (4) no. 2 UStG).
  const needsTaxNumber =
    !before && countryCode(settings.company_country) === "DE" && !settings.company_tax_id;
  const address = companyAddressText(settings, locale);
  return {
    address: escapeMultiline(address),
    address_inline: inlineAddress(address),
    tax_id: settings.company_tax_id || "",
    tax_number: settings.company_tax_number || "",
    tax_number_without_vat_id: (needsTaxNumber && settings.company_tax_number) || "",
    logo: settings.company_logo || "",
    bank_details: escapeMultiline(companyBankText(settings, locale)),
  };
}

/** The language of a document and the words it prints in it. */
function documentLanguageContext(
  kind: DocumentKind,
  document: Parameters<typeof printedLanguage>[0],
  customer: Customer | null,
  settings: Record<string, string>,
  currency: string,
  totals: { tax_summary: unknown[]; discount_amount: number },
  taxHidden = false,
) {
  const { locale, localeOverride, hadNoLanguage, before } = printedLanguage(
    document,
    customer?.language,
    settings,
  );
  const texts = documentTexts({
    kind,
    locale,
    currency,
    totals: { taxed: totals.tax_summary.length > 0, discounted: totals.discount_amount !== 0 },
    company: {
      country: settings.company_country,
      postal_code: settings.company_postal_code,
      tax_id: settings.company_tax_id,
      tax_label: settings.tax_label,
    },
    customer: { country: customer?.country, tax_id: customer?.tax_id },
    before,
    taxHidden,
  });
  return { locale, localeOverride, texts, hadNoLanguage, before };
}

/**
 * Custom fields for a template: `custom_fields` lists those to print, and
 * `custom` has every one by its key. Both are always there, or a line without
 * them would print those of its document.
 */
export function fieldPrinter(yes: string, formats: Pick<Formats, "date" | "number">) {
  const keys = new Map<FieldPlace, Record<string, string>>();
  const text = ({ type, value }: StoredField) => {
    if (value === true) return yes;
    if (typeof value === "number") return formats.number(value);
    return type === "date" ? formats.date(String(value)) : String(value);
  };
  return (place: FieldPlace, fields: StoredField[] = []) => {
    const empty =
      keys.get(place) ?? Object.fromEntries(listCustomFields(place).map(({ key }) => [key, ""]));
    keys.set(place, empty);
    return {
      custom_fields: fields
        .filter((field) => field.show)
        .map((field) => ({
          key: field.key,
          label: field.label,
          value: text(field),
          url: field.type === "url" ? httpUrl(String(field.value)) : null,
        })),
      custom: { ...empty, ...Object.fromEntries(fields.map((field) => [field.key, text(field)])) },
    };
  };
}

/** What a line is, for a template. */
const kindFlags = (kind: LineKind) => ({
  is_item: kind === "item",
  is_text: kind === "text",
  is_heading: kind === "heading",
  is_subtotal: kind === "subtotal",
});

/**
 * A line without a quantity and a price. Its tokens for them are empty, so a
 * template that doesn't know the kinds prints its text and leaves the rest of
 * the row blank. There a subtotal has its amount where a line has its total.
 */
const otherLine = (
  kind: Exclude<LineKind, "item">,
  description: string,
  markdown: boolean,
  amount = "",
) => ({
  ...kindFlags(kind),
  description,
  description_html: textHtml(description, markdown),
  quantity: "",
  formatted_quantity: "",
  unit: "",
  unit_price: "",
  formatted_unit_price: "",
  tax_rate: "",
  tax_label: "",
  tax_text: "",
  line_total: "",
  formatted_line_total: amount,
  ...(kind === "subtotal" && { formatted_subtotal: amount }),
});

/**
 * Writes quantities like the amounts, on a document from before 0.9.0 with a
 * built-in template (`before`) as it went out. No other template could ask for
 * them then.
 */
function quantityPrinter(before?: string, numberFormat?: string, localeOverride?: string) {
  return (quantity: number) =>
    before ? String(quantity) : formatQuantity(quantity, numberFormat, localeOverride);
}

/**
 * Writes unit prices with the decimals they have, on a document from before
 * 0.9.0 with the usual ones of its currency, whatever its template is.
 */
function unitPricePrinter(
  currency: string,
  before_0_9: boolean,
  numberFormat?: string,
  localeOverride?: string,
) {
  return (item: Parameters<typeof formatUnitPrice>[0], inclusive: boolean) =>
    before_0_9
      ? formatCurrency(item.unit_price, currency, numberFormat, localeOverride)
      : formatUnitPrice(item, inclusive, currency, numberFormat, localeOverride);
}

/** Prints lines that belong together: a subtotal adds up those above it. */
function linePrinter(
  document: Pick<InvoiceWithItems | QuoteWithItems, "items" | "prices_include_tax" | "markdown">,
  {
    locale,
    texts,
    money,
    unitPrice,
    quantity,
    fields,
    optionLabel = () => "",
    taxHidden = false,
  }: {
    locale: string;
    texts: ReturnType<typeof documentTexts>;
    money: (amount: number) => string;
    unitPrice: (item: Parameters<typeof formatUnitPrice>[0], inclusive: boolean) => string;
    quantity: (quantity: number) => string;
    fields: (line: { id: string }) => ReturnType<ReturnType<typeof fieldPrinter>>;
    /** What an option of a quote is called, "" for every other line. */
    optionLabel?: (line: { id: string }) => string;
    /** The document leaves the tax of its lines to the invoice. */
    taxHidden?: boolean;
  },
) {
  const namesTaxes = document.items.some(hasCombinedTax);
  const markdown = !!document.markdown;
  return (lines: (typeof document.items)[number][]) => {
    const subtotals = subtotalAmounts(lines, (line) => line.line_total);
    return lines.map((line, i) => {
      if (line.kind === "subtotal") {
        const text = isSubtotalText(line.description) ? texts.labels.subtotal : line.description;
        const amount = money(subtotals[i] ?? 0);
        return { ...otherLine("subtotal", text, markdown, amount), ...fields(line) };
      }
      if (line.kind !== "item") {
        return { ...otherLine(line.kind, line.description, markdown), ...fields(line) };
      }
      const option = optionLabel(line);
      return {
        ...kindFlags("item"),
        ...fields(line),
        // A template that doesn't know options says it with the text.
        description: option ? `${line.description} (${option})` : line.description,
        is_optional: !!option,
        is_selected: !!option && isCounted(line),
        option_label: option,
        is_left_out: !isCounted(line),
        description_html: textHtml(line.description, markdown),
        quantity: line.quantity,
        formatted_quantity: quantity(line.quantity),
        unit: localizeUnit(line.unit, locale),
        unit_price: line.unit_price,
        formatted_unit_price: unitPrice(line, !!document.prices_include_tax),
        ...(taxHidden
          ? { tax_rate: "", tax_label: "", tax_text: "" }
          : lineTax(line, namesTaxes, texts.lineTax)),
        line_total: line.line_total,
        formatted_line_total: money(line.line_total),
      };
    });
  };
}

/** The notes. The templates keep their lines, empty ones too. */
function printedNotes(document: Pick<InvoiceWithItems | QuoteWithItems, "notes" | "markdown">) {
  const notes = document.notes?.trim();
  return { notes, notes_html: textHtml(notes ?? "", !!document.markdown) };
}

type PrintedLine = Pick<
  InvoiceConsolidationSource["items"][number],
  "description" | "quantity" | "unit_price"
>;

/**
 * The drafts a merged invoice was made of, as long as its lines are still
 * theirs: the same texts and quantities in the same order, and the prices to
 * the cent. Null once either side has changed. A draft that was merged itself
 * stands for the drafts in it.
 */
function mergedDrafts(
  lines: PrintedLine[],
  consolidation: InvoiceConsolidation | null | undefined,
): InvoiceConsolidationSource[] | null {
  if (!consolidation) return null;
  const drafts = consolidation.sources.flatMap(
    (source) => mergedDrafts(source.items, getConsolidation(source.id)) ?? [source],
  );
  const theirs = drafts.flatMap((draft) => draft.items);
  const unchanged =
    lines.length === theirs.length &&
    lines.every(
      (line, i) =>
        line.description === theirs[i].description &&
        line.quantity === theirs[i].quantity &&
        round2(Math.abs(line.unit_price - theirs[i].unit_price)) <= 0.01,
    );
  return unchanged ? drafts : null;
}

/**
 * A merged invoice's own lines under the heading of the draft they came from.
 * Drafts with the same heading share a group, and one group needs no heading:
 * null then, as for every other invoice.
 */
function linesByDraft<T extends PrintedLine>(
  lines: T[],
  consolidation: InvoiceConsolidation | undefined,
  headingOf: (draft: InvoiceConsolidationSource) => string,
): { heading: string; lines: T[] }[] | null {
  const groups = new Map<string, T[]>();
  let next = 0;
  for (const draft of mergedDrafts(lines, consolidation) ?? []) {
    const own = lines.slice(next, next + draft.items.length);
    next += own.length;
    const heading = headingOf(draft);
    if (own.length > 0) groups.set(heading, [...(groups.get(heading) ?? []), ...own]);
  }
  if (groups.size < 2) return null;
  return [...groups].map(([heading, own]) => ({ heading, lines: own }));
}

/**
 * An invoice as it went out: paid is what was paid by its date, and nothing
 * that came later is on it.
 */
function atIssue(invoice: InvoiceWithItems): InvoiceWithItems & { payments: Payment[] } {
  const paid = paidAtIssue(invoice);
  const settled = paid.amount_paid + (paid.cash_discount_applied || 0);
  const open = Math.max(0, round2(invoice.total - settled));
  let status = invoice.status;
  if (status !== "draft" && status !== "voided") {
    status = settled <= 0 ? "sent" : open > 0 ? "partially_paid" : "paid";
  }
  return { ...invoice, ...paid, status, write_off: null, open_amount: open };
}

export function buildInvoiceContext(invoiceId: string, options: { asIssued?: boolean } = {}) {
  const live = getInvoice(invoiceId);
  if (!live) return null;
  const invoice = options.asIssued ? atIssue(live) : { ...live, payments: listPayments(invoiceId) };

  const settings = getAllSettings();
  const db = getDb();
  const customer = db
    .query("SELECT * FROM customers WHERE id = ?")
    .get(invoice.customer_id) as Customer | null;

  const currency = invoice.currency || settings.currency || "USD";
  const { locale, localeOverride, texts, hadNoLanguage, before } = documentLanguageContext(
    invoice.type === "credit_note" ? "credit_note" : "invoice",
    invoice,
    customer,
    settings,
    currency,
    invoice,
  );
  const dateFormat = settings.date_format || undefined;
  const numberFormat = settings.number_format || undefined;
  const paymentTerms = localizePaymentTerms(invoice.payment_terms, locale);
  const legalNotes = printedFrenchNotes(
    invoice.type,
    frenchDetails(invoiceId),
    !!invoice.discount_offer,
  );

  const amountPaid = invoice.amount_paid || 0;
  const cashDiscountApplied = invoice.cash_discount_applied || 0;
  // A small difference written off is not asked for any more; a bad debt is.
  const smallDifference =
    invoice.write_off?.kind === "small_difference" ? invoice.write_off.amount : 0;
  const balanceDue = Math.max(
    0,
    round2(invoice.total - amountPaid - cashDiscountApplied - smallDifference),
  );
  // What credit notes take off that balance. One for more than was open, such as
  // on a paid invoice, takes off no more: the rest is the customer's credit.
  const credited = options.asIssued ? 0 : Math.min(creditedAmount(invoiceId), balanceDue);
  const status = statusForCustomer(invoice);

  const date = (day: string) => formatDateStr(day, dateFormat, localeOverride);
  const money = (amount: number) => formatCurrency(amount, currency, numberFormat, localeOverride);
  const values = documentFields("invoice", invoiceId);
  const fields = fieldPrinter(texts.yes, documentFormats(currency, settings, localeOverride));
  const printLines = linePrinter(invoice, {
    fields: (line) => fields("line_item", values.lines.get(line.id)),
    locale,
    texts,
    money,
    unitPrice: unitPricePrinter(currency, hadNoLanguage, numberFormat, localeOverride),
    quantity: quantityPrinter(before, numberFormat, localeOverride),
  });
  const items = printLines(invoice.items);
  const noFields = fields("line_item");
  // When the work of a draft was done, else when the draft was made. Its number
  // only when somebody gave it one: a placeholder means nothing to a customer.
  // A late fee came later than the drafts, so it belongs to none of them.
  const lateFees = invoice.items.filter((item) => item.is_late_fee);
  const billed = invoice.items.filter((item) => !item.is_late_fee);
  const groups = linesByDraft(billed, invoice.consolidation, (draft) => {
    const when =
      draft.service_period_start && draft.service_period_end
        ? `${date(draft.service_period_start)} - ${date(draft.service_period_end)}`
        : date(draft.service_date ?? draft.issue_date);
    return isDraftNumber(draft.invoice_number) ? when : `${draft.invoice_number} · ${when}`;
  });
  // The heading goes where the templates print a draft's number. `issue_date`
  // is null rather than left out, or they would print the invoice's.
  const byDraft = groups && {
    name: groups.map((group) => group.heading).join(", "),
    sources: groups.map((group) => {
      const subtotal = round2(group.lines.reduce((sum, item) => sum + item.line_total, 0));
      return {
        invoice_number: group.heading,
        issue_date: null,
        items: printLines(group.lines),
        subtotal,
        formatted_subtotal: money(subtotal),
      };
    }),
    late_fees: printLines(lateFees),
  };
  // The rows of the table in one list, with those headings and subtotals.
  const lines = byDraft
    ? [
        ...byDraft.sources.flatMap((draft) => [
          { ...otherLine("heading", draft.invoice_number, false), ...noFields },
          ...draft.items,
          {
            ...otherLine("subtotal", texts.labels.subtotal, false, draft.formatted_subtotal),
            ...noFields,
          },
        ]),
        ...byDraft.late_fees,
      ]
    : items;

  return {
    // A draft's number is one of the app, so it is in the language of the document.
    invoice_number: isDraftNumber(invoice.invoice_number)
      ? invoice.invoice_number.replace("DRAFT", texts.draft)
      : invoice.invoice_number,
    issue_date: formatDateStr(invoice.issue_date, dateFormat, localeOverride),
    due_date: invoice.due_date ? formatDateStr(invoice.due_date, dateFormat, localeOverride) : null,
    // Date of supply (Leistungsdatum): a single date and/or a period.
    service_date: invoice.service_date
      ? formatDateStr(invoice.service_date, dateFormat, localeOverride)
      : null,
    service_period:
      invoice.service_period_start && invoice.service_period_end
        ? {
            start: formatDateStr(invoice.service_period_start, dateFormat, localeOverride),
            end: formatDateStr(invoice.service_period_end, dateFormat, localeOverride),
            until: texts.until(date(invoice.service_period_end)),
          }
        : null,
    status,
    labels: texts.labels,
    ...creditNoteContext(invoice, date, texts.dated),
    company: {
      name: settings.company_name || "",
      email: settings.company_email || "",
      phone: settings.company_phone || "",
      ...companyContext(settings, locale, before),
    },
    watermark: buildWatermarkContext(settings, status),
    qr: buildQrContext(settings, invoice.share_token, "invoice"),
    // It asks for what is open today, or it isn't there. Nobody pays a voided invoice.
    epc_qr: buildEpcQrContext(settings, {
      invoice_number: invoice.invoice_number,
      currency,
      open_amount:
        live.status !== "voided" && invoice.open_amount === live.open_amount ? live.open_amount : 0,
    }),
    ...fields("document", values.document),
    customer: customer
      ? {
          ...fields("customer", values.customer),
          name: customer.name,
          contact_person: customer.contact_person,
          email: customer.email,
          phone: customer.phone,
          address_line1: customer.address_line1,
          address_line2: customer.address_line2,
          city: customer.city,
          state: customer.state,
          postal_code: customer.postal_code,
          country: customer.country,
          country_name: countryName(customer.country, locale),
          // Left out of a document from before 0.9.0, which keeps the order it had.
          place_lines: before ? null : customerPlaceLines(customer, settings, locale),
          tax_id: customer.tax_id,
        }
      : fields("customer"),
    lines,
    // The two parts of it, for a template from before `lines`.
    items,
    merged_drafts: byDraft,
    // The same for a template from before `late_fees`: it has no place for a
    // fee, so an invoice with one prints as a plain list there.
    consolidated: lateFees.length > 0 ? null : byDraft,
    formatted_subtotal: formatCurrency(invoice.subtotal, currency, numberFormat, localeOverride),
    // Positive document discounts (invoices). Credit notes keep a separate flag
    // so older custom templates that hardcode &minus; do not flip the sign.
    has_discount: invoice.discount_amount > 0,
    has_credit_discount: invoice.discount_amount < 0,
    formatted_discount: formatCurrency(
      Math.abs(invoice.discount_amount),
      currency,
      numberFormat,
      localeOverride,
    ),
    // Net after the document discount — the taxable base VAT is calculated on.
    has_subtotal_after_discount: invoice.discount_amount !== 0,
    formatted_subtotal_after_discount: formatCurrency(
      invoice.subtotal - invoice.discount_amount,
      currency,
      numberFormat,
      localeOverride,
    ),
    tax_summary: templateTaxSummary(invoice.tax_summary, money, texts.taxTitle),
    tax_registrations: taxRegistrations(invoice.items, texts.registration),
    formatted_total: formatCurrency(invoice.total, currency, numberFormat, localeOverride),
    has_payments: amountPaid > 0,
    formatted_amount_paid: formatCurrency(amountPaid, currency, numberFormat, localeOverride),
    // Without the credit notes, for a template that has no row for them: its
    // figures have to add up. The built-in ones print `formatted_open_amount`.
    formatted_balance_due: formatCurrency(balanceDue, currency, numberFormat, localeOverride),
    has_credit_notes_applied: credited > 0,
    formatted_credit_notes_applied: money(credited),
    has_small_difference: smallDifference > 0,
    formatted_small_difference: money(smallDifference),
    has_deductions: amountPaid + cashDiscountApplied + smallDifference + credited > 0,
    formatted_open_amount: money(invoice.open_amount),
    // What the invoice offers for paying early, in one sentence. The word joiner
    // keeps a line from ending inside its date, "2027-" and "01-03".
    early_payment_offer:
      invoice.discount_offer &&
      earlyPaymentOffer(
        invoice,
        invoice.discount_offer,
        locale,
        documentFormats(currency, settings, localeOverride),
      ).replace(/(?<=\d-)(?=\d)/g, "\u2060"),
    // Never true: a template from before `early_payment_offer` has a row here
    // that takes the discount off above an amount due that is still in full.
    has_cash_discount: false,
    cash_discount_value: invoice.cash_discount_value,
    cash_discount_days: invoice.cash_discount_days,
    cash_discount_deadline: null,
    formatted_cash_discount: formatCurrency(
      cashDiscountOn(balanceDue, {
        type: invoice.cash_discount_type,
        value: invoice.cash_discount_value,
        days: invoice.cash_discount_days,
      }),
      currency,
      numberFormat,
      localeOverride,
    ),
    has_cash_discount_applied: cashDiscountApplied > 0,
    formatted_cash_discount_applied: formatCurrency(
      cashDiscountApplied,
      currency,
      numberFormat,
      localeOverride,
    ),
    payments: invoice.payments.map((p) => ({
      payment_date: formatDateStr(p.payment_date, dateFormat, localeOverride),
      method: p.method,
      method_label: texts.method(p.method),
      reference: p.reference,
      formatted_amount: formatCurrency(p.amount, currency, numberFormat, localeOverride),
    })),
    payment_terms: paymentTerms,
    payment_terms_html: textHtml(paymentTerms ?? "", !!invoice.markdown),
    legal_notes: legalNotes.join("\n") || null,
    legal_notes_html: legalNotes.map((note) => textHtml(note, false)).join("<br>"),
    ...printedNotes(invoice),
    currency,
  };
}

function injectPrintStyles(html: string): string {
  // Only inject @page if the template doesn't already define one
  const hasPageRule = /@page\s*\{/.test(html);
  const pageRule = hasPageRule ? "" : "@page { size: A4; margin: 10mm; }";
  const styles = `<style>${pageRule} *, *::before, *::after { box-sizing: border-box; }</style>`;
  if (html.includes("</head>")) {
    return html.replace("</head>", `${styles}</head>`);
  }
  return `${styles}${html}`;
}

function injectDocumentTitle(html: string, title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return html;
  const headEnd = html.search(/<\/head>/i);
  if (headEnd === -1) return html;
  const head = html.slice(0, headEnd);
  if (/<title\b[^>]*>/i.test(head.replace(/<!--[\s\S]*?-->/g, ""))) return html;
  return `${head}<title>${escapeHtml(trimmed)}</title>${html.slice(headEnd)}`;
}

/** A template from before `tax_label` prints a percent sign, which only an item needs. */
const PERCENT = /\{\{\s*tax_rate\s*\}\}\s*%/g;

function renderDocument(
  html: string,
  context: {
    items: { is_item: boolean }[];
    labels: { title: string };
    invoice_number: string;
  },
): string {
  const template = context.items.every((line) => line.is_item)
    ? html
    : html.replace(PERCENT, "{{#is_item}}$&{{/is_item}}");
  const title = [context.labels.title, context.invoice_number].filter(Boolean).join(" ");
  return withDocumentCsp(
    injectPrintStyles(injectDocumentTitle(Mustache.render(template, context), title)),
  );
}

/** The invoice as its template prints it: as it stands today, or `asIssued`. */
export function renderInvoiceHtml(
  invoiceId: string,
  options: { asIssued?: boolean } = {},
): string | null {
  const invoice = getInvoice(invoiceId);
  const context = buildInvoiceContext(invoiceId, options);
  const template = invoice && templateFor(invoice);
  if (!context || !template) return null;

  return renderDocument(template.html_content, context);
}

/**
 * With `optionIds`, as it is with these options, which nobody has accepted yet.
 * With `withoutLink`, for a reader who may not have the quote's public link.
 */
export function buildQuoteContext(
  quoteId: string,
  optionIds?: string[],
  { withoutLink = false }: { withoutLink?: boolean } = {},
) {
  const stored = getQuote(quoteId);
  if (!stored) return null;
  const quote = optionIds ? withOptions(stored, optionIds) : stored;

  const settings = getAllSettings();
  const db = getDb();
  const customer = db
    .query("SELECT * FROM customers WHERE id = ?")
    .get(quote.customer_id) as Customer | null;

  const currency = quote.currency || settings.currency || "USD";
  const isProforma = quote.kind === "proforma";
  // That invoice says where to pay, so nobody pays both.
  const invoiced = isProforma && isInvoiceIssued(quote);
  const taxHidden = isProforma && hidesTax(settings.company_country);
  const { locale, localeOverride, texts, hadNoLanguage, before } = documentLanguageContext(
    quote.kind,
    quote,
    customer,
    settings,
    currency,
    quote,
    taxHidden,
  );
  const dateFormat = settings.date_format || undefined;
  const numberFormat = settings.number_format || undefined;
  const values = documentFields("quote", quoteId);
  const fields = fieldPrinter(texts.yes, documentFormats(currency, settings, localeOverride));
  const isAnswered = ["accepted", "converted"].includes(quote.status);
  const options = new Map(
    quote.items
      .filter((item) => item.is_optional)
      .map((item) => [
        item.id,
        item.is_selected
          ? texts.option_chosen
          : isAnswered
            ? texts.option_not_chosen
            : texts.option,
      ]),
  );
  const lines = linePrinter(quote, {
    fields: (line) => fields("line_item", values.lines.get(line.id)),
    optionLabel: (line) => options.get(line.id) ?? "",
    taxHidden,
    locale,
    texts,
    money: (amount) => formatCurrency(amount, currency, numberFormat, localeOverride),
    unitPrice: unitPricePrinter(currency, hadNoLanguage, numberFormat, localeOverride),
    quantity: quantityPrinter(before, numberFormat, localeOverride),
  })(quote.items);

  return {
    // Use invoice_number so existing templates work for quotes too
    invoice_number: quote.quote_number,
    issue_date: formatDateStr(quote.issue_date, dateFormat, localeOverride),
    due_date: quote.valid_until
      ? formatDateStr(quote.valid_until, dateFormat, localeOverride)
      : null,
    service_date: quote.service_date
      ? formatDateStr(quote.service_date, dateFormat, localeOverride)
      : null,
    service_period:
      quote.service_period_start && quote.service_period_end
        ? {
            start: formatDateStr(quote.service_period_start, dateFormat, localeOverride),
            end: formatDateStr(quote.service_period_end, dateFormat, localeOverride),
            until: texts.until(formatDateStr(quote.service_period_end, dateFormat, localeOverride)),
          }
        : null,
    status: quote.status,
    // A pro forma is one too: a template that doesn't know it would else call it an invoice.
    is_quote: true,
    is_proforma: isProforma,
    labels: texts.labels,
    document_title: isProforma ? texts.labels.title : "Quote",
    company: {
      name: settings.company_name || "",
      email: settings.company_email || "",
      phone: settings.company_phone || "",
      ...companyContext(settings, locale, before),
      ...(invoiced && { bank_details: "" }),
    },
    watermark: buildWatermarkContext(settings, quote.status),
    qr: withoutLink ? null : buildQrContext(settings, quote.share_token, "quote"),
    // Once there is an invoice, that one asks for the money.
    ...(isProforma && {
      // For proformaInOwnTemplate().
      bank_text: invoiced ? "" : companyBankText(settings, locale),
      epc_qr: buildEpcQrContext(settings, {
        invoice_number: quote.quote_number,
        currency,
        open_amount: quote.status === "converted" ? 0 : quote.total,
      }),
    }),
    ...fields("document", values.document),
    customer: customer
      ? {
          ...fields("customer", values.customer),
          name: customer.name,
          contact_person: customer.contact_person,
          email: customer.email,
          phone: customer.phone,
          address_line1: customer.address_line1,
          address_line2: customer.address_line2,
          city: customer.city,
          state: customer.state,
          postal_code: customer.postal_code,
          country: customer.country,
          country_name: countryName(customer.country, locale),
          // Left out of a document from before 0.9.0, which keeps the order it had.
          place_lines: before ? null : customerPlaceLines(customer, settings, locale),
          tax_id: customer.tax_id,
        }
      : fields("customer"),
    lines,
    items: lines,
    formatted_subtotal: formatCurrency(quote.subtotal, currency, numberFormat, localeOverride),
    has_discount: quote.discount_amount > 0,
    formatted_discount: formatCurrency(
      quote.discount_amount,
      currency,
      numberFormat,
      localeOverride,
    ),
    has_subtotal_after_discount: quote.discount_amount !== 0,
    formatted_subtotal_after_discount: formatCurrency(
      quote.subtotal - quote.discount_amount,
      currency,
      numberFormat,
      localeOverride,
    ),
    tax_summary: taxHidden
      ? []
      : templateTaxSummary(
          quote.tax_summary,
          (amount) => formatCurrency(amount, currency, numberFormat, localeOverride),
          texts.taxTitle,
        ),
    tax_registrations: taxRegistrations(quote.items.filter(isCounted), texts.registration),
    formatted_total: formatCurrency(quote.total, currency, numberFormat, localeOverride),
    with_all_options:
      quote.total_with_options === null
        ? null
        : texts.withAllOptions(
            formatCurrency(quote.total_with_options, currency, numberFormat, localeOverride),
          ),
    ...printedNotes(quote),
    currency,
  };
}

export function renderQuoteHtml(
  quoteId: string,
  optionIds?: string[],
  options?: { withoutLink?: boolean },
): string | null {
  const quote = getQuote(quoteId);
  const context = buildQuoteContext(quoteId, optionIds, options);
  const template = quote && templateFor(quote);
  if (!context || !template) return null;
  const html = template.html_content;
  if (!context.is_proforma || html.includes("not_an_invoice")) return renderDocument(html, context);
  // With a title of its own, such as "Invoice", it would call the pro forma that.
  if (!/document_title|labels\.title/.test(html)) {
    const { file } = BUILTIN_TEMPLATES.find(({ isDefault }) => isDefault)!;
    return renderDocument(readTemplateFile(file), context);
  }
  return renderDocument(...proformaInOwnTemplate(html, context));
}

/**
 * A pro forma invoice in a template that doesn't know them: what it has to say
 * goes in front of the notes, or to the end where the template prints none. So
 * does where to pay, when the template prints no bank details.
 */
function proformaInOwnTemplate(
  html: string,
  context: NonNullable<ReturnType<typeof buildQuoteContext>>,
): Parameters<typeof renderDocument> {
  const { not_an_invoice, tax_on_invoice, bank_details, colon } = context.labels;
  const bank =
    context.bank_text &&
    !html.includes("bank_details") &&
    `\n${bank_details}${colon}\n${context.bank_text}`;
  const said = [not_an_invoice, tax_on_invoice, bank].filter(Boolean).join("\n");
  // Such a template may write the % sign itself, behind a rate that isn't there.
  let template = context.labels.tax ? html : html.replace(/\{\{\s*tax_rate\s*\}\}\s*%/g, "");
  if (!/\{\{[{&]?\s*notes(_html)?\s*\}?\}\}/.test(template)) {
    const text =
      '<div style="margin-top: 6mm; font-size: 9pt; white-space: pre-line">{{{proforma_html}}}</div>';
    template = /<\/body>/i.test(template)
      ? template.replace(/<\/body>/i, `${text}</body>`)
      : template + text;
  }
  const said_html = textHtml(said, false);
  return [
    template,
    {
      ...context,
      proforma_html: said_html,
      notes: context.notes ? `${said}\n\n${context.notes}` : said,
      notes_html: context.notes ? `${said_html}<br><br>${context.notes_html}` : said_html,
    } as typeof context,
  ];
}
