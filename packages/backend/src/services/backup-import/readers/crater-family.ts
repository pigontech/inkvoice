// Crater and InvoiceShelf (a fork of Crater 6.0.6) share their schema:
// customers with addresses, items, tax types, invoices with items and taxes,
// payments, estimates, recurring invoices and expenses. This module reads it
// into the common model; crater.ts and invoiceshelf.ts set what differs.

import type { FieldPlace, FieldType } from "../../../types/custom-field";
import type { ForeignField, ForeignValue } from "../../custom-fields.service";
import type {
  SourceAddress,
  SourceCompany,
  SourceCompanyData,
  SourceCustomer,
  SourceDiscount,
  SourceExpense,
  SourceInfo,
  SourceInvoice,
  SourceLine,
  SourcePayment,
  SourceProduct,
  SourceQuote,
  SourceRecurring,
  SourceTax,
  SourceWarning,
} from "../model";
import { type ParsedDump, rowsOf } from "../sql-dump";
import type { ZipEntryInfo } from "../zip-reader";
import {
  bool,
  cents,
  col,
  groupBy,
  htmlToText,
  id,
  indexBy,
  isoDate,
  morphName,
  num,
  type Row,
  str,
} from "./values";

/** The tables the importer reads. Everything else in the dump is skipped. */
export const CRATER_FAMILY_TABLES = new Set([
  "migrations",
  "settings",
  "companies",
  "company_settings",
  "currencies",
  "countries",
  "customers",
  "addresses",
  "units",
  "items",
  "tax_types",
  "taxes",
  "invoices",
  "invoice_items",
  "payments",
  "payment_allocations",
  "customer_payments",
  "customer_payment_allocations",
  "payment_methods",
  "estimates",
  "estimate_items",
  "recurring_invoices",
  "expenses",
  "expense_categories",
  "media",
  "custom_fields",
  "custom_field_values",
]);

/** Tables InvoiceShelf 3.x renamed (2026_09_27_190911_rename_customer_payment_storage). */
export const RENAMED_TABLES: Record<string, string> = {
  payments: "customer_payments",
  payment_allocations: "customer_payment_allocations",
};

/** The name a table has in this dump: its InvoiceShelf 3.x name when the dump has that. */
export function tableName(dump: ParsedDump, table: string): string {
  const renamed = RENAMED_TABLES[table];
  return renamed && dump.allTables.has(renamed) ? renamed : table;
}

/** Everything the readers look rows up by, built once per backup. */
export class CraterFamilyData {
  readonly rows: (table: string) => Row[];
  private cache = new Map<string, Row[]>();
  private currencies: Map<string, Row> | null = null;

  constructor(
    readonly dump: ParsedDump,
    readonly info: SourceInfo,
  ) {
    this.rows = (table: string) => {
      let r = this.cache.get(table);
      if (!r) {
        r = rowsOf(dump, tableName(dump, table));
        this.cache.set(table, r);
      }
      return r;
    };
  }

  forCompany(table: string, companyId: string): Row[] {
    return this.rows(table).filter((r) => id(r.company_id) === companyId);
  }

  currencyCode(currencyId: string | null): string | null {
    if (!currencyId) return null;
    this.currencies ??= indexBy(this.rows("currencies"));
    const row = this.currencies.get(currencyId);
    return row ? (str(row.code)?.toUpperCase() ?? null) : null;
  }

  companySetting(companyId: string, option: string): string | null {
    const row = this.rows("company_settings").find(
      (r) => id(r.company_id) === companyId && str(r.option) === option,
    );
    return row ? str(row.value) : null;
  }
}

export function readCompanies(data: CraterFamilyData): SourceCompany[] {
  return data.rows("companies").map((row) => {
    const companyId = id(row.id)!;
    const count = (table: string) => data.forCompany(table, companyId).length;
    return {
      id: companyId,
      name: str(row.name) ?? `Company ${companyId}`,
      currency: data.currencyCode(data.companySetting(companyId, "currency")),
      key: (str(row.unique_hash) ?? str(row.slug) ?? companyId).slice(0, 12),
      counts: {
        customers: count("customers"),
        invoices: count("invoices"),
        quotes: count("estimates"),
        expenses: count("expenses"),
      },
    };
  });
}

