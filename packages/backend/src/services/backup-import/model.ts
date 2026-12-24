// The common shape every backup reader produces, whatever app the backup came
// from. Amounts are in major units (the source apps store cents), dates are
// ISO (YYYY-MM-DD) and ids are the source's own, as strings.

import type { FieldPlace } from "../../types/custom-field";
import type { ForeignField, ForeignValue } from "../custom-fields.service";

export type SourceApp = "crater" | "invoiceshelf" | "invoiceninja";

export interface SourceInfo {
  app: SourceApp;
  /** The app's version from its settings table, when it records one. */
  version: string | null;
  /** How payments link to invoices: a column on payments, or allocation rows (InvoiceShelf 3, Invoice Ninja). */
  paymentShape: "invoice_column" | "allocations";
  /** The database the dump is from; "json" for a backup that holds no dump. */
  dialect: "mysql" | "postgres" | "sqlite" | "json";
  /** Migration rows the version was told from, 0 when the backup names its version. */
  migrationCount: number;
}

export interface SourceCompany {
  id: string;
  name: string;
  currency: string | null;
  /** Stable per installation; part of the marker that recognises a schedule on re-import. */
  key: string;
  counts: { customers: number; invoices: number; quotes: number; expenses: number };
}

export interface SourceTax {
  name: string;
  /** Percent, such as 20 for 20 %. */
  percent: number;
  /** Charged on the amount plus the other taxes (a tax on tax). */
  compound: boolean;
  /** A fixed amount instead of a percent (InvoiceShelf 2.x). */
  fixedAmount: number | null;
  /** The tax this line or document carries, as the source worked it out. */
  amount: number;
  /** The VAT category of a tax of 0 %, when the source says why nothing is charged. */
  category?: "E" | "AE" | "K";
}

export interface SourceLine {
  name: string;
  description: string | null;
  quantity: number;
  unitPrice: number;
  unit: string | null;
  productId: string | null;
  /** Discount taken off this line (an amount). */
  discount: number;
  /** Taxes on this line (documents that tax per item). */
  taxes: SourceTax[];
  /** quantity × price − discount, as the source stored it. */
  total: number;
  customFields: ForeignValue[];
  /** A line without a quantity: only its text comes over. */
  textOnly?: boolean;
  /** An option of a quote, which is not in the total. */
  optional?: boolean;
}

export interface SourceDiscount {
  type: "percentage" | "amount";
  value: number;
  /** The amount the source took off. */
  amount: number;
}

export interface SourcePayment {
  number: string | null;
  date: string;
  amount: number;
  method: string | null;
  notes: string | null;
  customFields: ForeignValue[];
}

interface SourceDocument {
  id: string;
  number: string;
  customerId: string | null;
  date: string;
  currency: string | null;
  exchangeRate: number;
  /**
   * The rate may as well be the other way round, and 1 says nothing. The import
   * takes it when it is close to the one Inkvoice knows.
   */
  rateUnsure?: boolean;
  notes: string | null;
  paymentTerms?: string | null;
  taxPerItem: boolean;
  /** Also with taxes per item, the document's discount lowers the tax. */
  discountBeforeTax?: boolean;
  /** Prices include the tax (InvoiceShelf 2.x and later). */
  taxIncluded: boolean;
  discount: SourceDiscount | null;
  lines: SourceLine[];
  /** Document taxes, when the document is not taxed per item. */
  taxes: SourceTax[];
  subtotal: number;
  tax: number;
  total: number;
  customFields: ForeignValue[];
}

export interface SourceInvoice extends SourceDocument {
  /** For an InvoiceShelf 3.x credit note: the source id of the invoice it reverses. */
  creditFor: string | null;
  isCreditNote: boolean;
  dueDate: string | null;
  status: "draft" | "sent" | "void";
  /** What the source says is still owed. */
  dueAmount: number;
  payments: SourcePayment[];
  /** For a credit note: what the customer can still use of it. */
  creditLeft?: number;
}

