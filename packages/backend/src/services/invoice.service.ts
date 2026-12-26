import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { PaginatedResponse } from "../types/common";
import type { CustomFieldValues, FieldValue } from "../types/custom-field";
import type {
  Invoice,
  InvoiceConsolidation,
  InvoiceConsolidationSource,
  InvoiceItem,
  InvoiceStatus,
  InvoiceWithItems,
  OperationKind,
  WithWriteOff,
} from "../types/invoice";
import { round2 } from "../utils/currency";
import { moveWithIssueDate, todayIso } from "../utils/date";
import { invoiceRecipients } from "../utils/email-address";
import { HttpError } from "../utils/http-error";
import {
  generateCreditNoteNumber,
  generateDraftNumber,
  generateInvoiceNumber,
  isDraftNumber,
} from "../utils/invoice-number";
import { isItem, type LineKind, storableLines } from "../utils/line-kinds";
import { refuseCash } from "../utils/payment-methods";
import { foundIn, searchPattern } from "../utils/search-text";
import {
  grossUnitPrice,
  type InvoiceTotals,
  netUnitPrice,
  priceDocument,
  type TaxRounding,
} from "../utils/tax-calculator";
import { logActivity } from "./activity.service";
import { refuseOverCredit } from "./credit-note-limit";
import { refundableAmount, refundFor } from "./credit-note-refund";
import {
  fieldMatches,
  fieldsFromCustomer,
  keptLineFields,
  replaceFields,
  storeFields,
  withCustomFields,
} from "./custom-fields.service";
import { discountOffer, storeDiscountOffer } from "./discount-offer";
import { usesMarkdown } from "./document-text";
import { subtotalText } from "./document-words";
import { maybeAutoTransmit } from "./einvoice-transport.service";
import { newDocumentCurrency, resolveExchangeRate } from "./exchange-rate.service";
import { storeFrenchNotes } from "./french-notes";
import { mergeAttachments, removeInvoiceAttachments } from "./invoice-attachment.service";
import { BY_SYSTEM, invoicesPaid, type PaidBy } from "./invoice-paid";
import { applyLateFees } from "./late-fee.service";
import { copyLineTaxes, documentTaxSummary, insertLineTaxes, withLineTaxes } from "./line-taxes";
import { handOverToMerged, keptFromDrafts, mergedInto } from "./merged-drafts";
import { OPEN_AMOUNT, openAmount, openAmounts } from "./open-amount";
import { dispatchEvent } from "./outgoing-webhooks.service";
import {
  NO_DISPUTE,
  NO_WRITE_OFF,
  type Payment,
  recalculateInvoicePayments,
  recordPayment as recordPaymentService,
} from "./payment.service";
import { openedByPortalLink } from "./portal.service";
import { isRepeated } from "./recurring.service";
import { getAllSettings, getSetting } from "./settings.service";
import {
  getTagsForItem,
  getTagsForItems,
  removeItemTags,
  setItemTags,
  tagFilter,
} from "./tag.service";
import { type ResolvedLineTax, resolveLineTax } from "./tax.service";

interface InvoiceFilterParams {
  status?: string;
  customer_id?: string;
  from?: string;
  to?: string;
  search?: string;
  type?: string;
  /** Comma-separated tag names; matches invoices carrying ANY of them. */
  tags?: string;
  /** ISO timestamp; returns only rows changed at/after it (integration polling). */
  updated_since?: string;
  /** Only the invoices marked as disputed. */
  disputed?: boolean;
}

/** The value each column of the list can be sorted by. */
const SORT_VALUE = {
  invoice_number: "i.invoice_number",
  customer_name: "c.name",
  issue_date: "i.issue_date",
  due_date: "i.due_date",
  // Totals in different currencies are compared in your own.
  total: "i.total * COALESCE(NULLIF(i.exchange_rate, 0), 1)",
  status: "i.status",
};

export type InvoiceSort = keyof typeof SORT_VALUE;
export const INVOICE_SORTS = Object.keys(SORT_VALUE) as InvoiceSort[];

// Follows the alphabet and puts INV-9 before INV-10. SQLite can do neither.
const sortCollator = new Intl.Collator("en", { numeric: true });

interface InvoiceListParams extends InvoiceFilterParams {
  page: number;
  limit: number;
  /** Left out, the newest comes first. */
  sort?: InvoiceSort;
  order?: "asc" | "desc";
}

interface CreateInvoiceData {
  customer_id: string;
  issue_date: string;
  due_date?: string | null;
  service_date?: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  invoice_number?: string;
  type?: "invoice" | "credit_note";
  reference_invoice_id?: string | null;
  notes?: string | null;
  payment_terms?: string | null;
  currency?: string;
  exchange_rate?: number;
  discount_type?: string | null;
  discount_value?: number;
  cash_discount_type?: string | null;
  cash_discount_value?: number | null;
  cash_discount_days?: number | null;
  locale?: string | null;
  template_id?: string | null;
  /** The customer's addresses this invoice goes to, as a list; null means the main one. */
  email_to?: string | null;
  /**
   * Unit prices are gross: the tax is taken out of them. Lines are stored net.
   * The number is what a stored document has: 1 with the net prices of its lines.
   */
  prices_include_tax?: boolean | 0 | 1;
  /** "rate" unless the invoice has to match one that was rounded per line. */
  tax_rounding?: TaxRounding;
  tags?: string[];
  /**
   * Values of custom fields by key, checked already. Left out, a new document
   * takes over what its customer has, and an update keeps the stored ones.
   */
  custom_fields?: Record<string, FieldValue>;
  /** Only for a business in France; left out, a new invoice goes by the settings and an update keeps it. */
  operation_kind?: OperationKind | null;
  items: {
    /** An item unless it says otherwise (see `storableLines`). */
    kind?: LineKind;
    product_id?: string | null;
    description: string;
    quantity: number;
    unit_price: number;
    unit?: string;
    /** A tax definition; a combined tax gives the line each of its taxes. */
    tax_id?: string | null;
    tax_rate?: number;
    /**
     * The rates of a combined tax's parts, as GET returns them in `taxes`, so
     * an edit keeps them (as `tax_rate` keeps a single tax's rate).
     */
    taxes?: { tax_id?: string | null; tax_rate?: number | null }[] | null;
    sort_order?: number;
    /** Left out on an update, the line keeps those of the stored line with its text. */
    custom_fields?: Record<string, FieldValue>;
  }[];
}

function buildInvoiceFilters(params: InvoiceFilterParams): {
  where: string;
  queryParams: string[];
} {
  const conditions: string[] = ["i.deleted_at IS NULL"];
  const queryParams: string[] = [];

  // Default to invoices only, unless type=all or type=credit_note
  if (params.type && params.type !== "all") {
    conditions.push("i.type = ?");
    queryParams.push(params.type);
  } else if (!params.type) {
    conditions.push("i.type = 'invoice'");
  }
  if (params.status) {
    conditions.push("i.status = ?");
    queryParams.push(params.status);
  }
  if (params.disputed) conditions.push("i.disputed_at IS NOT NULL");
  if (params.customer_id) {
    conditions.push("i.customer_id = ?");
    queryParams.push(params.customer_id);
  }
  if (params.from) {
    conditions.push("i.issue_date >= ?");
    queryParams.push(params.from);
  }
  if (params.to) {
    conditions.push("i.issue_date <= ?");
    queryParams.push(params.to);
  }
  const pattern = searchPattern(params.search);
  if (pattern) {
    // Match the customer name too, so searching "Acme" surfaces Acme's
    // invoices. Each name is looked at once, not again for every invoice.
    conditions.push(
      `(${foundIn("i.invoice_number")} OR i.customer_id IN (SELECT id FROM customers WHERE ${foundIn("name")}) OR ${fieldMatches("i.custom_values")}
        OR i.id IN (SELECT l.invoice_id FROM invoice_items l
                    WHERE l.custom_values IS NOT NULL AND ${fieldMatches("l.custom_values")}))`,
    );
    queryParams.push(...Array(4).fill(pattern));
  }
  if (params.updated_since) {
    conditions.push("i.updated_at >= ?");
    queryParams.push(params.updated_since);
  }
  const tagged = tagFilter("invoice", "i.id", params.tags);
  if (tagged) {
    conditions.push(tagged.sql);
    queryParams.push(...tagged.params);
  }

  return { where: `WHERE ${conditions.join(" AND ")}`, queryParams };
}

/** The latest PEPPOL transmission state of each invoice that has one. */
export function getLatestPeppolStatuses(invoiceIds: string[]): Map<string, string> {
  if (invoiceIds.length === 0) return new Map();
  const placeholders = invoiceIds.map(() => "?").join(",");
  const rows = getDb()
    .query(
      `SELECT t.invoice_id, t.status FROM einvoice_transmissions t
       JOIN (
         SELECT invoice_id, MAX(created_at) as m
         FROM einvoice_transmissions GROUP BY invoice_id
       ) latest ON latest.invoice_id = t.invoice_id AND latest.m = t.created_at
       WHERE t.invoice_id IN (${placeholders})`,
    )
    .all(...invoiceIds) as { invoice_id: string; status: string }[];
  return new Map(rows.map((r) => [r.invoice_id, r.status]));
}