// ---- Custom fields ----------------------------------------------------------

/** Inkvoice's types for theirs. A time of day has none, and neither has a date with one. */
const FIELD_TYPES: Record<string, FieldType | null> = {
  switch: "checkbox",
  number: "number",
  date: "date",
  time: null,
  datetime: null,
  dropdown: "select",
  url: "url",
};

const FIELD_PLACES: Record<string, FieldPlace | undefined> = {
  customer: "customer",
  invoice: "document",
  estimate: "document",
  recurring_invoice: "document",
  invoice_item: "line_item",
  estimate_item: "line_item",
};

const fieldType = (type: string | null) => (type ?? "").toLowerCase();

/** The choices of a dropdown: JSON with a list of texts, or of objects with a name. */
function fieldOptions(value: Row[string]): string[] {
  try {
    const options = JSON.parse(str(value) ?? "[]") as unknown;
    if (!Array.isArray(options)) return [];
    return options
      .map((option) => (option && typeof option === "object" ? option.name : option))
      .filter((option) => option !== null && option !== undefined)
      .map((option) => String(option).trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readField(row: Row): ForeignField {
  const theirs = fieldType(str(row.type));
  const type = theirs in FIELD_TYPES ? FIELD_TYPES[theirs] : "text";
  return {
    label: str(row.label) ?? str(row.name) ?? "Field",
    type,
    options: type === "select" ? fieldOptions(row.options) : undefined,
  };
}

function readFields(data: CraterFamilyData, companyId: string): SourceCompanyData["customFields"] {
  return [...data.forCompany("custom_fields", companyId)]
    .sort((a, b) => num(a.order) - num(b.order) || num(a.id) - num(b.id))
    .flatMap((row) => {
      const place = FIELD_PLACES[morphName(row.model_type)];
      return place ? [{ ...readField(row), place }] : [];
    });
}

function fieldValues(data: CraterFamilyData, companyId: string) {
  const fields = indexBy(data.forCompany("custom_fields", companyId));
  const byOwner = new Map<string, ForeignValue[]>();
  for (const v of data.forCompany("custom_field_values", companyId)) {
    const field = fields.get(id(v.custom_field_id) ?? "");
    if (!field) continue;
    const type = fieldType(str(v.type) ?? str(field.type));
    let text: string | null;
    if (type === "switch") text = bool(v.boolean_answer) ? "Yes" : "No";
    else if (type === "number") text = str(v.number_answer);
    else if (type === "date") text = isoDate(v.date_answer);
    else if (type === "time") text = str(v.time_answer);
    else if (type === "datetime") text = str(v.date_time_answer);
    else text = str(v.string_answer);
    if (text === null) continue;
    const value =
      type === "switch" ? bool(v.boolean_answer) : type === "number" ? num(v.number_answer) : text;
    const key = `${morphName(v.custom_field_valuable_type)}:${id(v.custom_field_valuable_id)}`;
    const list = byOwner.get(key) ?? [];
    list.push({ ...readField(field), value, text });
    byOwner.set(key, list);
  }
  return (kind: string, ownerId: string) => byOwner.get(`${kind}:${ownerId}`) ?? [];
}

// ---- Taxes and lines ----------------------------------------------------------

function readTax(row: Row): SourceTax {
  const fixed = (str(row.calculation_type) ?? "").toLowerCase() === "fixed";
  return {
    name: str(row.name) ?? "Tax",
    percent: num(row.percent),
    compound: bool(row.compound_tax),
    fixedAmount: fixed ? cents(row.fixed_amount) : null,
    amount: cents(row.amount),
  };
}

function readDiscount(row: Row): SourceDiscount | null {
  const amount = cents(row.discount_val);
  if (amount === 0) return null;
  const type = (str(row.discount_type) ?? "").toLowerCase();
  return type === "percentage"
    ? { type: "percentage", value: num(row.discount), amount }
    : { type: "amount", value: amount, amount };
}

function readLines(
  itemRows: Row[],
  taxesByItem: Map<string, Row[]>,
  unitNames: Map<string, Row>,
  products: Map<string, Row>,
  customFields: (lineId: string) => ForeignValue[],
): SourceLine[] {
  return [...itemRows]
    .sort((a, b) => num(a.id) - num(b.id))
    .map((row) => {
      const productId = id(row.item_id);
      const product = productId ? products.get(productId) : undefined;
      const unitFromProduct = product ? unitNames.get(id(product.unit_id) ?? "") : undefined;
      return {
        name: str(row.name) ?? "Item",
        description: htmlToText(str(row.description)),
        quantity: num(row.quantity),
        unitPrice: cents(row.price),
        unit: str(row.unit_name) ?? (unitFromProduct ? str(unitFromProduct.name) : null),
        productId: product ? productId : null,
        discount: cents(row.discount_val),
        taxes: (taxesByItem.get(id(row.id)!) ?? []).map(readTax),
        total: cents(row.total),
        customFields: customFields(id(row.id)!),
      };
    });
}

// ---- Company data -------------------------------------------------------------

function readAddress(row: Row | undefined, countries: Map<string, Row>): SourceAddress | null {
  if (!row) return null;
  const country = countries.get(id(row.country_id) ?? "");
  const address: SourceAddress = {
    name: str(row.name),
    line1: str(col(row, "address_street_1", "address_line_1")),
    line2: str(col(row, "address_street_2", "address_line_2")),
    city: str(row.city),
    state: str(row.state),
    postalCode: str(row.zip),
    country: country ? (str(country.code)?.toUpperCase() ?? null) : null,
    countryName: country ? str(country.name) : null,
    phone: str(row.phone),
  };
  const hasAny = [address.line1, address.line2, address.city, address.state, address.postalCode]
    .concat(address.country)
    .some((v) => v);
  return hasAny ? address : null;
}

/** The day in a column, or else the day the row was made. */
const dateOf = (row: Row, column: string) =>
  isoDate(row[column]) ?? isoDate(row.created_at) ?? "1970-01-01";

function invoiceStatus(row: Row): SourceInvoice["status"] {
  const status = (str(row.status) ?? "").toUpperCase();
  if (status === "DRAFT") return "draft";
  if (status === "VOID" || status === "VOIDED" || status === "CANCELLED") return "void";
  return "sent";
}

function quoteStatus(row: Row): SourceQuote["status"] {
  const status = (str(row.status) ?? "").toUpperCase();
  if (status === "DRAFT") return "draft";
  if (status === "ACCEPTED") return "accepted";
  if (status === "REJECTED") return "rejected";
  if (status === "EXPIRED") return "expired";
  return "sent";
}

/** The files the app kept, by "<media id>/<file name>". A full backup holds the whole app. */
function storedFiles(entries: ZipEntryInfo[]): Map<string, ZipEntryInfo[]> {
  const out = new Map<string, ZipEntryInfo[]>();
  for (const e of entries) {
    if (e.isDirectory || !e.name.includes("storage/app/")) continue;
    const key = e.name.split("/").slice(-2).join("/");
    const same = out.get(key);
    if (same) same.push(e);
    else out.set(key, [e]);
  }
  return out;
}

/**
 * The receipt file of an expense inside the zip. The media library keeps a
 * file at "<disk root>/<media id>/<file name>", and the zip holds the app
 * folder under its absolute path (var/www/storage/app/public/12/x.png).
 */
function findReceipt(
  media: Row | undefined,
  files: Map<string, ZipEntryInfo[]>,
): { path: string; name: string } | null {
  if (!media) return null;
  const file = str(media.file_name);
  const mediaId = id(media.id);
  if (!file || !mediaId) return null;
  const candidates = files.get(`${mediaId}/${file}`);
  if (!candidates) return null;
  const disk = str(media.disk) === "local" ? "storage/app/" : "storage/app/public/";
  const best = candidates.find((e) => e.name.endsWith(`${disk}${mediaId}/${file}`));
  return { path: (best ?? candidates[0]).name, name: file };
}

export function readCompanyData(
  data: CraterFamilyData,
  company: SourceCompany,
  zipEntries: ZipEntryInfo[],
): SourceCompanyData {
  const companyId = company.id;
  const warnings: SourceWarning[] = [];
  const rows = (table: string) => data.forCompany(table, companyId);
  const countries = indexBy(data.rows("countries"));
  const units = indexBy(data.rows("units"));
  const productRows = indexBy(rows("items"));
  const methods = indexBy(data.rows("payment_methods"));
  const customFields = fieldValues(data, companyId);
  const invoiceLineFields = (lineId: string) => customFields("invoice_item", lineId);
  const estimateLineFields = (lineId: string) => customFields("estimate_item", lineId);
  const currency = (currencyId: Row[string]) =>
    data.currencyCode(id(currencyId)) ?? company.currency;

  // Taxes hang off documents, their lines and products.
  const taxRows = data.rows("taxes");
  const taxesByLine = groupBy(
    taxRows.filter((t) => id(t.invoice_item_id) !== null),
    "invoice_item_id",
  );
  const taxesByEstimateLine = groupBy(
    taxRows.filter((t) => id(t.estimate_item_id) !== null),
    "estimate_item_id",
  );
  const docTaxes = (column: string) =>
    groupBy(
      taxRows.filter(
        (t) =>
          id(t[column]) !== null &&
          id(t.invoice_item_id) === null &&
          id(t.estimate_item_id) === null,
      ),
      column,
    );
  const invoiceTaxes = docTaxes("invoice_id");
  const estimateTaxes = docTaxes("estimate_id");
  const recurringTaxes = docTaxes("recurring_invoice_id");
  const productTaxes = groupBy(
    taxRows.filter((t) => id(t.item_id) !== null && id(t.invoice_item_id) === null),
    "item_id",
  );

  // ---- Customers
  const addressesByCustomer = groupBy(
    data.rows("addresses").filter((a) => id(a.customer_id) !== null),
    "customer_id",
  );
  const customers: SourceCustomer[] = rows("customers").map((row) => {
    const customerId = id(row.id)!;
    const addresses = addressesByCustomer.get(customerId) ?? [];
    const ofType = (type: string) =>
      addresses.find((a) => (str(a.type) ?? "").toLowerCase() === type);
    return {
      id: customerId,
      name: str(row.name) ?? str(row.company_name) ?? `Customer ${customerId}`,
      companyName: str(row.company_name),
      contactName: str(row.contact_name),
      email: str(row.email),
      phone: str(row.phone),
      website: str(row.website),
      taxId: str(row.tax_id),
      currency: currency(row.currency_id),
      billing: readAddress(ofType("billing"), countries),
      shipping: readAddress(ofType("shipping"), countries),
      customFields: customFields("customer", customerId),
    };
  });

  // ---- Products
  const products: SourceProduct[] = rows("items").map((row) => ({
    id: id(row.id)!,
    name: str(row.name) ?? "Item",
    description: htmlToText(str(row.description)),
    price: cents(row.price),
    unit: (() => {
      const unit = units.get(id(row.unit_id) ?? "");
      return unit ? str(unit.name) : null;
    })(),
    taxes: (productTaxes.get(id(row.id)!) ?? []).map(readTax),
  }));

  // ---- Payments
  const paymentRows = rows("payments");
  const paymentsById = indexBy(paymentRows);
  const toPayment = (payment: Row, amount: number): SourcePayment => {
    const method = methods.get(id(payment.payment_method_id) ?? "");
    return {
      number: str(payment.payment_number),
      date: dateOf(payment, "payment_date"),
      amount,
      method: method ? str(method.name) : null,
      notes: htmlToText(str(payment.notes)),
      // InvoiceShelf 3.x may name the model customer_payment.
      customFields: [
        ...customFields("payment", id(payment.id) ?? ""),
        ...customFields("customer_payment", id(payment.id) ?? ""),
      ],
    };
  };
  const paymentsByInvoice = new Map<string, SourcePayment[]>();
  const addPayment = (invoiceId: string, p: SourcePayment) => {
    const list = paymentsByInvoice.get(invoiceId) ?? [];
    list.push(p);
    paymentsByInvoice.set(invoiceId, list);
  };
  if (data.info.paymentShape === "allocations") {
    const linked = new Set<string>();
    for (const alloc of data.rows("payment_allocations")) {
      const payment = paymentsById.get(id(alloc.payment_id) ?? "");
      const invoiceId = id(alloc.invoice_id);
      if (!payment || !invoiceId) continue;
      linked.add(id(payment.id)!);
      addPayment(invoiceId, toPayment(payment, cents(alloc.amount)));
    }
    const unlinked = paymentRows.filter((p) => !linked.has(id(p.id)!));
    if (unlinked.length > 0) warnings.push({ code: "unlinked_payments", count: unlinked.length });
  } else {
    let unlinked = 0;
    for (const payment of paymentRows) {
      const invoiceId = id(payment.invoice_id);
      if (!invoiceId) {
        unlinked++;
        continue;
      }
      addPayment(invoiceId, toPayment(payment, cents(payment.amount)));
    }
    if (unlinked > 0) warnings.push({ code: "unlinked_payments", count: unlinked });
  }

  // ---- Invoices
  const lineRows = data.rows("invoice_items");
  const linesByInvoice = groupBy(
    lineRows.filter((l) => id(l.invoice_id) !== null),
    "invoice_id",
  );
  const linesByRecurring = groupBy(
    lineRows.filter((l) => id(l.invoice_id) === null && id(l.recurring_invoice_id) !== null),
    "recurring_invoice_id",
  );

  const documentBase = (row: Row, kind: string, lines: SourceLine[], taxes: Row[]) => {
    const docId = id(row.id)!;
    return {
      id: docId,
      customerId: id(col(row, "customer_id", "user_id")),
      currency: currency(row.currency_id),
      exchangeRate: num(row.exchange_rate) || 1,
      notes: htmlToText(str(row.notes)),
      taxPerItem: (str(row.tax_per_item) ?? "NO").toUpperCase() === "YES",
      taxIncluded: bool(row.tax_included),
      discount: readDiscount(row),
      lines,
      taxes: taxes.map(readTax),
      subtotal: cents(row.sub_total),
      tax: cents(row.tax),
      total: cents(row.total),
      customFields: customFields(kind, docId),
    };
  };

  const invoices: SourceInvoice[] = [];
  for (const row of rows("invoices")) {
    const invoiceId = id(row.id)!;
    // InvoiceShelf 3.x keeps credit notes in the invoices table. Any credit note
    // that is not void lowers the invoice's due amount there, a draft too, so it
    // comes over as issued.
    const isCreditNote = (str(row.type) ?? "INVOICE").toUpperCase() === "CREDIT_NOTE";
    const status = invoiceStatus(row);
    const lines = readLines(
      linesByInvoice.get(invoiceId) ?? [],
      taxesByLine,
      units,
      productRows,
      invoiceLineFields,
    );
    invoices.push({
      ...documentBase(row, "invoice", lines, invoiceTaxes.get(invoiceId) ?? []),
      number: str(row.invoice_number) ?? `INV-${invoiceId}`,
      creditFor: isCreditNote ? id(row.related_invoice_id) : null,
      isCreditNote,
      date: dateOf(row, "invoice_date"),
      dueDate: isCreditNote ? null : isoDate(row.due_date),
      status: isCreditNote && status === "draft" ? "sent" : status,
      dueAmount: isCreditNote ? 0 : cents(row.due_amount),
      payments: (paymentsByInvoice.get(invoiceId) ?? []).sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
    });
  }

  // ---- Estimates
  const linesByEstimate = groupBy(data.rows("estimate_items"), "estimate_id");
  const quotes: SourceQuote[] = rows("estimates").map((row) => {
    const estimateId = id(row.id)!;
    const lines = readLines(
      linesByEstimate.get(estimateId) ?? [],
      taxesByEstimateLine,
      units,
      productRows,
      estimateLineFields,
    );
    return {
      ...documentBase(row, "estimate", lines, estimateTaxes.get(estimateId) ?? []),
      number: str(row.estimate_number) ?? `EST-${estimateId}`,
      date: dateOf(row, "estimate_date"),
      validUntil: isoDate(row.expiry_date),
      status: quoteStatus(row),
    };
  });

  // ---- Recurring invoices
  const invoicesBySchedule = groupBy(rows("invoices"), "recurring_invoice_id");
  const recurring: SourceRecurring[] = rows("recurring_invoices").map((row) => {
    const recurringId = id(row.id)!;
    const lines = readLines(
      linesByRecurring.get(recurringId) ?? [],
      taxesByLine,
      units,
      productRows,
      invoiceLineFields,
    );
    const status = (str(row.status) ?? "ACTIVE").toUpperCase();
    const limitBy = (str(row.limit_by) ?? "NONE").toUpperCase();
    return {
      ...documentBase(row, "recurring_invoice", lines, recurringTaxes.get(recurringId) ?? []),
      number: `REC-${recurringId}`,
      date: dateOf(row, "starts_at"),
      frequency: str(row.frequency) ?? "",
      nextRun: isoDate(row.next_invoice_at),
      endDate: limitBy === "DATE" ? isoDate(row.limit_date) : null,
      // Counted as the source does: the invoices this schedule has made so far.
      runsLeft:
        limitBy === "COUNT"
          ? Math.max(
              0,
              Math.trunc(num(row.limit_count)) - (invoicesBySchedule.get(recurringId)?.length ?? 0),
            )
          : null,
      status: status === "COMPLETED" ? "completed" : status === "ON_HOLD" ? "paused" : "active",
      sendAutomatically: bool(row.send_automatically),
    };
  });

  // ---- Expenses
  const categories = indexBy(data.rows("expense_categories"));
  const receipts = new Map<string, Row>();
  for (const m of data.rows("media")) {
    if (morphName(m.model_type) !== "expense") continue;
    const collection = str(m.collection_name);
    if (collection && collection !== "receipts") continue;
    receipts.set(id(m.model_id)!, m);
  }
  const files = storedFiles(zipEntries);
  let missingReceipts = 0;
  const expenses: SourceExpense[] = rows("expenses").map((row) => {
    const expenseId = id(row.id)!;
    const category = categories.get(id(row.expense_category_id) ?? "");
    const receipt = findReceipt(receipts.get(expenseId), files);
    if (receipts.has(expenseId) && !receipt) missingReceipts++;
    return {
      id: expenseId,
      number: str(row.expense_number),
      date: dateOf(row, "expense_date"),
      amount: cents(row.amount),
      currency: currency(row.currency_id),
      exchangeRate: num(row.exchange_rate) || 1,
      category: category ? str(category.name) : null,
      customerId: id(col(row, "customer_id", "user_id")),
      notes: htmlToText(str(row.notes)),
      customFields: customFields("expense", expenseId),
      receiptPath: receipt?.path ?? null,
      receiptName: receipt?.name ?? null,
    };
  });

  if (missingReceipts > 0) warnings.push({ code: "missing_receipt", count: missingReceipts });

  return {
    company,
    customFields: readFields(data, companyId),
    customers,
    products,
    invoices,
    quotes,
    recurring,
    expenses,
    warnings,
  };
}