export interface SourceQuote extends SourceDocument {
  validUntil: string | null;
  status: "draft" | "sent" | "accepted" | "rejected" | "expired" | "converted";
  /** The source id of the invoice a converted quote became. */
  invoiceId?: string | null;
}

/** How often a schedule runs: every `interval` of these. */
export interface SourceFrequency {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
}

export interface SourceRecurring extends SourceDocument {
  /** A cron expression, or how often it runs; null when the reader could not tell. */
  frequency: string | SourceFrequency | null;
  nextRun: string | null;
  endDate: string | null;
  /** Invoices still to come when the schedule stops after a number of them. */
  runsLeft: number | null;
  status: "active" | "paused" | "completed";
  sendAutomatically: boolean;
}

export interface SourceAddress {
  name: string | null;
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  /** ISO 3166-1 alpha-2. */
  country: string | null;
  countryName: string | null;
  phone: string | null;
}

export interface SourceCustomer {
  id: string;
  name: string;
  companyName: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  taxId: string | null;
  currency: string | null;
  /** More addresses that get the invoices. */
  extraEmails?: string[];
  /** Blocks of text for the customer's notes. */
  notes?: string[];
  billing: SourceAddress | null;
  shipping: SourceAddress | null;
  customFields: ForeignValue[];
}

export interface SourceProduct {
  id: string;
  name: string;
  description: string | null;
  price: number;
  unit: string | null;
  taxes: SourceTax[];
  /** Not offered any more. */
  archived?: boolean;
}

export interface SourceExpense {
  id: string;
  number: string | null;
  date: string;
  /** Without the taxes, if it has any. */
  amount: number;
  taxes?: SourceTax[];
  /** What was paid, taxes included. Left out when that is the amount. */
  total?: number;
  vendor?: string | null;
  /** To be charged to the customer. */
  billable?: boolean;
  /** The source id of the invoice it was charged on. */
  invoiceId?: string | null;
  /** More lines for its notes. */
  details?: string[];
  currency: string | null;
  exchangeRate: number;
  category: string | null;
  customerId: string | null;
  notes: string | null;
  customFields: ForeignValue[];
  /** The receipt file's path inside the backup zip, when the backup holds it. */
  receiptPath: string | null;
  receiptName: string | null;
}

export interface SourceRecurringExpense {
  id: string;
  amount: number;
  taxes: SourceTax[];
  currency: string | null;
  vendor: string | null;
  category: string | null;
  customerId: string | null;
  billable: boolean;
  notes: string | null;
  details: string[];
  frequency: SourceFrequency | null;
  nextRun: string | null;
  runsLeft: number | null;
  completed: boolean;
}

/** Money of a customer that is on no invoice yet. */
export interface SourceDeposit {
  customerId: string;
  amount: number;
  currency: string | null;
  /** The number and the date of the payment. */
  payment: string;
}

export interface SourceCompanyData {
  company: SourceCompany;
  /** The custom fields as they are set up, for the records that Inkvoice has fields for. */
  customFields: (ForeignField & { place: FieldPlace })[];
  customers: SourceCustomer[];
  products: SourceProduct[];
  invoices: SourceInvoice[];
  quotes: SourceQuote[];
  recurring: SourceRecurring[];
  expenses: SourceExpense[];
  recurringExpenses?: SourceRecurringExpense[];
  onAccount?: SourceDeposit[];
  /** Things the reader could not carry over, for the preview. */
  warnings: SourceWarning[];
}

export interface SourceWarning {
  code:
    | "unlinked_payments"
    | "missing_receipt"
    | "skipped_deleted"
    | "skipped_carts"
    | "deposit_requests"
    | "credit_renumbered"
    | "internal_notes"
    | "void_with_payments"
    | "recurring_placeholders"
    | "expense_tax_amount"
    | "files_not_imported"
    | "time_not_imported"
    | "purchase_orders_not_imported";
  count: number;
  /** The first few it is about. */
  detail?: string;
}
