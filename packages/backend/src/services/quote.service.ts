import crypto from "node:crypto";
import { getDb } from "../database/connection";
import type { PaginatedResponse } from "../types/common";
import type { CustomFieldValues, FieldValue } from "../types/custom-field";
import type { InvoiceWithItems } from "../types/invoice";
import type {
  Quote,
  QuoteItem,
  QuoteKind,
  QuoteStatus,
  QuoteWithItems,
  RelatedQuote,
} from "../types/quote";
import { round2 } from "../utils/currency";
import { earliestToday, moveWithIssueDate, todayIso } from "../utils/date";
import { HttpError } from "../utils/http-error";
import { generateProformaNumber, generateQuoteNumber } from "../utils/invoice-number";
import { isCounted, type LineKind } from "../utils/line-kinds";
import { dueDateFor } from "../utils/payment-terms";
import { type StoredTaxLine, storedLineTaxes, taxByRate } from "../utils/tax-calculator";
import {
  fieldMatches,
  fieldsFromCustomer,
  keptLineFields,
  replaceFields,
  storeFields,
  withCustomFields,
} from "./custom-fields.service";
import { usesMarkdown } from "./document-text";
import { newDocumentCurrency } from "./exchange-rate.service";
import {
  copyLines,
  createInvoice,
  entryLines,
  getInvoice,
  linesToStore,
  priceLines,
  type SavedLine,
  storeAmounts,
  storeLineTaxes,
} from "./invoice.service";
import { documentTaxSummary, withLineTaxes } from "./line-taxes";
import { currentInvoices, onCurrentInvoice } from "./merged-drafts";
import { openedByPortalLink } from "./portal.service";
import {
  chooseOptions,
  isOpenQuote,
  isWithoutChoice,
  linesToInvoice,
  priceQuoteLines,
  type QuoteChoice,
  totalWithOptions,
} from "./quote-options";
import { getSetting } from "./settings.service";
import { getTagsForItem, getTagsForItems, setItemTags } from "./tag.service";
import { type ResolvedLineTax, resolveLineTax } from "./tax.service";

interface QuoteFilterParams {
  /**
   * "quote", "proforma" or "all". Without it only quotes: a client from before
   * pro forma invoices would show them as quotes that nobody can accept.
   */
  kind?: string;
  status?: string;
  customer_id?: string;
  from?: string;
  to?: string;
  search?: string;
  /** Comma-separated tag names; matches quotes with any of them. */
  tags?: string;
  /** ISO timestamp; returns only rows changed at/after it (integration polling). */
  updated_since?: string;
}

interface QuoteListParams extends QuoteFilterParams {
  page: number;
  limit: number;
}

interface CreateQuoteData {
  /** A quote unless it says otherwise. An update can't change it. */
  kind?: QuoteKind;
  /** The quote a pro forma invoice is made from. */
  from_quote_id?: string | null;
  customer_id: string;
  issue_date: string;
  valid_until?: string | null;
  /** Date of supply: one date, a period, or both, as on invoices. */
  service_date?: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
  quote_number?: string;
  notes?: string | null;
  currency?: string;
  discount_type?: string | null;
  discount_value?: number;
  locale?: string | null;
  template_id?: string | null;
  /**
   * Unit prices are gross: the tax is taken out of them. Lines are stored net.
   * The number is what a stored document has: 1 with the net prices of its lines.
   */
  prices_include_tax?: boolean | 0 | 1;
  tags?: string[];
  /** Values of custom fields by key, as on invoices. */
  custom_fields?: Record<string, FieldValue>;
  items: {
    /** An item unless it says otherwise, as on invoices. */
    kind?: LineKind;
    product_id?: string | null;
    description: string;
    quantity: number;
    unit_price: number;
    unit?: string;
    /** A tax definition; a combined tax gives the line each of its taxes. */
    tax_id?: string | null;
    tax_rate?: number;
    /** A combined tax's parts, as GET returns them in `taxes`. */
    taxes?: { tax_id?: string | null; tax_rate?: number | null }[] | null;
    sort_order?: number;
    /** The customer can take the item or leave it; see quote-options.ts. */
    is_optional?: boolean | 0 | 1;
    custom_fields?: Record<string, FieldValue>;
  }[];
}

/** Whether a quote's last day has ended, for a customer in any time zone. */
export function isQuoteOver(quote: Pick<Quote, "valid_until">, now = new Date()): boolean {
  return !!quote.valid_until && quote.valid_until < earliestToday(now);
}

/**
 * Marks the open quotes that are over (see `isQuoteOver`) as expired, and
 * returns how many. A pro forma invoice stays open: a customer who pays a day
 * late still gets their invoice.
 */
export function autoExpireQuotes(now = new Date()): number {
  return getDb().run(
    "UPDATE quotes SET status = 'expired', updated_at = datetime('now') WHERE kind = 'quote' AND status IN ('draft', 'sent') AND valid_until IS NOT NULL AND valid_until < ? AND deleted_at IS NULL",
    [earliestToday(now)],
  ).changes;
}