/**
 * Sent and partially paid invoices past their due date become overdue, unless
 * nothing is open on them. Each one fires invoice.overdue once, when it turns.
 * Returns how many turned.
 */
export function markOverdueInvoices(): number {
  const db = getDb();
  const due = db
    .query(
      `SELECT i.id, i.invoice_number, i.total, i.amount_paid, i.currency, i.due_date, i.customer_id,
              c.name AS customer_name
       FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id
       WHERE i.status IN ('sent', 'partially_paid') AND i.due_date IS NOT NULL
         AND i.due_date < ? AND i.deleted_at IS NULL AND ${OPEN_AMOUNT} > 0`,
    )
    .all(todayIso()) as Array<{
    id: string;
    invoice_number: string;
    total: number;
    amount_paid: number;
    currency: string;
    due_date: string;
    customer_id: string;
    customer_name: string | null;
  }>;
  if (due.length === 0) return 0;
  const turn = db.prepare(
    "UPDATE invoices SET status = 'overdue', updated_at = datetime('now') WHERE id = ?",
  );
  db.transaction(() => {
    for (const inv of due) turn.run(inv.id);
  })();
  for (const inv of due) {
    void dispatchEvent("invoice.overdue", {
      invoice_id: inv.id,
      invoice_number: inv.invoice_number,
      total: inv.total,
      amount_paid: inv.amount_paid,
      currency: inv.currency,
      due_date: inv.due_date,
      customer_id: inv.customer_id,
      customer_name: inv.customer_name,
    });
  }
  return due.length;
}

/**
 * An imported invoice that is past due is overdue from the start. It was late
 * before it came here, so unlike above that is no event.
 */
export function markImportedOverdue(id: string): void {
  getDb()
    .query(
      `UPDATE invoices AS i SET status = 'overdue'
       WHERE i.id = ? AND i.status IN ('sent', 'partially_paid') AND i.due_date IS NOT NULL
         AND i.due_date < ? AND ${OPEN_AMOUNT} > 0`,
    )
    .run(id, todayIso());
}

const INVOICE_STATUSES: InvoiceStatus[] = [
  "draft",
  "sent",
  "paid",
  "partially_paid",
  "overdue",
  "written_off",
  "voided",
  "complete",
];

export interface InvoiceCounts {
  /** Invoices that match the filters, per status. A status filter is not applied. */
  by_status: Record<InvoiceStatus, number>;
  /** Everything outside the trash, with no filter applied. */
  totals: { invoices: number; credit_notes: number };
}

/**
 * The numbers behind the invoice list's status tabs: how many invoices each
 * tab holds under the other filters in effect, and how big the whole list is.
 */
export function countInvoices(
  params: Omit<InvoiceFilterParams, "status" | "type" | "updated_since">,
): InvoiceCounts {
  const db = getDb();
  markOverdueInvoices();

  const { where, queryParams } = buildInvoiceFilters({
    customer_id: params.customer_id,
    from: params.from,
    to: params.to,
    search: params.search,
    tags: params.tags,
    disputed: params.disputed,
  });
  const rows = db
    .query(`SELECT i.status, COUNT(*) as count FROM invoices i ${where} GROUP BY i.status`)
    .all(...queryParams) as { status: string; count: number }[];
  const by_status = Object.fromEntries(INVOICE_STATUSES.map((s) => [s, 0])) as Record<
    InvoiceStatus,
    number
  >;
  for (const row of rows) {
    if (row.status in by_status) by_status[row.status as InvoiceStatus] = row.count;
  }

  const typeRows = db
    .query("SELECT type, COUNT(*) as count FROM invoices WHERE deleted_at IS NULL GROUP BY type")
    .all() as { type: string; count: number }[];
  const totalOf = (type: string) => typeRows.find((r) => r.type === type)?.count ?? 0;

  return {
    by_status,
    totals: { invoices: totalOf("invoice"), credit_notes: totalOf("credit_note") },
  };
}

/** A row with its write-off in one piece, null when nothing is written off. */
function withWriteOff<T extends Invoice>(row: T): WithWriteOff<T> {
  const {
    write_off_kind,
    written_off_at,
    written_off_amount,
    write_off_note,
    discount_offer_until: _until,
    discount_offer_full: _full,
    discount_offer_reduced: _reduced,
    french_notes: _frenchNotes,
    ...invoice
  } = row;
  const write_off = write_off_kind && {
    kind: write_off_kind,
    date: written_off_at ?? "",
    amount: written_off_amount,
    note: write_off_note,
  };
  return { ...invoice, write_off };
}

type InvoiceListItem = WithWriteOff<
  Invoice & {
    customer_name: string;
    open_amount: number;
    /** Only with late fees: what a copy of the invoice comes to without them. */
    copy_total?: number;
    tags: string[];
  }
> &
  CustomFieldValues;

/** What a copy of each of these invoices comes to, for those that have a late fee. */
function copyTotals(ids: string[]): Map<string, number> {
  const rows = getDb()
    .query(
      `SELECT DISTINCT invoice_id FROM invoice_items
       WHERE is_late_fee = 1 AND invoice_id IN (${ids.map(() => "?").join(",")})`,
    )
    .all(...ids) as { invoice_id: string }[];
  return new Map(rows.map((row) => [row.invoice_id, copyTotal(getInvoice(row.invoice_id)!)]));
}

/** The ids of one page of all the invoices that match, sorted by one column. */
function sortedPageIds(
  where: string,
  queryParams: string[],
  { sort, order, page, limit }: InvoiceListParams & { sort: InvoiceSort },
): string[] {
  const rows = getDb()
    .query(
      `SELECT i.id, ${SORT_VALUE[sort]} AS value FROM invoices i
       LEFT JOIN customers c ON i.customer_id = c.id
       ${where} ORDER BY i.created_at DESC, i.id`,
    )
    .all(...queryParams) as { id: string; value: string | number | null }[];
  const direction = order === "desc" ? -1 : 1;
  // Rows with the same value stay in the order of the query, on every page.
  rows.sort((a, b) => {
    const [x, y] = [a.value ?? "", b.value ?? ""];
    // No value, such as no due date, comes last in both directions.
    if (x === "" || y === "") return Number(x === "") - Number(y === "");
    if (typeof x === "number") return direction * (x - Number(y));
    return direction * sortCollator.compare(x, String(y));
  });
  return rows.slice((page - 1) * limit, page * limit).map((row) => row.id);
}