function buildQuoteFilters(params: QuoteFilterParams): {
  where: string;
  queryParams: string[];
} {
  const conditions: string[] = ["q.deleted_at IS NULL"];
  const queryParams: string[] = [];

  const kind = params.kind || "quote";
  if (kind !== "all") {
    conditions.push("q.kind = ?");
    queryParams.push(kind);
  }
  if (params.status) {
    conditions.push("q.status = ?");
    queryParams.push(params.status);
  }
  if (params.customer_id) {
    conditions.push("q.customer_id = ?");
    queryParams.push(params.customer_id);
  }
  if (params.from) {
    conditions.push("q.issue_date >= ?");
    queryParams.push(params.from);
  }
  if (params.to) {
    conditions.push("q.issue_date <= ?");
    queryParams.push(params.to);
  }
  if (params.search) {
    // Match the customer name too, so searching "Acme" surfaces Acme's
    // quotes. Queries using this filter must LEFT JOIN customers c.
    conditions.push(
      `(q.quote_number LIKE ? OR c.name LIKE ? OR ${fieldMatches("q.custom_values")}
        OR q.id IN (SELECT l.quote_id FROM quote_items l
                    WHERE l.custom_values IS NOT NULL AND ${fieldMatches("l.custom_values")}))`,
    );
    queryParams.push(...Array(4).fill(`%${params.search}%`));
  }
  if (params.updated_since) {
    conditions.push("q.updated_at >= ?");
    queryParams.push(params.updated_since);
  }
  if (params.tags) {
    const names = params.tags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (names.length > 0) {
      conditions.push(
        `EXISTS (
           SELECT 1 FROM item_tags it
           JOIN tags tg ON tg.id = it.tag_id
           WHERE it.item_type = 'quote' AND it.item_id = q.id
             AND LOWER(tg.name) IN (${names.map(() => "?").join(",")})
         )`,
      );
      queryParams.push(...names.map((n) => n.toLowerCase()));
    }
  }

  return { where: `WHERE ${conditions.join(" AND ")}`, queryParams };
}

/**
 * Refuses a quote number another quote has. The column is unique over every
 * quote, the trash included, so a clash would otherwise fail as a server error.
 */
function assertQuoteNumberFree(quoteNumber: string, exceptId = ""): void {
  const taken = getDb()
    .query("SELECT 1 FROM quotes WHERE quote_number = ? AND id != ?")
    .get(quoteNumber, exceptId);
  if (taken) {
    throw new HttpError(
      409,
      "Quote number already in use",
      { quote_number: ["Quote number already in use"] },
      "CONFLICT",
    );
  }
}

const QUOTE_STATUSES: QuoteStatus[] = [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "expired",
  "converted",
];

export interface QuoteCounts {
  /** Quotes that match the filters, per status. A status filter is not applied. */
  by_status: Record<QuoteStatus, number>;
  /** Everything of the asked kind outside the trash, with no other filter applied. */
  total: number;
  /** The same for quotes and for pro forma invoices, whichever kind was asked for. */
  by_kind: Record<QuoteKind, number>;
}

/**
 * The numbers behind the quote list's status tabs: how many quotes each tab
 * holds under the other filters in effect, and how big the whole list is.
 */
export function countQuotes(
  params: Omit<QuoteFilterParams, "status" | "updated_since">,
): QuoteCounts {
  const db = getDb();
  autoExpireQuotes();

  const { where, queryParams } = buildQuoteFilters({
    kind: params.kind,
    customer_id: params.customer_id,
    from: params.from,
    to: params.to,
    search: params.search,
    tags: params.tags,
  });
  const rows = db
    .query(
      `SELECT q.status, COUNT(*) as count FROM quotes q
     LEFT JOIN customers c ON q.customer_id = c.id ${where} GROUP BY q.status`,
    )
    .all(...queryParams) as { status: string; count: number }[];
  const by_status = Object.fromEntries(QUOTE_STATUSES.map((s) => [s, 0])) as Record<
    QuoteStatus,
    number
  >;
  for (const row of rows) {
    if (row.status in by_status) by_status[row.status as QuoteStatus] = row.count;
  }

  const kinds = db
    .query("SELECT kind, COUNT(*) as count FROM quotes WHERE deleted_at IS NULL GROUP BY kind")
    .all() as { kind: QuoteKind; count: number }[];
  const by_kind: Record<QuoteKind, number> = { quote: 0, proforma: 0 };
  for (const { kind, count } of kinds) by_kind[kind] = count;
  const totals: Record<string, number> = { ...by_kind, all: by_kind.quote + by_kind.proforma };
  return { by_status, total: totals[params.kind || "quote"] ?? 0, by_kind };
}