export function listInvoices(params: InvoiceListParams): PaginatedResponse<InvoiceListItem> {
  const db = getDb();

  markOverdueInvoices();

  // Build-apply configured late fees to overdue invoices (idempotent). Late-fee
  // failures must never break invoice listing.
  try {
    applyLateFees();
  } catch {
    // swallowed: fees retry on the next list
  }

  const { page, limit, sort } = params;
  const offset = (page - 1) * limit;
  const { where, queryParams } = buildInvoiceFilters(params);

  const countRow = db
    .query(`SELECT COUNT(*) as count FROM invoices i ${where}`)
    .get(...queryParams) as { count: number };

  const select = `SELECT i.*, c.name as customer_name FROM invoices i
     LEFT JOIN customers c ON i.customer_id = c.id`;
  type Row = Invoice & { customer_name: string };
  let items: Row[];
  if (sort) {
    const pageIds = sortedPageIds(where, queryParams, { ...params, sort });
    const rows = db
      .query(`${select} WHERE i.id IN (${pageIds.map(() => "?").join(",")})`)
      .all(...pageIds) as Row[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    items = pageIds.map((id) => byId.get(id)!);
  } else {
    items = db
      .query(`${select} ${where} ORDER BY i.created_at DESC LIMIT ? OFFSET ?`)
      .all(...queryParams, limit, offset) as Row[];
  }

  const ids = items.map((i) => i.id);
  const tags = getTagsForItems(ids, "invoice");
  const open = openAmounts(ids);
  const copies = copyTotals(ids);
  const taggedItems: InvoiceListItem[] = items.map((item) => ({
    ...withCustomFields(withWriteOff(item)),
    open_amount: open.get(item.id) ?? 0,
    copy_total: copies.get(item.id),
    tags: tags.get(item.id) ?? [],
  }));

  // Latest PEPPOL transmission state per invoice, for the list's network icon.
  if (items.length > 0) {
    const byInvoice = getLatestPeppolStatuses(ids);
    for (const item of taggedItems) {
      (item as InvoiceListItem & { peppol_status?: string }).peppol_status = byInvoice.get(item.id);
    }
  }

  return {
    items: taggedItems,
    total: countRow.count,
    page,
    limit,
    totalPages: Math.ceil(countRow.count / limit),
  };
}

/**
 * If `invoiceId` is the product of a consolidation, returns the group metadata
 * (the source invoices and their line items, in merge order) so downstream
 * consumers — PDF rendering, the detail view — can group line items per source.
 */
export function getConsolidation(invoiceId: string): InvoiceConsolidation | null {
  const db = getDb();
  const group = db
    .query("SELECT g.id, g.name FROM invoice_groups g WHERE g.consolidated_invoice_id = ?")
    .get(invoiceId) as { id: string; name: string } | null;
  if (!group) return null;

  const members = db
    .query(
      `SELECT i.id, i.invoice_number, i.issue_date, i.service_date, i.service_period_start,
              i.service_period_end, i.subtotal, i.total
       FROM invoice_group_members m
       JOIN invoices i ON i.id = m.invoice_id
       WHERE m.group_id = ?
       ORDER BY m.rowid`,
    )
    .all(group.id) as Omit<InvoiceConsolidationSource, "items">[];

  const sources: InvoiceConsolidationSource[] = members.map((m) => ({
    ...m,
    items: withLineTaxes(
      "invoice",
      db
        .query("SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order, created_at")
        .all(m.id) as InvoiceItem[],
    ).map(withCustomFields),
  }));

  return { group_id: group.id, name: group.name, sources };
}

export function getInvoice(id: string): InvoiceWithItems | null {
  const db = getDb();
  const row = db
    .query(
      `SELECT i.*, c.name as customer_name, c.email as customer_email, c.extra_emails as customer_extra_emails,
       c.language as customer_language, c.id as cust_id, r.invoice_number as reference_invoice_number
     FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id
     LEFT JOIN invoices r ON r.id = i.reference_invoice_id WHERE i.id = ?`,
    )
    .get(id) as
    | (Invoice & {
        customer_name: string;
        customer_email: string | null;
        customer_extra_emails: string | null;
        customer_language: string | null;
        cust_id: string;
        reference_invoice_number: string | null;
      })
    | null;

  if (!row) return null;
  const { customer_extra_emails, ...invoice } = row;

  const items = withLineTaxes(
    "invoice",
    db
      .query("SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order, created_at")
      .all(id) as InvoiceItem[],
  ).map(withCustomFields);

  const consolidation = getConsolidation(id) ?? undefined;

  return {
    ...withCustomFields(withWriteOff(invoice)),
    markdown: Number(usesMarkdown(invoice)),
    items,
    tax_summary: documentTaxSummary(items, invoice.discount_amount),
    open_amount: openAmount(invoice),
    discount_offer: discountOffer(invoice),
    refundable_amount: refundableAmount(invoice),
    consolidation,
    merged_into: mergedInto(id),
    tags: getTagsForItem(id, "invoice"),
    recipients: invoiceRecipients(
      { email: invoice.customer_email, extra_emails: customer_extra_emails },
      invoice.email_to,
    ),
    customer: {
      id: invoice.cust_id,
      name: invoice.customer_name,
      email: invoice.customer_email,
      language: invoice.customer_language,
    },
  };
}

/** What an update reads from the lines a document has so far. */
export type SavedLine = Pick<InvoiceItem, "kind" | "description"> & {
  custom_values: string | null;
};

/** The lines of an invoice or quote as they are stored: `saved` are the ones it has so far. */
export function linesToStore<T extends CreateInvoiceData["items"][number]>(
  data: { items: T[]; locale?: string | null },
  saved?: SavedLine[],
) {
  return storableLines(data.items, () => subtotalText(data.locale || getSetting("locale")), saved);
}

/**
 * Totals and stored amounts for the lines of an invoice. With tax-inclusive
 * prices the tax is taken out of the gross lines (so the total is what was
 * entered) and each line is stored with its net unit price. A line with a
 * combined tax is taxed at each of its parts, side by side on the line amount.
 * Lines read from a stored tax-inclusive document (1) get their gross prices
 * back first, so its amounts stay as they are.
 */
export function priceLines(
  items: CreateInvoiceData["items"],
  taxes: ResolvedLineTax[],
  data: Pick<
    CreateInvoiceData,
    "discount_type" | "discount_value" | "prices_include_tax" | "tax_rounding"
  >,
) {
  const inclusive = !!data.prices_include_tax;
  const asStored = data.prices_include_tax === 1;
  const inputs = items.map((item, i) => ({
    quantity: item.quantity,
    unit_price: asStored ? grossUnitPrice(item.unit_price, taxes[i].rate) : item.unit_price,
    tax_rate: taxes[i].rate,
    tax_rates: taxes[i].parts?.map((part) => part.rate) ?? null,
  }));
  const priced = priceDocument(inputs, data.discount_type, data.discount_value, {
    pricesIncludeTax: inclusive,
    taxRounding: data.tax_rounding,
  });
  const lines = priced.lines.map((line, i) => ({
    ...line,
    unit_price: inclusive
      ? netUnitPrice(inputs[i].unit_price, inputs[i].tax_rate)
      : inputs[i].unit_price,
  }));
  return { totals: priced.totals, lines, inclusive };
}

/** Stores the parts of each line's combined tax, priced by priceLines. */
export function storeLineTaxes(
  kind: "invoice" | "quote",
  itemIds: string[],
  taxes: ResolvedLineTax[],
  lines: ReturnType<typeof priceLines>["lines"],
): void {
  itemIds.forEach((itemId, i) => {
    const parts = taxes[i].parts;
    if (parts) insertLineTaxes(kind, itemId, parts, lines[i].tax_amounts, lines[i].line_total);
  });
}

/**
 * Stores amounts on an invoice that has them from elsewhere than its own
 * prices: the last instalment of a quote, or a note that credits an invoice
 * in full. They can differ by odd cents from what its lines work out to.
 */
export function storeAmounts(
  id: string,
  items: Pick<InvoiceWithItems["items"][number], "id" | "line_total" | "tax_amount" | "taxes">[],
  totals: InvoiceTotals,
): void {
  const db = getDb();
  db.transaction(() => {
    for (const item of items) {
      db.run("UPDATE invoice_items SET line_total = ?, tax_amount = ? WHERE id = ?", [
        item.line_total,
        item.tax_amount,
        item.id,
      ]);
      for (const tax of item.taxes) {
        db.run(
          `UPDATE invoice_item_taxes SET taxable_amount = ?, tax_amount = ?
           WHERE invoice_item_id = ? AND tax_definition_id = ?`,
          [item.line_total, tax.tax_amount, item.id, tax.tax_id],
        );
      }
    }
    db.run(
      "UPDATE invoices SET subtotal = ?, discount_amount = ?, tax_total = ?, total = ? WHERE id = ?",
      [totals.subtotal, totals.discount_amount, totals.tax_total, totals.total, id],
    );
  })();
}

/**
 * Stored lines as createInvoice and createQuote take them, for a copy of the
 * document: lines are stored net, so a tax-inclusive one gets its gross prices
 * back.
 */
export function entryLines(
  items: {
    kind: LineKind;
    product_id: string | null;
    description: string;
    quantity: number;
    unit_price: number;
    unit: string;
    tax_id: string | null;
    tax_rate: number;
    taxes?: { tax_id: string | null; tax_rate: number }[];
    sort_order: number;
    custom_fields: Record<string, FieldValue>;
  }[],
  inclusive: boolean,
) {
  return items.map((item) => ({
    kind: item.kind,
    product_id: item.product_id,
    description: item.description,
    quantity: item.quantity,
    unit_price: inclusive ? grossUnitPrice(item.unit_price, item.tax_rate) : item.unit_price,
    unit: item.unit,
    tax_id: item.tax_id,
    tax_rate: item.tax_rate,
    // A combined tax's parts, with the rates the line has.
    ...(item.taxes && item.taxes.length > 1
      ? { taxes: item.taxes.map((t) => ({ tax_id: t.tax_id, tax_rate: t.tax_rate })) }
      : {}),
    sort_order: item.sort_order,
    custom_fields: item.custom_fields,
  }));
}

/**
 * A stored invoice's lines as createInvoice takes them, for a copy of the
 * invoice. Late fees stay behind: they are for paying that one late.
 */
export function copyLines(invoice: InvoiceWithItems) {
  const billed = invoice.items.filter((item) => !item.is_late_fee);
  return entryLines(billed, !!invoice.prices_include_tax);
}

/**
 * The total of a copy of an invoice. Late fees, another tax rate since then or
 * tax that was rounded on every line set it apart from the invoice's own.
 */
export function copyTotal(invoice: InvoiceWithItems): number {
  const items = copyLines(invoice);
  const taxes = items.map((item) => resolveLineTax(item, "definition"));
  return priceLines(items, taxes, {
    discount_type: invoice.discount_type,
    discount_value: invoice.discount_value,
    prices_include_tax: !!invoice.prices_include_tax,
  }).totals.total;
}

/**
 * Refuses an invoice number another invoice has. The column is unique over every
 * invoice, the trash included, so a clash would otherwise fail as a server error.
 */
function assertInvoiceNumberFree(invoiceNumber: string): void {
  if (getDb().query("SELECT 1 FROM invoices WHERE invoice_number = ?").get(invoiceNumber)) {
    throw new HttpError(
      409,
      "Invoice number already in use",
      { invoice_number: ["Invoice number already in use"] },
      "CONFLICT",
    );
  }
}

/**
 * Optional check registered by a downstream overlay. It runs before an invoice
 * or a credit note is made or a draft is issued, on every way there (pages, API,
 * imports, schedules), is told which of the two it is, and throws an HttpError
 * to refuse. Self-hosted, there is none.
 */
type InvoiceGuard = (type: Invoice["type"]) => void;
let invoiceGuard: InvoiceGuard | null = null;
export function setInvoiceGuard(guard: InvoiceGuard | null): void {
  invoiceGuard = guard;
}

export function createInvoice(data: CreateInvoiceData): InvoiceWithItems {
  invoiceGuard?.(data.type ?? "invoice");
  const db = getDb();
  const ownNumber = data.invoice_number?.trim();
  const currency = data.currency || newDocumentCurrency(data.customer_id);

  // Wrap in transaction for atomicity (prevents invoice number race condition)
  const id = db.transaction(() => {
    if (ownNumber) assertInvoiceNumberFree(ownNumber);
    const invoiceId = crypto.randomBytes(16).toString("hex");
    // Use provided number, or generate a draft placeholder for new drafts
    const invoiceNumber = ownNumber || generateDraftNumber();

    // Totals use the same rate each line is stored with.
    // A credit note takes back what was charged, so its lines keep their rates.
    const prefer = data.type === "credit_note" ? "line" : "definition";
    const items = linesToStore(data);
    const taxes = items.map((item) => resolveLineTax(item, prefer));
    const { totals, lines, inclusive } = priceLines(items, taxes, data);

    db.run(
      `INSERT INTO invoices (id, invoice_number, customer_id, status, type, reference_invoice_id,
       issue_date, due_date, service_date, service_period_start, service_period_end,
       subtotal, tax_total, discount_type, discount_value, discount_amount,
       cash_discount_type, cash_discount_value, cash_discount_days,
       total, notes, payment_terms, currency, exchange_rate, locale, template_id, email_to, prices_include_tax, tax_rounding,
       operation_kind)
       VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        invoiceId,
        invoiceNumber,
        data.customer_id,
        data.type || "invoice",
        data.reference_invoice_id || null,
        data.issue_date,
        data.due_date || null,
        data.service_date || null,
        data.service_period_start || null,
        data.service_period_end || null,
        totals.subtotal,
        totals.tax_total,
        data.discount_type || null,
        data.discount_value ?? 0,
        totals.discount_amount,
        data.cash_discount_type || null,
        data.cash_discount_value ?? 0,
        data.cash_discount_days ?? 0,
        totals.total,
        data.notes || null,
        data.payment_terms || null,
        currency,
        resolveExchangeRate(currency, data.exchange_rate),
        data.locale || null,
        data.template_id || null,
        data.email_to || null,
        inclusive ? 1 : 0,
        data.tax_rounding ?? "rate",
        data.operation_kind ?? null,
      ],
    );

    // Insert items
    const itemStmt = db.prepare(
      `INSERT INTO invoice_items (id, invoice_id, kind, product_id, description, quantity, unit_price,
       unit, tax_id, tax_rate, tax_amount, line_total, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const itemIds = items.map((item, i) => {
      const itemId = crypto.randomBytes(16).toString("hex");
      itemStmt.run(
        itemId,
        invoiceId,
        item.kind,
        item.product_id || null,
        item.description,
        item.quantity,
        lines[i].unit_price,
        item.unit,
        item.tax_id || null,
        taxes[i].rate,
        lines[i].tax_amount,
        lines[i].line_total,
        item.sort_order ?? 0,
      );
      return itemId;
    });
    storeLineTaxes("invoice", itemIds, taxes, lines);
    storeFields(
      "invoices",
      [invoiceId],
      [data.custom_fields ?? fieldsFromCustomer(data.customer_id)],
    );
    storeFields(
      "invoice_items",
      itemIds,
      items.map((item) => item.custom_fields),
    );

    return invoiceId;
  })();

  if (data.tags) setItemTags(id, "invoice", data.tags);

  return getInvoice(id)!;
}

/**
 * Its lines are negative and it belongs to an invoice, which neither the form nor
 * a copy would keep. So a credit note is not edited or duplicated like an invoice.
 */
export function refuseCreditNote(id: string, message: string): void {
  if (getDb().query("SELECT 1 FROM invoices WHERE id = ? AND type = 'credit_note'").get(id)) {
    throw new HttpError(400, message, undefined, "CREDIT_NOTE");
  }
}

export function updateInvoice(id: string, data: CreateInvoiceData): InvoiceWithItems | null {
  const db = getDb();
  const existing = db
    .query(
      `SELECT id, status, email_to, cash_discount_type, cash_discount_value, cash_discount_days,
       service_date, service_period_start, service_period_end, currency, exchange_rate, operation_kind
       FROM invoices WHERE id = ?`,
    )
    .get(id) as {
    id: string;
    status: string;
    currency: string;
    exchange_rate: number;
    email_to: string | null;
    cash_discount_type: string | null;
    cash_discount_value: number;
    cash_discount_days: number;
    service_date: string | null;
    service_period_start: string | null;
    service_period_end: string | null;
    operation_kind: OperationKind | null;
  } | null;
  if (!existing || existing.status !== "draft") return null;

  // The service date fields are replaced together: a body without any of them
  // keeps the stored ones (older clients and the mobile app do not send them),
  // a body with any of them sets all three (a missing one becomes null).
  const service =
    data.service_date === undefined &&
    data.service_period_start === undefined &&
    data.service_period_end === undefined
      ? existing
      : data;

  // Cash-discount fields are optional on update: a field the client leaves
  // out keeps its stored value (older clients and the mobile app do not send
  // them), while an explicit null clears it.
  const cashDiscountType =
    data.cash_discount_type === undefined
      ? existing.cash_discount_type
      : data.cash_discount_type || null;
  const cashDiscountValue =
    data.cash_discount_value === undefined
      ? existing.cash_discount_value
      : (data.cash_discount_value ?? 0);
  const cashDiscountDays =
    data.cash_discount_days === undefined
      ? existing.cash_discount_days
      : (data.cash_discount_days ?? 0);
  // The same goes for what it bills, the addresses picked for it, and the currency.
  const operationKind =
    data.operation_kind === undefined ? existing.operation_kind : data.operation_kind;
  const emailTo = data.email_to === undefined ? existing.email_to : data.email_to || null;
  const currency = data.currency || existing.currency;

  // Wrap in transaction for atomicity
  db.transaction(() => {
    // Totals use the same rate each line is stored with. A body without
    // prices_include_tax holds net prices, and so does one with the 0 or 1 of GET.
    const saved = db
      .query(
        "SELECT kind, description, custom_values FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order, created_at",
      )
      .all(id) as SavedLine[];
    const items = linesToStore(data, saved);
    const taxes = items.map((item) => resolveLineTax(item, "line"));
    const { totals, lines, inclusive } = priceLines(items, taxes, data);

    db.run(
      `UPDATE invoices SET customer_id = ?, issue_date = ?, due_date = ?,
       service_date = ?, service_period_start = ?, service_period_end = ?,
       subtotal = ?, tax_total = ?, discount_type = ?, discount_value = ?,
       discount_amount = ?, cash_discount_type = ?, cash_discount_value = ?,
       cash_discount_days = ?, total = ?, notes = ?, payment_terms = ?,
       currency = ?, exchange_rate = ?, locale = ?, template_id = ?, email_to = ?, prices_include_tax = ?, tax_rounding = ?,
       operation_kind = ?, updated_at = datetime('now') WHERE id = ?`,
      [
        data.customer_id,
        data.issue_date,
        data.due_date || null,
        service.service_date || null,
        service.service_period_start || null,
        service.service_period_end || null,
        totals.subtotal,
        totals.tax_total,
        data.discount_type || null,
        data.discount_value ?? 0,
        totals.discount_amount,
        cashDiscountType,
        cashDiscountValue,
        cashDiscountDays,
        totals.total,
        data.notes || null,
        data.payment_terms || null,
        currency,
        resolveExchangeRate(currency, data.exchange_rate, existing),
        data.locale || null,
        data.template_id || null,
        emailTo,
        inclusive ? 1 : 0,
        // A draft from before tax was rounded per rate changes over when it is saved.
        data.tax_rounding ?? "rate",
        operationKind,
        id,
      ],
    );

    // Replace items. The FK cascades to their taxes too; deleting them
    // explicitly keeps it true on a connection opened without foreign_keys.
    db.run(
      "DELETE FROM invoice_item_taxes WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = ?)",
      [id],
    );
    db.run("DELETE FROM invoice_items WHERE invoice_id = ?", [id]);
    const itemStmt = db.prepare(
      `INSERT INTO invoice_items (id, invoice_id, kind, product_id, description, quantity, unit_price,
       unit, tax_id, tax_rate, tax_amount, line_total, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const itemIds = items.map((item, i) => {
      const itemId = crypto.randomBytes(16).toString("hex");
      itemStmt.run(
        itemId,
        id,
        item.kind,
        item.product_id || null,
        item.description,
        item.quantity,
        lines[i].unit_price,
        item.unit,
        item.tax_id || null,
        taxes[i].rate,
        lines[i].tax_amount,
        lines[i].line_total,
        item.sort_order ?? 0,
      );
      return itemId;
    });
    storeLineTaxes("invoice", itemIds, taxes, lines);
    replaceFields("invoices", id, data.custom_fields);
    storeFields("invoice_items", itemIds, keptLineFields(items, saved));
  })();

  if (data.tags) setItemTags(id, "invoice", data.tags);

  return getInvoice(id)!;
}

/**
 * An issued credit note came, went or came back, which changes what is open on
 * its invoice: that may settle it, or open it again. A credit note that settles
 * a partly paid invoice is announced as a payment would be.
 */
function creditNoteChanged(note: Pick<Invoice, "reference_invoice_id">, by: PaidBy): void {
  const invoiceId = note.reference_invoice_id;
  if (!invoiceId || !recalculateInvoicePayments(invoiceId)) return;
  const inTrash = getDb()
    .query("SELECT 1 FROM invoices WHERE id = ? AND deleted_at IS NOT NULL")
    .get(invoiceId);
  if (!inTrash) invoicesPaid([invoiceId], by);
}

/** Whether a document is a credit note that counts, once it is out of the trash. */
const isIssuedCreditNote = (doc: Pick<Invoice, "type" | "status">) =>
  doc.type === "credit_note" && doc.status !== "draft" && doc.status !== "voided";

/** Notes in the activity log who moved a document to the trash, took it back or deleted it for good. */
function logTrash(
  action: "trashed" | "restored" | "deleted",
  id: string,
  invoice_number: string,
  by: PaidBy,
): void {
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action,
    resource_type: "invoice",
    resource_id: id,
    metadata: { invoice_number },
  });
}

export function deleteInvoice(
  id: string,
  by: PaidBy = BY_SYSTEM,
): { success: boolean; error?: string } {
  const db = getDb();
  const existing = db
    .query(
      `SELECT type, status, reference_invoice_id, invoice_number FROM invoices
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(id) as Pick<Invoice, "type" | "status" | "reference_invoice_id" | "invoice_number"> | null;
  if (!existing) return { success: false, error: "Invoice not found" };

  db.run(
    "UPDATE invoices SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
    [id],
  );
  logTrash("trashed", id, existing.invoice_number, by);
  if (isIssuedCreditNote(existing)) creditNoteChanged(existing, by);
  return { success: true };
}

export function restoreInvoice(
  id: string,
  by: PaidBy = BY_SYSTEM,
): { success: boolean; error?: string } {
  const db = getDb();
  const existing = db
    .query(
      `SELECT type, status, reference_invoice_id, invoice_number FROM invoices
       WHERE id = ? AND deleted_at IS NOT NULL`,
    )
    .get(id) as Pick<Invoice, "type" | "status" | "reference_invoice_id" | "invoice_number"> | null;
  if (!existing) return { success: false, error: "Invoice not found in trash" };

  db.transaction(() => {
    db.run("UPDATE invoices SET deleted_at = NULL, updated_at = datetime('now') WHERE id = ?", [
      id,
    ]);
    refuseOverCredit(id, "all");
  }).immediate();
  logTrash("restored", id, existing.invoice_number, by);
  if (isIssuedCreditNote(existing)) creditNoteChanged(existing, by);
  return { success: true };
}

export function permanentlyDeleteInvoice(
  id: string,
  by: PaidBy = BY_SYSTEM,
): { success: boolean; error?: string } {
  const db = getDb();
  const existing = db
    .query("SELECT invoice_number FROM invoices WHERE id = ? AND deleted_at IS NOT NULL")
    .get(id) as Pick<Invoice, "invoice_number"> | null;
  if (!existing) return { success: false, error: "Invoice not found in trash" };

  // Records that can't do without the invoice keep it.
  if (db.query("SELECT 1 FROM invoices WHERE reference_invoice_id = ?").get(id)) {
    return {
      success: false,
      error: "This invoice has credit notes. Delete them permanently first.",
    };
  }
  if (db.query("SELECT 1 FROM recurring_invoices WHERE template_invoice_id = ?").get(id)) {
    return {
      success: false,
      error:
        "A recurring invoice uses this invoice as its template. Delete the recurring invoice first.",
    };
  }

  db.transaction(() => {
    handOverToMerged(id);
    // Everything else only points at the invoice, and lets go of it.
    db.run(
      "UPDATE expenses SET billed_invoice_id = NULL, updated_at = datetime('now') WHERE billed_invoice_id = ?",
      [id],
    );
    db.run("DELETE FROM quote_instalments WHERE invoice_id = ?", [id]);
    // A quote converted into the invoice moves on to its next instalment.
    // With none left, it is accepted again and can be converted anew; a pro
    // forma invoice is open again.
    db.run(
      `UPDATE quotes SET
         converted_invoice_id = (SELECT qi.invoice_id FROM quote_instalments qi
                                 WHERE qi.quote_id = quotes.id ORDER BY qi.seq LIMIT 1),
         status = CASE WHEN status = 'converted' AND NOT EXISTS (
                    SELECT 1 FROM quote_instalments qi WHERE qi.quote_id = quotes.id)
                  THEN CASE kind WHEN 'proforma' THEN 'sent' ELSE 'accepted' END
                  ELSE status END,
         updated_at = datetime('now')
       WHERE converted_invoice_id = ?`,
      [id],
    );
    db.run("DELETE FROM reminder_log WHERE invoice_id = ?", [id]);
    db.run("DELETE FROM payments WHERE invoice_id = ?", [id]);
    removeInvoiceAttachments(id);
    db.run("DELETE FROM invoices WHERE id = ?", [id]);
    removeItemTags(id, "invoice");
  })();
  logTrash("deleted", id, existing.invoice_number, by);
  return { success: true };
}

/** Trashed invoices in the order to delete them: credit notes before the invoices they correct. */
export function creditNotesFirst(ids: string[]): string[] {
  if (ids.length === 0) return ids;
  const rows = getDb()
    .query(
      `SELECT id FROM invoices WHERE type = 'credit_note' AND id IN (${ids.map(() => "?").join(", ")})`,
    )
    .all(...ids) as { id: string }[];
  const credit = new Set(rows.map((r) => r.id));
  return [...ids.filter((id) => credit.has(id)), ...ids.filter((id) => !credit.has(id))];
}

export function listTrashedInvoices(params: {
  page: number;
  limit: number;
}): PaginatedResponse<WithWriteOff<Invoice & { customer_name: string }> & CustomFieldValues> {
  const db = getDb();
  const { page, limit } = params;
  const offset = (page - 1) * limit;

  const countRow = db
    .query("SELECT COUNT(*) as count FROM invoices WHERE deleted_at IS NOT NULL")
    .get() as { count: number };

  const items = db
    .query(
      `SELECT i.*, c.name as customer_name FROM invoices i
     LEFT JOIN customers c ON i.customer_id = c.id
     WHERE i.deleted_at IS NOT NULL ORDER BY i.deleted_at DESC LIMIT ? OFFSET ?`,
    )
    .all(limit, offset) as (Invoice & { customer_name: string })[];

  return {
    items: items.map((item) => withCustomFields(withWriteOff(item))),
    total: countRow.count,
    page,
    limit,
    totalPages: Math.ceil(countRow.count / limit),
  };
}

/**
 * Statuses an invoice can be published (given a public share link) in, and
 * stay reachable through that link. A partly paid invoice still has a balance
 * the customer needs to see and pay, so it is shareable like `sent`, and so is
 * one written off as a bad debt. Drafts and voided invoices are never public.
 */
export const SHAREABLE_STATUSES: readonly string[] = [
  "sent",
  "partially_paid",
  "paid",
  "overdue",
  "written_off",
  "complete",
];

export function publishInvoice(id: string): InvoiceWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status, share_token FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string; share_token: string | null } | null;
  if (!existing || !SHAREABLE_STATUSES.includes(existing.status)) return null;

  const shareToken = existing.share_token || crypto.randomBytes(16).toString("hex");
  db.run(
    `UPDATE invoices SET is_published = 1, share_token = ?, unpublished_at = NULL,
       updated_at = datetime('now') WHERE id = ?`,
    [shareToken, id],
  );
  return getInvoice(id);
}

/**
 * The share token the invoice publishes with, created now when it has none.
 * Nothing is published: the public page still answers only once it is.
 */
export function ensureShareToken(id: string): string | null {
  const db = getDb();
  const row = db
    .query("SELECT share_token FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { share_token: string | null } | null;
  if (!row) return null;
  if (row.share_token) return row.share_token;
  db.run("UPDATE invoices SET share_token = ? WHERE id = ? AND share_token IS NULL", [
    crypto.randomBytes(16).toString("hex"),
    id,
  ]);
  const saved = db.query("SELECT share_token FROM invoices WHERE id = ?").get(id) as {
    share_token: string | null;
  };
  return saved.share_token;
}

export function unpublishInvoice(id: string): InvoiceWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status, is_published FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string; is_published: number } | null;
  if (!existing?.is_published) return null;

  db.run(
    `UPDATE invoices SET is_published = 0, unpublished_at = datetime('now'),
       updated_at = datetime('now') WHERE id = ?`,
    [id],
  );
  return getInvoice(id);
}

/** What to do first about an invoice that is written off. */
const UNDO_WRITE_OFF_FIRST = "This invoice is written off. Undo the write-off first.";

/** What to do first about a credit note whose money went back to the customer. */
const UNDO_REFUND_FIRST = "This credit note was paid back. Undo the refund first.";

export function voidInvoice(id: string): InvoiceWithItems | null {
  const db = getDb();
  const existing = db
    .query(
      `SELECT type, status, reference_invoice_id, refunded_amount FROM invoices
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(id) as Pick<
    Invoice,
    "type" | "status" | "reference_invoice_id" | "refunded_amount"
  > | null;
  if (existing?.status === "written_off") throw new HttpError(400, UNDO_WRITE_OFF_FIRST);
  if (existing?.refunded_amount) throw new HttpError(400, UNDO_REFUND_FIRST);
  if (!existing || !["sent", "paid", "partially_paid", "overdue"].includes(existing.status))
    return null;

  db.run(
    `UPDATE invoices SET status = 'voided', is_published = 0, updated_at = datetime('now'),
       ${NO_WRITE_OFF}, ${NO_DISPUTE} WHERE id = ?`,
    [id],
  );
  if (existing.type === "credit_note") creditNoteChanged(existing, BY_SYSTEM);
  return getInvoice(id);
}

export function markPaid(id: string): InvoiceWithItems | null {
  return settleInvoice(id)?.invoice ?? null;
}

/**
 * Marks an invoice paid and also returns the payment recorded for what was
 * left open, which is null when nothing was. On a credit note it records what
 * went back to the customer instead, on a day and in a way that can be given.
 */
export function settleInvoice(
  id: string,
  refundedOn?: string,
  refundMethod?: string,
): { invoice: InvoiceWithItems; payment: Payment | null } | null {
  const db = getDb();
  const existing = db
    .query("SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id) as Invoice | null;
  if (existing?.status === "written_off") throw new HttpError(400, UNDO_WRITE_OFF_FIRST);
  if (!existing || !["sent", "partially_paid", "overdue"].includes(existing.status)) return null;
  const isCreditNote = existing.type === "credit_note";
  if ((refundedOn || refundMethod) && !isCreditNote) {
    throw new HttpError(400, "Only a credit note has a refund date and method");
  }
  if (refundMethod === "cash") refuseCash(getAllSettings(), true);

  // Record a payment for the remaining balance
  const balance = openAmount(existing);
  let payment: Payment | null = null;
  if (isCreditNote) {
    db.transaction(() => {
      const refund = refundFor(existing, refundedOn);
      db.run(
        `UPDATE invoices SET status = 'paid', refunded_amount = ?, refunded_on = ?,
           refund_method = ?, updated_at = datetime('now'), ${NO_DISPUTE} WHERE id = ?`,
        [refund.amount, refund.day, (refund.amount && refundMethod) || null, id],
      );
    }).immediate();
  } else if (balance > 0) {
    const recorded = recordPaymentService(id, {
      amount: balance,
      payment_date: todayIso(),
      method: "other",
      notes: "Marked as fully paid",
    });
    if (recorded.success) payment = recorded.data;
  } else {
    db.run(
      `UPDATE invoices SET status = 'paid', updated_at = datetime('now'), ${NO_DISPUTE} WHERE id = ?`,
      [id],
    );
  }

  const invoice = getInvoice(id);
  return invoice && { invoice, payment };
}

/**
 * Takes back that the money for a credit note went back to the customer. The
 * credit note is open again, and the customer has the credit.
 */
export function undoRefund(id: string, by: PaidBy): InvoiceWithItems {
  const note = getInvoice(id);
  if (!note || note.deleted_at) throw new HttpError(404, "Invoice not found");
  if (!["paid", "complete"].includes(note.status) || !note.refunded_amount) {
    throw new HttpError(400, "No refund is recorded on this document");
  }

  getDb().run(
    `UPDATE invoices SET status = 'sent', refunded_amount = 0, refunded_on = NULL,
       refund_method = NULL, updated_at = datetime('now') WHERE id = ?`,
    [id],
  );
  logActivity({
    user_id: by.id,
    user_name: by.name,
    action: "refund_undone",
    resource_type: "invoice",
    resource_id: id,
    metadata: {
      invoice_number: note.invoice_number,
      amount: note.refunded_amount,
      currency: note.currency,
    },
  });
  return getInvoice(id)!;
}

export function markComplete(id: string): InvoiceWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status FROM invoices WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string } | null;
  if (!existing || existing.status !== "paid") return null;

  db.run("UPDATE invoices SET status = 'complete', updated_at = datetime('now') WHERE id = ?", [
    id,
  ]);
  return getInvoice(id);
}

/**
 * Put an invoice into the state a delivery email needs: numbered, sent, and
 * publicly reachable.
 *
 * Order matters and is the whole point of this function. `publishInvoice`
 * refuses anything still in `draft`, so the status has to leave draft first,
 * and publishing is what mints the `share_token` the email links to. Calling
 * them the other way round (as the send route did) leaves a draft `sent` but
 * unpublished with no token, and the customer gets an email with no way to
 * view or pay the invoice.
 *
 * For a draft, or an invoice already in a status `publishInvoice` accepts
 * (`SHAREABLE_STATUSES`), the invoice ends up `sent` (or
 * unchanged, if it already left draft), `is_published = 1`, and holding a
 * non-null `share_token`. For any other status, such as `voided`,
 * `publishInvoice` silently no-ops and the invoice is left as it was.
 *
 * Idempotent: an already-sent, already-published invoice is returned unchanged.
 * Returns the re-read row, because both writes happen after the caller's copy
 * was loaded.
 */
export function finaliseForSending(id: string): InvoiceWithItems | null {
  const existing = getInvoice(id);
  if (!existing) return null;

  if (existing.status === "draft") markSent(id);
  if (!existing.is_published) publishInvoice(id);

  return getInvoice(id);
}

export function markSent(id: string, by: PaidBy = BY_SYSTEM): InvoiceWithItems | null {
  const db = getDb();
  const existing = db
    .query(
      `SELECT i.status, i.type, i.reference_invoice_id, i.invoice_number, c.name AS customer_name
       FROM invoices i LEFT JOIN customers c ON i.customer_id = c.id
       WHERE i.id = ? AND i.deleted_at IS NULL`,
    )
    .get(id) as
    | (Pick<Invoice, "status" | "type" | "reference_invoice_id" | "invoice_number"> & {
        customer_name: string | null;
      })
    | null;
  if (!existing || existing.status !== "draft") return null;
  invoiceGuard?.(existing.type);

  // Assign a real sequential number if currently using a draft placeholder
  let assignedNumber: string | null = null;
  db.transaction(() => {
    if (existing.type === "credit_note") refuseOverCredit(id, "issued");
    if (isDraftNumber(existing.invoice_number)) {
      const MAX_RETRIES = 5;
      let assigned = false;
      for (let i = 0; i < MAX_RETRIES; i++) {
        const realNumber = generateInvoiceNumber(existing.customer_name);
        try {
          db.run(
            "UPDATE invoices SET invoice_number = ?, status = 'sent', updated_at = datetime('now') WHERE id = ?",
            [realNumber, id],
          );
          assigned = true;
          assignedNumber = realNumber;
          break;
        } catch (err) {
          // Uniqueness conflict — retry with next number
          if (err instanceof Error && err.message.includes("UNIQUE constraint failed")) continue;
          throw err;
        }
      }
      if (!assigned) {
        throw new HttpError(
          503,
          "Could not assign a unique invoice number. Check for numbering conflicts or try again shortly.",
        );
      }
    } else {
      db.run("UPDATE invoices SET status = 'sent', updated_at = datetime('now') WHERE id = ?", [
        id,
      ]);
    }
    storeDiscountOffer(id);
    storeFrenchNotes(id);
  })();

  // Earlier activity entries (e.g. "created") captured the draft placeholder
  // number — rewrite their metadata so the log shows the final number.
  if (assignedNumber) {
    try {
      db.run(
        "UPDATE activity_log SET metadata = json_set(COALESCE(metadata, '{}'), '$.invoice_number', ?) WHERE resource_type = 'invoice' AND resource_id = ?",
        [assignedNumber, id],
      );
    } catch {
      // Backfilling the log is best-effort; never block the send.
    }
  }

  if (existing.type === "credit_note") creditNoteChanged(existing, by);

  // Automatic PEPPOL transmit when enabled and the customer is reachable.
  // Fire-and-forget: a transport failure must never fail the invoice send.
  maybeAutoTransmit(id);

  return getInvoice(id);
}

export function duplicateInvoice(id: string): InvoiceWithItems | null {
  const existing = getInvoice(id);
  if (!existing) return null;

  // The service date is not copied: a duplicate bills a new supply. It is due
  // as many days after today as the original was after its own issue date.
  const today = todayIso();
  return createInvoice({
    customer_id: existing.customer_id,
    type: "invoice",
    issue_date: today,
    due_date: existing.due_date
      ? moveWithIssueDate(existing.due_date, existing.issue_date, today)
      : null,
    notes: existing.notes,
    payment_terms: existing.payment_terms,
    currency: existing.currency,
    locale: existing.locale,
    discount_type: existing.discount_type,
    discount_value: existing.discount_value,
    cash_discount_type: existing.cash_discount_type,
    cash_discount_value: existing.cash_discount_value,
    cash_discount_days: existing.cash_discount_days,
    template_id: existing.template_id,
    email_to: existing.email_to,
    prices_include_tax: !!existing.prices_include_tax,
    operation_kind: existing.operation_kind,
    tags: existing.tags,
    custom_fields: existing.custom_fields,
    items: copyLines(existing),
  });
}

export interface CreateConsolidatedData {
  customer_id: string;
  invoice_ids: string[];
  /** Left out, a discount in percent that every draft has stays. */
  discount_type?: string | null;
  discount_value?: number;
}

/**
 * Merge several draft invoices for one customer into a new consolidated draft.
 * The source line items keep their net amounts, the tax is worked out once per
 * rate for all of them (so it can be cents away from the sum of the drafts), a
 * single optional discount is applied to the merged subtotal, what the drafts
 * agree on stays (`keptFromDrafts`), and the consolidation is recorded in
 * `invoice_groups` so the PDF can group items per source invoice. The drafts go
 * to the trash: they are in the merged one now, with the work billed on them.
 */
export function createConsolidated(
  data: CreateConsolidatedData,
  by: PaidBy = BY_SYSTEM,
): InvoiceWithItems {
  invoiceGuard?.("invoice");
  const db = getDb();
  const order = [...new Set(data.invoice_ids)];

  if (order.length < 2) {
    throw new HttpError(
      400,
      "Select at least two draft invoices to consolidate",
      undefined,
      "VALIDATION_FAILED",
    );
  }

  const customer = db.query("SELECT id FROM customers WHERE id = ?").get(data.customer_id);
  if (!customer) {
    throw new HttpError(404, "Customer not found", undefined, "NOT_FOUND");
  }

  const sources = order.map((id, idx) => {
    const source = getInvoice(id);
    if (!source || source.deleted_at) {
      throw new HttpError(404, `Invoice ${idx + 1} was not found`, undefined, "NOT_FOUND");
    }
    if (source.type !== "invoice") {
      throw new HttpError(
        400,
        `Invoice ${source.invoice_number} is not an invoice`,
        undefined,
        "VALIDATION_FAILED",
      );
    }
    if (source.status !== "draft") {
      throw new HttpError(
        400,
        `Invoice ${source.invoice_number} must be a draft to be consolidated`,
        undefined,
        "VALIDATION_FAILED",
      );
    }
    if (source.customer_id !== data.customer_id) {
      throw new HttpError(
        400,
        `Invoice ${source.invoice_number} belongs to a different customer`,
        undefined,
        "VALIDATION_FAILED",
      );
    }
    return source;
  });

  const currency = sources[0].currency;
  for (const source of sources) {
    if (source.currency !== currency) {
      throw new HttpError(
        400,
        "Cannot consolidate invoices with different currencies",
        undefined,
        "VALIDATION_FAILED",
      );
    }
  }

  const invoiceId = db.transaction(() => {
    const id = crypto.randomBytes(16).toString("hex");
    const number = generateDraftNumber();

    const today = todayIso();
    const { tags, custom_fields, ...kept } = keptFromDrafts(sources, today);

    // Flatten items in source order, re-numbering sort_order across the merge.
    const itemRows: InvoiceWithItems["items"] = [];
    let sortOrder = 0;
    for (const source of sources) {
      for (const item of source.items) {
        itemRows.push({ ...item, sort_order: sortOrder++ });
      }
    }

    const { discount_type, discount_value } =
      data.discount_type === undefined
        ? kept
        : { discount_type: data.discount_type || null, discount_value: data.discount_value ?? 0 };

    // The merged invoice is priced as one, from the prices it stores, so that a
    // credit note takes back the same amounts: net ones, or the gross ones they
    // were entered with when all of the drafts include tax.
    const inclusive = !!kept.prices_include_tax;
    const { totals, lines } = priceDocument(
      itemRows.map((item) => ({
        quantity: item.quantity,
        unit_price: inclusive ? grossUnitPrice(item.unit_price, item.tax_rate) : item.unit_price,
        tax_rate: item.tax_rate,
        tax_rates: item.taxes.map((tax) => tax.tax_rate),
      })),
      discount_type,
      discount_value,
      { pricesIncludeTax: inclusive },
    );

    // Whoever was to get one of the drafts gets the merged one.
    const emailTo = sources.some((s) => s.email_to)
      ? [...new Set(sources.flatMap((s) => s.recipients))].join(", ")
      : null;
    // Dated today, it has the rate of a draft from today, else the one a new
    // invoice starts with. A rate of 1 means that nobody gave the draft one.
    const sameDay = sources.find((s) => s.issue_date === today && s.exchange_rate !== 1);

    db.run(
      `INSERT INTO invoices (id, invoice_number, customer_id, status, type, issue_date, due_date,
       service_date, service_period_start, service_period_end,
       subtotal, tax_total, discount_type, discount_value, discount_amount, total,
       cash_discount_type, cash_discount_value, cash_discount_days, prices_include_tax,
       notes, payment_terms, currency, exchange_rate, locale, template_id, email_to, operation_kind, tax_rounding)
       VALUES (?, ?, ?, 'draft', 'invoice', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rate')`,
      [
        id,
        number,
        data.customer_id,
        today,
        kept.due_date,
        kept.service_date,
        kept.service_period_start,
        kept.service_period_end,
        totals.subtotal,
        totals.tax_total,
        discount_type,
        discount_value,
        totals.discount_amount,
        totals.total,
        kept.cash_discount_type,
        kept.cash_discount_value,
        kept.cash_discount_days,
        kept.prices_include_tax,
        kept.notes,
        kept.payment_terms,
        currency,
        resolveExchangeRate(currency, sameDay?.exchange_rate),
        kept.locale,
        kept.template_id,
        emailTo,
        kept.operation_kind,
      ],
    );

    const itemStmt = db.prepare(
      `INSERT INTO invoice_items (id, invoice_id, kind, product_id, description, quantity, unit_price,
       unit, tax_id, tax_rate, tax_amount, line_total, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const itemIds = itemRows.map((item, i) => {
      const itemId = crypto.randomBytes(16).toString("hex");
      itemStmt.run(
        itemId,
        id,
        item.kind,
        item.product_id,
        item.description,
        item.quantity,
        item.unit_price,
        item.unit,
        item.tax_id,
        item.tax_rate,
        lines[i].tax_amount,
        lines[i].line_total,
        item.sort_order,
      );
      copyLineTaxes("invoice", item.id, itemId, lines[i]);
      return itemId;
    });
    storeFields("invoices", [id], [custom_fields]);
    storeFields(
      "invoice_items",
      itemIds,
      itemRows.map((item) => item.custom_fields),
    );
    setItemTags(id, "invoice", tags);
    mergeAttachments(order, id);

    const groupId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO invoice_groups (id, name, consolidated_invoice_id) VALUES (?, ?, ?)", [
      groupId,
      sources.map((s) => s.invoice_number).join(", "),
      id,
    ]);
    const memberStmt = db.prepare(
      "INSERT INTO invoice_group_members (group_id, invoice_id) VALUES (?, ?)",
    );
    for (const source of sources) memberStmt.run(groupId, source.id);
    // A recurring invoice goes on copying its template, so that one stays.
    for (const source of sources) if (!isRepeated(source.id)) deleteInvoice(source.id, by);

    return id;
  })();

  return getInvoice(invoiceId)!;
}

export function getNextNumber(): string {
  return generateInvoiceNumber();
}

export function listInvoicesForExport(
  params: InvoiceFilterParams,
): (Invoice & CustomFieldValues & { customer_name: string })[] {
  const db = getDb();
  const { where, queryParams } = buildInvoiceFilters(params);

  const rows = db
    .query(
      `SELECT i.*, c.name as customer_name FROM invoices i
       LEFT JOIN customers c ON i.customer_id = c.id
       ${where} ORDER BY i.created_at DESC`,
    )
    .all(...queryParams) as (Invoice & { customer_name: string })[];
  return rows.map(withCustomFields);
}

/** Which lines of the invoice a partial credit note reverses, and how much of each. */
export interface CreditNoteLine {
  item_id: string;
  quantity: number;
}

/**
 * The first line of a credit note's notes. "Gutschrift" is the legal name of a self-billed invoice in
 * Germany (§ 14 UStG) and Austria (§ 11 UStG), so what the customer reads says "Rechnungskorrektur".
 * In Spain a correction has to say that it is one.
 */
const REFERENCE_NOTE: Record<string, (number: string) => string> = {
  en: (number) => `Credit note for invoice ${number}`,
  tr: (number) => `${number} numaralı faturanın alacak dekontu`,
  es: (number) => `Nota de crédito (factura rectificativa) de la factura ${number}`,
  de: (number) => `Rechnungskorrektur zur Rechnung ${number}`,
  fr: (number) => `Avoir sur la facture ${number}`,
};

export function createCreditNote(
  invoiceId: string,
  options: { items?: CreditNoteLine[]; reason?: string } = {},
): { success: true; data: InvoiceWithItems } | { success: false; error: string } {
  const source = getInvoice(invoiceId);
  if (!source || source.deleted_at) return { success: false, error: "Invoice not found" };
  if (source.status === "written_off") return { success: false, error: UNDO_WRITE_OFF_FIRST };
  if (!["sent", "partially_paid", "paid", "overdue", "complete"].includes(source.status)) {
    return {
      success: false,
      error:
        "Credit notes can only be created from sent, partially paid, paid, overdue, or complete invoices",
    };
  }

  // A partial credit note reverses only the chosen items, each up to its invoiced quantity.
  let lines = source.items.map((item) => ({ item, quantity: item.quantity }));
  if (options.items) {
    if (options.items.length === 0) {
      return { success: false, error: "Choose at least one line to credit" };
    }
    const byId = new Map(source.items.filter(isItem).map((item) => [item.id, item]));
    // A line may be named more than once; its quantities count together.
    const asked = new Map<string, number>();
    lines = [];
    for (const line of options.items) {
      const item = byId.get(line.item_id);
      if (!item) return { success: false, error: "A line to credit is not on this invoice" };
      const total = (asked.get(item.id) ?? 0) + line.quantity;
      asked.set(item.id, total);
      // The margin is for sums such as 0.1 + 0.2, which is a little over 0.3.
      if (!(line.quantity > 0) || total > Math.abs(item.quantity) + 1e-9) {
        return {
          success: false,
          error: `The quantity to credit for "${item.description}" must be above 0 and at most ${Math.abs(item.quantity)}`,
        };
      }
      // Keep the line's sign, so a negative line is reversed the same way as in a full credit.
      lines.push({ item, quantity: Math.sign(item.quantity || 1) * line.quantity });
    }
  }

  // A fixed document discount shrinks with the share of the invoice being credited.
  let discountValue = source.discount_value;
  if (options.items && source.discount_type === "amount" && discountValue) {
    const net = (rows: { item: (typeof source.items)[number]; quantity: number }[]) =>
      rows.reduce((sum, r) => sum + Math.abs(r.quantity * r.item.unit_price), 0);
    const full = net(source.items.map((item) => ({ item, quantity: item.quantity })));
    discountValue = full > 0 ? round2(discountValue * (net(lines) / full)) : 0;
  }

  const reason = options.reason?.trim();
  const locale = source.locale || source.customer?.language || getSetting("locale") || "en";
  const referenceNote = REFERENCE_NOTE[locale.slice(0, 2).toLowerCase()] ?? REFERENCE_NOTE.en;
  const reference = referenceNote(source.invoice_number);
  // Tax-inclusive lines are credited from their gross prices, so the credit
  // note's total mirrors the invoice's to the cent.
  const inclusive = !!source.prices_include_tax;
  const note: CreateInvoiceData = {
    customer_id: source.customer_id,
    type: "credit_note",
    reference_invoice_id: source.id,
    invoice_number: generateCreditNoteNumber(source.customer?.name ?? null),
    issue_date: todayIso(),
    due_date: null,
    // The credit note corrects the same supply, so it keeps its date.
    service_date: source.service_date,
    service_period_start: source.service_period_start,
    service_period_end: source.service_period_end,
    // The full stop is for templates that print the notes as one line.
    notes: reason ? `${reference}.\n${reason}` : reference,
    currency: source.currency,
    // Same rate and document discount as the invoice, so the credit note
    // reverses exactly what was charged.
    exchange_rate: source.exchange_rate,
    discount_type: source.discount_type,
    discount_value: discountValue,
    locale: source.locale,
    template_id: source.template_id,
    email_to: source.email_to,
    prices_include_tax: inclusive,
    // And the same rounding, or the VAT would be cents away from the invoice's.
    tax_rounding: source.tax_rounding,
    operation_kind: source.operation_kind,
    custom_fields: source.custom_fields,
    items: lines.map(({ item, quantity }) => ({
      kind: item.kind,
      product_id: item.product_id,
      description: item.description,
      quantity,
      unit_price: -(inclusive ? grossUnitPrice(item.unit_price, item.tax_rate) : item.unit_price),
      unit: item.unit,
      tax_id: item.tax_id,
      tax_rate: item.tax_rate,
      taxes: item.taxes,
      sort_order: item.sort_order,
      custom_fields: item.custom_fields,
    })),
  };
  const data = getDb()
    .transaction(() => {
      const creditNote = createInvoice(note);
      // A full credit note takes back the invoice's stored amounts, so no odd cent
      // stays open. A line at another rate than the invoice's is left as it was
      // worked out.
      const mirrors =
        !options.items &&
        creditNote.items.every((item, i) => item.tax_rate === source.items[i].tax_rate);
      if (mirrors) {
        storeAmounts(
          creditNote.id,
          creditNote.items.map((item, i) => ({
            ...item,
            line_total: 0 - source.items[i].line_total,
            tax_amount: 0 - source.items[i].tax_amount,
            taxes: item.taxes.map((tax, k) => ({
              ...tax,
              tax_amount: 0 - (source.items[i].taxes[k]?.tax_amount ?? 0),
            })),
          })),
          {
            subtotal: 0 - source.subtotal,
            discount_amount: 0 - source.discount_amount,
            tax_total: 0 - source.tax_total,
            total: 0 - source.total,
          },
        );
      }
      // Goes by the stored total, so it comes after everything that sets the amounts.
      refuseOverCredit(creditNote.id, "all");
      return getInvoice(creditNote.id)!;
    })
    .immediate();

  return { success: true, data };
}

/** The number and date of the invoice a credit note corrects, null when it names none. */
export function correctedInvoice(
  id: string | null,
): { number: string; issue_date: string | null } | null {
  if (!id) return null;
  return getDb()
    .query("SELECT invoice_number AS number, issue_date FROM invoices WHERE id = ?")
    .get(id) as { number: string; issue_date: string | null } | null;
}

export function listCreditNotes(
  invoiceId: string,
): (Invoice & CustomFieldValues & { customer_name: string })[] {
  const db = getDb();
  const rows = db
    .query(
      `SELECT i.*, c.name as customer_name FROM invoices i
       LEFT JOIN customers c ON i.customer_id = c.id
       WHERE i.reference_invoice_id = ? AND i.type = 'credit_note' AND i.deleted_at IS NULL
       ORDER BY i.created_at DESC`,
    )
    .all(invoiceId) as (Invoice & { customer_name: string })[];
  return rows.map(withCustomFields);
}

export function getNextCreditNoteNumber(): string {
  return generateCreditNoteNumber();
}

/**
 * Stamp a public-link view: set last_viewed_at always, first_viewed_at once.
 * Deliberately does NOT touch updated_at — a view isn't an edit. Returns whether
 * this was the first time the invoice was viewed (for one-shot notifications).
 */
export function recordInvoiceView(invoiceId: string): { isFirstView: boolean } {
  const db = getDb();
  const row = db.query("SELECT first_viewed_at FROM invoices WHERE id = ?").get(invoiceId) as {
    first_viewed_at: string | null;
  } | null;
  const isFirstView = !row?.first_viewed_at;
  if (isFirstView) {
    db.run(
      "UPDATE invoices SET first_viewed_at = datetime('now'), last_viewed_at = datetime('now') WHERE id = ?",
      [invoiceId],
    );
  } else {
    db.run("UPDATE invoices SET last_viewed_at = datetime('now') WHERE id = ?", [invoiceId]);
  }
  return { isFirstView };
}

export function getInvoiceByShareToken(shareToken: string): InvoiceWithItems | null {
  const inPortal = openedByPortalLink("invoice", shareToken);
  const invoice = getDb()
    .query(
      `SELECT id, status FROM invoices
       WHERE deleted_at IS NULL
         AND ((id = $id AND unpublished_at IS NULL) OR (share_token = $token AND is_published = 1))`,
    )
    .get({ $id: inPortal, $token: shareToken }) as { id: string; status: string } | null;

  if (!invoice) return null;
  if (!SHAREABLE_STATUSES.includes(invoice.status)) return null;

  return getInvoice(invoice.id);
}