export function listQuotes(
  params: QuoteListParams,
): PaginatedResponse<Quote & CustomFieldValues & { customer_name: string; tags: string[] }> {
  const db = getDb();

  // Auto-expire quotes past their valid_until date
  autoExpireQuotes();

  const { page, limit } = params;
  const offset = (page - 1) * limit;
  const { where, queryParams } = buildQuoteFilters(params);

  const countRow = db
    .query(
      `SELECT COUNT(*) as count FROM quotes q
     LEFT JOIN customers c ON q.customer_id = c.id ${where}`,
    )
    .get(...queryParams) as { count: number };

  const items = db
    .query(
      `SELECT q.*, c.name as customer_name FROM quotes q
     LEFT JOIN customers c ON q.customer_id = c.id
     ${where} ORDER BY q.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...queryParams, limit, offset) as (Quote & { customer_name: string })[];

  const tags = getTagsForItems(
    items.map((q) => q.id),
    "quote",
  );

  return {
    items: onCurrentInvoice(items, "converted_invoice_id").map((item) => ({
      ...withCustomFields(item),
      tags: tags.get(item.id) ?? [],
    })),
    total: countRow.count,
    page,
    limit,
    totalPages: Math.ceil(countRow.count / limit),
  };
}

export function getQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const row = db
    .query(
      `SELECT q.*, c.name as customer_name, c.email as customer_email, c.id as cust_id,
       c.language as customer_language
     FROM quotes q LEFT JOIN customers c ON q.customer_id = c.id WHERE q.id = ?`,
    )
    .get(id) as
    | (Quote & {
        customer_name: string;
        customer_email: string | null;
        cust_id: string;
        customer_language: string | null;
      })
    | null;

  if (!row) return null;
  const [quote] = onCurrentInvoice([row], "converted_invoice_id");

  const items = withLineTaxes(
    "quote",
    db
      .query("SELECT * FROM quote_items WHERE quote_id = ? ORDER BY sort_order, created_at")
      .all(id) as QuoteItem[],
  ).map(withCustomFields);

  const full = {
    ...withCustomFields(quote),
    markdown: Number(usesMarkdown(quote)),
    items,
    tax_summary: documentTaxSummary(items.filter(isCounted), quote.discount_amount),
    total_with_options: null,
    ...relatedQuotes(quote),
    tags: getTagsForItem(id, "quote"),
    customer: {
      id: quote.cust_id,
      name: quote.customer_name,
      email: quote.customer_email,
      language: quote.customer_language,
    },
  };
  return { ...full, total_with_options: totalWithOptions(full) };
}

/** The quote a pro forma invoice was made from, and the pro formas of a quote. */
function relatedQuotes({
  id,
  from_quote_id,
}: Pick<Quote, "id" | "from_quote_id">): Pick<QuoteWithItems, "from_quote" | "proformas"> {
  const related = getDb()
    .query(
      `SELECT id, quote_number, status FROM quotes
       WHERE (id = $from OR from_quote_id = $id) AND deleted_at IS NULL
       ORDER BY created_at, rowid`,
    )
    .all({ $from: from_quote_id, $id: id }) as RelatedQuote[];
  return {
    from_quote: related.find((quote) => quote.id === from_quote_id) ?? null,
    proformas: related.filter((quote) => quote.id !== from_quote_id),
  };
}

const notForProforma = (message: string) =>
  new HttpError(400, message, undefined, "NOT_FOR_PROFORMA");

/** Only a quote is an offer, so only a quote has lines the customer can leave out. */
function assertNoOptions(kind: QuoteKind | undefined, items: CreateQuoteData["items"]): void {
  if (kind === "proforma" && items.some((item) => item.is_optional)) {
    throw notForProforma("A pro forma invoice can't have optional lines.");
  }
}

/**
 * The lines of an update with the options they were: a client that knows none,
 * such as an older version of the app, sends an option back as an ordinary line.
 */
function keptOptions<T extends { description: string; is_optional?: boolean | 0 | 1 }>(
  lines: T[],
  saved: { description: string; is_optional: number }[],
): T[] {
  const left = [...saved];
  return lines.map((line) => {
    const at = left.findIndex((s) => s.description.trim() === line.description.trim());
    const [before] = at < 0 ? [] : left.splice(at, 1);
    return { ...line, is_optional: line.is_optional ?? !!before?.is_optional };
  });
}

/** Stores a quote's lines, priced by priceLines, with their combined taxes' parts. */
function insertQuoteItems(
  quoteId: string,
  items: ReturnType<typeof linesToStore<CreateQuoteData["items"][number]>>,
  taxes: ResolvedLineTax[],
  lines: ReturnType<typeof priceLines>["lines"],
  saved: SavedLine[] = [],
): void {
  const itemStmt = getDb().prepare(
    `INSERT INTO quote_items (id, quote_id, kind, product_id, description, quantity, unit_price,
     unit, tax_id, tax_rate, tax_amount, line_total, sort_order, is_optional)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const itemIds = items.map((item, i) => {
    const itemId = crypto.randomBytes(16).toString("hex");
    itemStmt.run(
      itemId,
      quoteId,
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
      item.is_optional ? 1 : 0,
    );
    return itemId;
  });
  storeLineTaxes("quote", itemIds, taxes, lines);
  storeFields("quote_items", itemIds, keptLineFields(items, saved));
}

export function createQuote(data: CreateQuoteData): QuoteWithItems {
  const db = getDb();
  const ownNumber = data.quote_number?.trim();
  const kind = data.kind ?? "quote";
  assertNoOptions(kind, data.items);

  const id = db.transaction(() => {
    if (ownNumber) assertQuoteNumberFree(ownNumber);
    const quoteId = crypto.randomBytes(16).toString("hex");
    const quoteNumber = ownNumber || nextNumber(kind, customerName(data.customer_id));

    // Totals use the same rate each line is stored with. Tax-inclusive lines
    // are stored net, as on invoices.
    const items = linesToStore(data);
    const taxes = items.map((item) => resolveLineTax(item, "definition"));
    const { totals, lines, inclusive } = priceQuoteLines(items, taxes, data);

    db.run(
      `INSERT INTO quotes (id, kind, from_quote_id, quote_number, customer_id, status,
       issue_date, valid_until, service_date, service_period_start, service_period_end,
       subtotal, tax_total, discount_type, discount_value, discount_amount,
       total, notes, currency, locale, template_id, prices_include_tax)
       VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        quoteId,
        kind,
        data.from_quote_id || null,
        quoteNumber,
        data.customer_id,
        data.issue_date,
        data.valid_until || null,
        data.service_date || null,
        data.service_period_start || null,
        data.service_period_end || null,
        totals.subtotal,
        totals.tax_total,
        data.discount_type || null,
        data.discount_value ?? 0,
        totals.discount_amount,
        totals.total,
        data.notes || null,
        data.currency || newDocumentCurrency(data.customer_id),
        data.locale || null,
        data.template_id || null,
        inclusive ? 1 : 0,
      ],
    );
    insertQuoteItems(quoteId, items, taxes, lines);
    storeFields("quotes", [quoteId], [data.custom_fields ?? fieldsFromCustomer(data.customer_id)]);

    return quoteId;
  })();

  if (data.tags) setItemTags(id, "quote", data.tags);

  return getQuote(id)!;
}

export function updateQuote(id: string, data: CreateQuoteData): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query(
      `SELECT id, kind, status, quote_number, currency, service_date, service_period_start,
              service_period_end
       FROM quotes WHERE id = ? AND deleted_at IS NULL`,
    )
    .get(id) as {
    id: string;
    kind: QuoteKind;
    status: string;
    quote_number: string;
    currency: string;
    service_date: string | null;
    service_period_start: string | null;
    service_period_end: string | null;
  } | null;
  if (!existing || existing.status !== "draft") return null;
  if (data.kind && data.kind !== existing.kind) {
    throw new HttpError(
      400,
      "A quote can't become a pro forma invoice by editing it, or the other way round.",
      { kind: ["Can't be changed"] },
      "KIND_FIXED",
    );
  }
  assertNoOptions(existing.kind, data.items);

  // A body without a number keeps the stored one, as one without a currency does.
  const quoteNumber = data.quote_number?.trim() || existing.quote_number;

  // The service date fields are replaced together, as on invoices: a body
  // without any of them keeps the stored ones (older clients do not send
  // them), a body with any of them sets all three.
  const service =
    data.service_date === undefined &&
    data.service_period_start === undefined &&
    data.service_period_end === undefined
      ? existing
      : data;

  db.transaction(() => {
    if (quoteNumber !== existing.quote_number) assertQuoteNumberFree(quoteNumber, id);

    // Totals use the same rate each line is stored with. A body without
    // prices_include_tax holds net prices, and so does one with the 0 or 1 of GET.
    const saved = db
      .query(
        "SELECT kind, description, custom_values, is_optional FROM quote_items WHERE quote_id = ? ORDER BY sort_order, created_at",
      )
      .all(id) as (SavedLine & { is_optional: number })[];
    const items = keptOptions(linesToStore(data, saved), saved);
    const taxes = items.map((item) => resolveLineTax(item, "definition"));
    const { totals, lines, inclusive } = priceQuoteLines(items, taxes, data);

    db.run(
      `UPDATE quotes SET quote_number = ?, customer_id = ?, issue_date = ?, valid_until = ?,
       service_date = ?, service_period_start = ?, service_period_end = ?,
       subtotal = ?, tax_total = ?, discount_type = ?, discount_value = ?,
       discount_amount = ?, total = ?, notes = ?,
       currency = ?, locale = ?, template_id = ?, prices_include_tax = ?,
       issued_locale = NULL, markdown = NULL, customer_fields = NULL, updated_at = datetime('now') WHERE id = ?`,
      [
        quoteNumber,
        data.customer_id,
        data.issue_date,
        data.valid_until || null,
        service.service_date || null,
        service.service_period_start || null,
        service.service_period_end || null,
        totals.subtotal,
        totals.tax_total,
        data.discount_type || null,
        data.discount_value ?? 0,
        totals.discount_amount,
        totals.total,
        data.notes || null,
        data.currency || existing.currency,
        data.locale || null,
        data.template_id || null,
        inclusive ? 1 : 0,
        id,
      ],
    );

    // Replace items. The FK cascades to their taxes too; deleting them
    // explicitly keeps it true on a connection opened without foreign_keys.
    db.run(
      "DELETE FROM quote_item_taxes WHERE quote_item_id IN (SELECT id FROM quote_items WHERE quote_id = ?)",
      [id],
    );
    db.run("DELETE FROM quote_items WHERE quote_id = ?", [id]);
    insertQuoteItems(id, items, taxes, lines, saved);
    replaceFields("quotes", id, data.custom_fields);
  })();

  if (data.tags) setItemTags(id, "quote", data.tags);

  return getQuote(id)!;
}

export function deleteQuote(id: string): { success: boolean; error?: string } {
  const db = getDb();
  const existing = db
    .query("SELECT id FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { id: string } | null;
  if (!existing) return { success: false, error: "Quote not found" };

  db.run(
    "UPDATE quotes SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
    [id],
  );
  return { success: true };
}

export function publishQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status, share_token FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string; share_token: string | null } | null;
  if (!existing || !["draft", "sent"].includes(existing.status)) return null;

  const shareToken = existing.share_token || crypto.randomBytes(16).toString("hex");
  db.run(
    "UPDATE quotes SET is_published = 1, share_token = ?, updated_at = datetime('now') WHERE id = ?",
    [shareToken, id],
  );
  return getQuote(id);
}

/**
 * The share token the quote publishes with, created now when it has none.
 * Nothing is published: the public page still answers only once it is.
 */
export function ensureShareToken(id: string): string | null {
  const db = getDb();
  const row = db
    .query("SELECT share_token FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { share_token: string | null } | null;
  if (!row) return null;
  if (row.share_token) return row.share_token;
  db.run("UPDATE quotes SET share_token = ? WHERE id = ? AND share_token IS NULL", [
    crypto.randomBytes(16).toString("hex"),
    id,
  ]);
  const saved = db.query("SELECT share_token FROM quotes WHERE id = ?").get(id) as {
    share_token: string | null;
  };
  return saved.share_token;
}

export function sendQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  const existing = db
    .query("SELECT status FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string } | null;
  if (!existing || existing.status !== "draft") return null;

  db.run("UPDATE quotes SET status = 'sent', updated_at = datetime('now') WHERE id = ?", [id]);
  return getQuote(id);
}

/**
 * Notes that a quote went out: now, and to whom. `sentTo` holds the email's To
 * and CC addresses; without any, the quote was marked as sent without an email.
 */
export function recordQuoteSent(id: string, sentTo: string[] = []): void {
  getDb().run(
    "UPDATE quotes SET sent_at = datetime('now'), sent_to = ?, updated_at = datetime('now') WHERE id = ?",
    [sentTo.join(", ") || null, id],
  );
}

/** Nobody accepts or rejects a pro forma invoice: it is paid, and then invoiced. */
function assertCanBeAnswered(id: string): void {
  const row = getDb().query("SELECT kind FROM quotes WHERE id = ?").get(id) as {
    kind: QuoteKind;
  } | null;
  if (row?.kind === "proforma") {
    throw notForProforma(
      "A pro forma invoice can't be accepted or rejected. Turn it into an invoice instead.",
    );
  }
}

/**
 * Accepts a quote with the options that were chosen, none unless `choice` says
 * so. From then on the choice and the total stay. Throws an HttpError for a
 * choice the quote doesn't have.
 */
export function acceptQuote(id: string, choice: QuoteChoice = {}): QuoteWithItems | null {
  const db = getDb();
  assertCanBeAnswered(id);
  return db.transaction(() => {
    const quote = getQuote(id);
    if (!quote || quote.deleted_at || !isOpenQuote(quote)) return null;

    const accepted = chooseOptions(quote, choice);
    if (accepted !== quote) storeChoice(accepted);
    db.run("UPDATE quotes SET status = 'accepted', updated_at = datetime('now') WHERE id = ?", [
      id,
    ]);
    return getQuote(id);
  })();
}

/** Stores which options were chosen, with the amounts that follow from it. */
function storeChoice(quote: QuoteWithItems): void {
  const db = getDb();
  for (const item of quote.items) {
    db.run("UPDATE quote_items SET is_selected = ?, line_total = ?, tax_amount = ? WHERE id = ?", [
      item.is_selected,
      item.line_total,
      item.tax_amount,
      item.id,
    ]);
    for (const tax of item.taxes) {
      db.run(
        `UPDATE quote_item_taxes SET taxable_amount = ?, tax_amount = ?
         WHERE quote_item_id = ? AND tax_definition_id = ?`,
        [item.line_total, tax.tax_amount, item.id, tax.tax_id],
      );
    }
  }
  db.run(
    "UPDATE quotes SET subtotal = ?, discount_amount = ?, tax_total = ?, total = ? WHERE id = ?",
    [quote.subtotal, quote.discount_amount, quote.tax_total, quote.total, quote.id],
  );
}

export function rejectQuote(id: string): QuoteWithItems | null {
  const db = getDb();
  assertCanBeAnswered(id);
  const existing = db
    .query("SELECT status FROM quotes WHERE id = ? AND deleted_at IS NULL")
    .get(id) as { status: string } | null;
  if (!existing || !["sent", "draft"].includes(existing.status)) return null;

  db.run("UPDATE quotes SET status = 'rejected', updated_at = datetime('now') WHERE id = ?", [id]);
  return getQuote(id);
}

export function duplicateQuote(id: string): QuoteWithItems | null {
  const existing = getQuote(id);
  if (!existing) return null;

  // The service date is not copied: a duplicate offers a new supply. It is
  // valid for as long as the original was, counted from today.
  const today = todayIso();
  const inclusive = !!existing.prices_include_tax;
  return createQuote({
    kind: existing.kind,
    customer_id: existing.customer_id,
    issue_date: today,
    valid_until: existing.valid_until
      ? moveWithIssueDate(existing.valid_until, existing.issue_date, today)
      : null,
    notes: existing.notes,
    currency: existing.currency,
    locale: existing.locale,
    discount_type: existing.discount_type,
    discount_value: existing.discount_value,
    template_id: existing.template_id,
    prices_include_tax: inclusive,
    tags: existing.tags,
    custom_fields: existing.custom_fields,
    items: entryLines(existing.items, inclusive).map((line, i) => ({
      ...line,
      is_optional: !!existing.items[i].is_optional,
    })),
  });
}

/**
 * A pro forma invoice for a quote, with the lines its invoice would get. The
 * notes and the last day stay behind: they speak of an offer.
 */
export function createProformaFromQuote(
  quoteId: string,
): { success: true; data: QuoteWithItems } | { success: false; error: string } {
  const quote = getQuote(quoteId);
  if (!quote) return { success: false, error: "Quote not found" };
  const refusal = notConvertible(quote);
  if (refusal) return { success: false, error: refusal };

  const inclusive = !!quote.prices_include_tax;
  const proforma = createQuote({
    kind: "proforma",
    from_quote_id: quote.id,
    customer_id: quote.customer_id,
    issue_date: todayIso(),
    service_date: quote.service_date,
    service_period_start: quote.service_period_start,
    service_period_end: quote.service_period_end,
    currency: quote.currency,
    locale: quote.locale,
    discount_type: quote.discount_type,
    discount_value: quote.discount_value,
    template_id: quote.template_id,
    prices_include_tax: inclusive,
    tags: quote.tags,
    custom_fields: quote.custom_fields,
    items: entryLines(linesToInvoice(quote), inclusive),
  });
  return { success: true, data: proforma };
}

/** Whether the invoice a quote was converted to went out: a draft is still the business's own affair. */
export function isInvoiceIssued({ converted_invoice_id }: Pick<Quote, "converted_invoice_id">) {
  return !!getDb()
    .query(
      `SELECT 1 FROM invoices
       WHERE id = ? AND deleted_at IS NULL AND status NOT IN ('draft', 'voided')`,
    )
    .get(converted_invoice_id);
}

class ConversionConflict extends Error {}

const alreadyConverted = ({ kind }: Pick<Quote, "kind">) =>
  kind === "proforma"
    ? "This pro forma invoice has already been converted"
    : "Quote has already been converted";

/** Why no invoice can be made from a quote, or null. */
function notConvertible(quote: QuoteWithItems): string | null {
  if (quote.status === "converted") return alreadyConverted(quote);
  if (quote.status === "rejected" || quote.status === "expired") {
    return `Cannot convert a ${quote.status} quote`;
  }
  if (isWithoutChoice(quote)) return "None of the options of this quote is chosen";
  return null;
}

/** The notes of an invoice made from a quote: the quote's, or else those of a new invoice. */
function invoiceNotes(quote: QuoteWithItems): string | null {
  return quote.notes?.trim() ? quote.notes : getSetting("default_notes") || null;
}

export function convertToInvoice(
  quoteId: string,
):
  | { success: true; data: { quote: QuoteWithItems; invoice_id: string } }
  | { success: false; error: string } {
  const db = getDb();
  const existing = getQuote(quoteId);
  if (!existing) return { success: false, error: "Quote not found" };
  const refusal = notConvertible(existing);
  if (refusal) return { success: false, error: refusal };

  // Create the invoice and mark the quote in one transaction. The update only
  // matches a quote still open for conversion, so converting it twice at
  // once yields one invoice; the other attempt rolls back.
  const inclusive = !!existing.prices_include_tax;
  // A quote has no payment terms, so the invoice starts with the default ones.
  const issueDate = todayIso();
  const terms = getSetting("default_payment_terms") || null;
  const convert = db.transaction(() => {
    const invoice = createInvoice({
      customer_id: existing.customer_id,
      issue_date: issueDate,
      due_date: dueDateFor(issueDate, terms),
      payment_terms: terms,
      service_date: existing.service_date,
      service_period_start: existing.service_period_start,
      service_period_end: existing.service_period_end,
      notes: invoiceNotes(existing),
      currency: existing.currency,
      locale: existing.locale,
      discount_type: existing.discount_type,
      discount_value: existing.discount_value,
      template_id: existing.template_id,
      prices_include_tax: inclusive,
      tags: existing.tags,
      custom_fields: existing.custom_fields,
      items: entryLines(linesToInvoice(existing), inclusive),
    });

    const claim = db.run(
      "UPDATE quotes SET status = 'converted', converted_invoice_id = ?, updated_at = datetime('now') WHERE id = ? AND status NOT IN ('converted', 'rejected', 'expired')",
      [invoice.id, quoteId],
    );
    if (claim.changes !== 1) throw new ConversionConflict();
    // The quote behind a pro forma is the same deal, so it is invoiced now too.
    db.run(
      `UPDATE quotes SET status = 'converted', converted_invoice_id = ?, updated_at = datetime('now')
       WHERE id = ? AND status IN ('draft', 'sent', 'accepted')`,
      [invoice.id, existing.from_quote_id],
    );
    return invoice.id;
  });

  let invoiceId: string;
  try {
    invoiceId = convert();
  } catch (err) {
    if (err instanceof ConversionConflict) {
      return { success: false, error: alreadyConverted(existing) };
    }
    throw err;
  }
  const updatedQuote = getQuote(quoteId)!;
  return { success: true, data: { quote: updatedQuote, invoice_id: invoiceId } };
}

export interface QuoteInstalmentInput {
  value: number;
  unit: "percent" | "amount";
  due_offset_days: number;
  label?: string;
}

export interface QuoteInstalmentRow {
  id: string;
  quote_id: string;
  invoice_id: string;
  seq: number;
  percent: number;
  label: string;
  due_date: string;
}

function addDays(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split("T")[0];
}

/**
 * A quote's instalments, each with the invoice it is on now. `total` is the
 * instalment's own: once its draft was merged and deleted for good, only its
 * share of the quote tells.
 */
export function listQuoteInstalments(
  quoteId: string,
): (QuoteInstalmentRow & { invoice_number: string; total: number; status: string })[] {
  const rows = getDb()
    .query(
      `SELECT qi.*, i.total, q.total AS quote_total, EXISTS (
         SELECT 1 FROM invoice_groups g WHERE g.consolidated_invoice_id = i.id) AS on_merged
       FROM quote_instalments qi
       JOIN invoices i ON i.id = qi.invoice_id
       JOIN quotes q ON q.id = qi.quote_id
       WHERE qi.quote_id = ? ORDER BY qi.seq ASC`,
    )
    .all(quoteId) as (QuoteInstalmentRow & {
    total: number;
    quote_total: number;
    on_merged: number;
  })[];
  const current = currentInvoices(rows.map((row) => row.invoice_id));
  return rows.map(({ quote_total, on_merged, ...row }) => {
    const { id, invoice_number, status } = current.get(row.invoice_id)!;
    const total = on_merged ? round2((quote_total * row.percent) / 100) : row.total;
    return { ...row, invoice_id: id, invoice_number, status, total };
  });
}

const FALLBACK_LABELS = ["Deposit", "Stage 2", "Stage 3", "Stage 4", "Stage 5"];

/**
 * The unit price that makes a line come to `amount`: in cents where that
 * works out, otherwise with as many decimals as it takes.
 */
function unitPriceFor(amount: number, quantity: number): number {
  if (!quantity) return 0;
  const exact = amount / quantity;
  for (const decimals of [2, 4, 6]) {
    const price = Number(exact.toFixed(decimals));
    if (round2(price * quantity) === amount) return price;
  }
  return exact;
}

/** The amounts of the one invoice the whole quote would make. */
function wholeInvoice(
  items: ReturnType<typeof entryLines>,
  quote: Pick<QuoteWithItems, "discount_type" | "discount_value" | "prices_include_tax">,
) {
  const taxes = items.map((item) => resolveLineTax(item, "definition"));
  const { totals, lines } = priceLines(items, taxes, {
    discount_type: quote.discount_type,
    discount_value: quote.discount_value,
    prices_include_tax: !!quote.prices_include_tax,
  });
  return {
    ...totals,
    items: lines.map((line, i) => ({
      line_total: line.line_total,
      tax_amount: line.tax_amount,
      tax_rate: taxes[i].rate,
      taxes: taxes[i].parts?.map((part, k) => ({
        tax_rate: part.rate,
        tax_amount: line.tax_amounts[k],
      })),
    })),
  };
}

/**
 * Gives the last instalment what the others left of the whole invoice: per
 * line, of the discount and of the tax at each rate. Each invoice rounds its
 * own tax, so three thirds of 100.00 at 20 % would otherwise charge 20.01.
 */
function settleLastInstalment(
  invoices: InvoiceWithItems[],
  whole: ReturnType<typeof wholeInvoice>,
): void {
  const last = invoices[invoices.length - 1];
  const earlier = invoices.slice(0, -1);
  const rest = (total: number, of: (invoice: InvoiceWithItems) => number) =>
    round2(total - earlier.reduce((sum, invoice) => sum + of(invoice), 0));

  const items = last.items.map((item, i) => ({
    ...item,
    line_total: rest(whole.items[i].line_total, (inv) => inv.items[i].line_total),
  }));
  const discount = rest(whole.discount_amount, (inv) => inv.discount_amount);

  const taxAt = (lines: StoredTaxLine[], discountAmount: number, rate: number) =>
    taxByRate(lines, discountAmount).find((r) => r.rate === rate)?.tax ?? 0;
  for (const { rate, tax } of taxByRate(whole.items, whole.discount_amount)) {
    const missing = round2(
      rest(tax, (inv) => taxAt(inv.items, inv.discount_amount, rate)) -
        taxAt(items, discount, rate),
    );
    if (missing === 0) continue;
    // The largest line at this rate takes the odd cents.
    const taxed = items.filter((item) => storedLineTaxes(item).some((t) => t.tax_rate === rate));
    const line = taxed.reduce((a, b) => (Math.abs(b.line_total) > Math.abs(a.line_total) ? b : a));
    line.tax_amount = round2(line.tax_amount + missing);
    const part = line.taxes?.find((t) => t.tax_rate === rate);
    if (part) part.tax_amount = round2(part.tax_amount + missing);
  }

  storeAmounts(last.id, items, {
    subtotal: rest(whole.subtotal, (inv) => inv.subtotal),
    discount_amount: discount,
    tax_total: rest(whole.tax_total, (inv) => inv.tax_total),
    total: rest(whole.total, (inv) => inv.total),
  });
}

export function convertQuoteToInvoices(
  quoteId: string,
  instalments: QuoteInstalmentInput[],
):
  | {
      success: true;
      data: {
        quote: QuoteWithItems;
        invoices: {
          id: string;
          invoice_number: string;
          total: number;
          due_date: string;
          label: string;
        }[];
      };
    }
  | { success: false; error: string } {
  const db = getDb();
  const existing = getQuote(quoteId);
  if (!existing) return { success: false, error: "Quote not found" };
  if (existing.kind === "proforma") {
    throw notForProforma("A pro forma invoice becomes one invoice, not several.");
  }
  const refusal = notConvertible(existing);
  if (refusal) return { success: false, error: refusal };
  if (!instalments.length) return { success: false, error: "At least one instalment is required" };

  // Resolve each instalment to a percentage of the quote total. An amount
  // keeps its exact share: 6.43 % of 7,777 would be 500.06, not 500.
  const percentages: number[] = instalments.map((inst) =>
    inst.unit === "amount" ? (inst.value / existing.total) * 100 : inst.value,
  );
  const sum = round2(percentages.reduce((a, b) => a + b, 0));
  if (Math.abs(sum - 100) > 0.01) return { success: false, error: "Instalments must total 100%" };
  if (percentages.some((p) => p <= 0))
    return { success: false, error: "Each instalment must be greater than 0" };

  const today = todayIso();
  // Tax-inclusive quotes split their gross prices, so each invoice stays
  // tax-inclusive like the quote.
  const inclusive = !!existing.prices_include_tax;
  const quoteLines = entryLines(linesToInvoice(existing), inclusive);
  const whole = wholeInvoice(quoteLines, existing);

  const invoices: {
    id: string;
    invoice_number: string;
    label: string;
    dueDate: string;
    percent: number;
  }[] = [];

  // The share invoiced so far, as each instalment is made. The last one ends
  // at the whole quote.
  let invoiced = 0;
  db.transaction(() => {
    instalments.forEach((inst, idx) => {
      const pct = percentages[idx];
      const before = invoiced;
      invoiced = idx === instalments.length - 1 ? 1 : before + pct / 100;
      // What this instalment takes of an amount. Rounding the running total,
      // not each share, makes the shares add up to the amount.
      const shareOf = (amount: number) =>
        round2(round2(amount * invoiced) - round2(amount * before));
      const label =
        inst.label?.trim() ||
        (idx === instalments.length - 1
          ? "Final"
          : FALLBACK_LABELS[idx] || `Instalment ${idx + 1}`);
      const dueDate = addDays(today, inst.due_offset_days);

      // Scale each quote line by this instalment's share. Discount is carried
      // proportionally: a percentage discount scales with the subtotal, an
      // amount discount is scaled by the same share.
      const scaledDiscountValue =
        existing.discount_type === "amount"
          ? shareOf(existing.discount_value)
          : existing.discount_value;

      const items = quoteLines.map((item, i) => ({
        ...item,
        unit_price: unitPriceFor(shareOf(item.quantity * item.unit_price), item.quantity),
        sort_order: i,
      }));

      const invoice = createInvoice({
        customer_id: existing.customer_id,
        issue_date: today,
        due_date: dueDate,
        service_date: existing.service_date,
        service_period_start: existing.service_period_start,
        service_period_end: existing.service_period_end,
        notes: invoiceNotes(existing),
        currency: existing.currency,
        locale: existing.locale,
        discount_type: existing.discount_type,
        discount_value: scaledDiscountValue,
        template_id: existing.template_id,
        prices_include_tax: inclusive,
        tags: existing.tags,
        custom_fields: existing.custom_fields,
        items,
      });

      invoices.push({
        id: invoice.id,
        invoice_number: invoice.invoice_number,
        label,
        dueDate,
        percent: round2(pct),
      });
    });

    settleLastInstalment(
      invoices.map((inv) => getInvoice(inv.id)!),
      whole,
    );

    const insertStmt = db.prepare(
      "INSERT INTO quote_instalments (id, quote_id, invoice_id, seq, percent, label, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    invoices.forEach((inv, idx) => {
      insertStmt.run(
        crypto.randomBytes(16).toString("hex"),
        quoteId,
        inv.id,
        idx + 1,
        inv.percent,
        inv.label,
        inv.dueDate,
      );
    });

    db.run(
      "UPDATE quotes SET status = 'converted', converted_invoice_id = ?, updated_at = datetime('now') WHERE id = ?",
      [invoices[0].id, quoteId],
    );
  })();

  const updatedQuote = getQuote(quoteId)!;
  return {
    success: true,
    data: {
      quote: updatedQuote,
      invoices: invoices.map((inv) => {
        const full = getInvoice(inv.id)!;
        return {
          id: inv.id,
          invoice_number: full.invoice_number,
          total: full.total,
          due_date: full.due_date || inv.dueDate,
          label: inv.label,
        };
      }),
    },
  };
}

export function createQuoteFromInvoice(
  invoiceId: string,
): { success: true; data: QuoteWithItems } | { success: false; error: string } {
  const source = getInvoice(invoiceId);
  if (!source) return { success: false, error: "Invoice not found" };
  if (source.type === "credit_note") {
    return { success: false, error: "Credit notes cannot be duplicated as quotes" };
  }
  // As a duplicate, the quote offers a new supply: no service date.
  const inclusive = !!source.prices_include_tax;
  const quote = createQuote({
    customer_id: source.customer_id,
    issue_date: todayIso(),
    valid_until: null,
    notes: source.notes,
    currency: source.currency,
    locale: source.locale,
    discount_type: source.discount_type,
    discount_value: source.discount_value,
    template_id: source.template_id,
    prices_include_tax: inclusive,
    tags: source.tags,
    custom_fields: source.custom_fields,
    items: copyLines(source),
  });
  return { success: true, data: quote };
}

const nextNumber = (kind: QuoteKind, name?: string | null): string =>
  kind === "proforma" ? generateProformaNumber(name) : generateQuoteNumber(name);

/** The number the next quote or pro forma gets. Without a customer, {CUSTOMER} stays in it. */
export function getNextNumber(customerId?: string, kind: QuoteKind = "quote"): string {
  return nextNumber(kind, customerId ? customerName(customerId) : undefined);
}

function customerName(customerId: string): string | null {
  const customer = getDb().query("SELECT name FROM customers WHERE id = ?").get(customerId) as {
    name: string;
  } | null;
  return customer?.name ?? null;
}

/** The published quote behind a share link. One that is over is marked as expired first. */
export function getQuoteByShareToken(shareToken: string): QuoteWithItems | null {
  autoExpireQuotes();
  const inPortal = openedByPortalLink("quote", shareToken);
  const quote = getDb()
    .query(
      `SELECT id FROM quotes WHERE deleted_at IS NULL
         AND ((id = $id AND status != 'draft') OR (share_token = $token AND is_published = 1))`,
    )
    .get({ $id: inPortal, $token: shareToken }) as { id: string } | null;
  return quote && getQuote(quote.id);
}
