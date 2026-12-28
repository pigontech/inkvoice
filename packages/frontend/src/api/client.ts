import type { PortalQuote } from "@/components/portal/PortalQuotes";
import type { CsvImportResource } from "@/lib/csv-samples";
import type { CustomField, CustomFieldInput, FieldPlace, FieldType } from "@/lib/custom-fields";
import type { EinvoiceIssue } from "@/lib/einvoice-issues";
import type { CustomerFile, InvoiceFile } from "@/lib/invoice-files";
import type { InvoiceMessage, MessageEmail, MessageNotice } from "@/lib/invoice-messages";
import type { PaymentConfirmation } from "@/lib/payment-confirmation";
import type { PortalDownload } from "@/lib/portal-payment";
import type { QuoteKind } from "@/lib/quote-kind";
import { isJson, readAgain } from "@/lib/read-again";
import type { ReleaseNotes } from "@/lib/release-notes";
import type { SentStatement } from "@/lib/statement-log";
import type { UpdateCheck } from "@/lib/update-check";
import type { WriteOffKind } from "@/lib/write-off";

const API_BASE = "/api/v1";

// A 401 here is about what was typed, not about a session that ended.
const SIGN_IN_PATHS = new Set(["/auth/login", "/auth/login/verify"]);

let authToken: string | null = null;
let onUnauthorized: ((changing: boolean) => void) | null = null;
// Requests that change something and have no answer yet.
let changesRunning = 0;
let onUpgradeRequired: ((message: string) => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

/** Called when the session has ended. `changing`: something was just being saved or done. */
export function setOnUnauthorized(callback: (changing: boolean) => void) {
  onUnauthorized = callback;
}

export function setOnUpgradeRequired(callback: (message: string) => void) {
  onUpgradeRequired = callback;
}

/**
 * A fetch with the session. An answer of 401 means that it has ended, except
 * to a sign-in, and the app hears of it (stores/auth.store.ts).
 */
export async function sessionFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  const sent = authToken;
  if (sent) {
    headers.Authorization = `Bearer ${sent}`;
  }

  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  const changing = (options.method ?? "GET").toUpperCase() !== "GET";
  if (changing) changesRunning++;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...options, headers, credentials: "include" });
  } finally {
    if (changing) changesRunning--;
  }

  // A late answer to a request of the session before says nothing about this one.
  if (res.status === 401 && !SIGN_IN_PATHS.has(path) && sent === authToken) {
    authToken = null;
    onUnauthorized?.(changing || changesRunning > 0);
  }
  return res;
}

/** `sessionFetch` that asks again when a read meets a short gap. */
export function steadyFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const send = () => sessionFetch(path, options);
  return (options.method ?? "GET").toUpperCase() === "GET"
    ? readAgain(send, options.signal)
    : send();
}

/**
 * Low-level request helper (auth header, 401/402 handling, error shaping).
 * Exported so a downstream overlay can build additional API methods on the
 * same machinery.
 */
export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await steadyFetch(path, options);

  let data: {
    success?: boolean;
    error?: string;
    code?: string;
    errors?: Record<string, string[]>;
    data?: unknown;
    upgrade?: boolean;
  } = {};

  if (isJson(res)) {
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }
  }

  if (res.status === 401) {
    const msg =
      typeof data.error === "string" && data.error.length > 0 ? data.error : "Unauthorized";
    throw new ApiError(msg, 401, data.errors, data.code);
  }

  // Intercept 402 plan-limit responses and show upgrade dialog
  if (res.status === 402 && data.upgrade) {
    const msg =
      typeof data.error === "string" && data.error.length > 0 ? data.error : "Plan limit reached";
    if (onUpgradeRequired) onUpgradeRequired(msg);
    throw new ApiError(msg, 402, data.errors, data.code);
  }

  if (!res.ok) {
    const msg =
      typeof data.error === "string" && data.error.length > 0 ? data.error : "Request failed";
    throw new ApiError(msg, res.status, data.errors, data.code, data.data);
  }

  return data as T;
}

export type ApiErrorCode =
  | "NOT_FOUND"
  | "VALIDATION_FAILED"
  | "FORBIDDEN"
  | "UNAUTHORIZED"
  | "INVALID_CREDENTIALS"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "PLAN_LIMIT"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  status: number;
  errors?: Record<string, string[]>;
  /** Stable error category from the backend (`NOT_FOUND`, `VALIDATION_FAILED`, …). May be absent on legacy endpoints. */
  code?: string;
  /** What some refusals carry along, such as the challenge of a two-factor sign-in. */
  data?: unknown;

  constructor(
    message: string,
    status: number,
    errors?: Record<string, string[]>,
    code?: string,
    data?: unknown,
  ) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.code = code;
    this.data = data;
  }
}

/** Whether nothing answered, or only a proxy, whose words are not the app's: see `isAway`. */
export const isUnreachable = (err: unknown) =>
  !(err instanceof ApiError) ||
  ([404, 502, 503].includes(err.status) && err.message === "Request failed");

/** Why one invoice or customer of a batch was not changed, as ApiError has it. */
interface BatchError {
  id: string;
  reason: string;
  code?: string;
  data?: unknown;
}

export interface TwoFactorStatus {
  enabled: boolean;
  enabled_at: string | null;
  recovery_codes_left: number;
}

export interface TwoFactorSetup {
  /** The key, to type into the app instead of scanning. */
  secret: string;
  otpauth_url: string;
  /** The QR code as a data URI. */
  qr_code: string;
}

export type InvoiceStatus =
  | "draft"
  | "sent"
  | "paid"
  | "partially_paid"
  | "overdue"
  | "written_off"
  | "voided"
  | "complete";

export interface InvoiceCounts {
  /** Invoices that match the filters, per status. A status filter is not applied. */
  by_status: Record<InvoiceStatus, number>;
  /** Everything outside the trash, with no filter applied. */
  totals: { invoices: number; credit_notes: number };
}

export type QuoteStatus = "draft" | "sent" | "accepted" | "rejected" | "expired" | "converted";

export interface QuoteCounts {
  /** Quotes that match the filters, per status. A status filter is not applied. */
  by_status: Record<QuoteStatus, number>;
  /** Every quote and pro forma invoice outside the trash, with no filter applied. */
  total: number;
  /** The same per kind. */
  by_kind: Record<QuoteKind, number>;
}

export interface ExpenseCounts {
  /** Matching expenses by where they stand on re-billing; the groups never overlap. */
  by_billing: { not_billable: number; unbilled: number; billed: number };
  /** Every expense, with no filter applied. */
  total: number;
}

/** A schedule that adds an expense every so often. */
export interface RecurringExpense {
  id: string;
  vendor: string | null;
  category: string | null;
  description: string | null;
  /** Before tax. */
  amount: number;
  /** With the tax its next expense gets. */
  total: number;
  tax_id: string | null;
  tax_name: string | null;
  currency: string;
  customer_id: string | null;
  customer_name: string | null;
  is_billable: number;
  notes: string | null;
  frequency: string;
  interval_value: number;
  next_run_date: string;
  /** The day of the month it started on. */
  run_day: number;
  end_date: string | null;
  status: "active" | "paused" | "completed";
  total_generated: number;
}

export interface ProductCounts {
  /** Products that match the search, per category name. */
  by_category: Record<string, number>;
  /** Every product, with no filter applied. */
  total: number;
}

/** The email a send starts from, as it would go out now. */
/** The documents that number themselves from a pattern. */
export type NumberKind = "invoice" | "quote" | "proforma" | "credit_note";

/** The subject and body of each email that can be rewritten. */
export type BuiltInEmails = Record<
  "invoice" | "quote" | "payment",
  { subject: string; body: string }
>;

export interface NumberPreview {
  number: string;
  /** The sequence in the number; null when the pattern has no {SEQ} token. */
  next: number | null;
  /** The lowest the next sequence can be set to. */
  min: number | null;
}

export interface EmailDraft {
  /** The number the email shows: for a draft invoice, the number sending gives it. */
  number: string;
  subject: string;
  /** The plain-text body. */
  body: string;
  /** Invoices only: the e-invoice file the email attaches unless left out. */
  einvoice_file?: { name: string; type: "pdf" | "xml" } | null;
  /** The document as a PDF, when the server has a renderer; null when it can't attach one. */
  pdf_file?: { name: string } | null;
  /** Invoices only: the files for the customer. All go along unless `attachment_ids` names some. */
  files?: { id: string; name: string; size: number }[];
  /** The global BCC setting the send will add; empty when none is set. */
  global_bcc?: string[];
  /** The labels of required custom fields that are still empty. */
  missing_fields?: string[];
}

/** Who automatic statements would reach, when they go out next, and how the latest run went. */
export interface StatementScheduleStatus {
  preview: { from: string; to: string; customers: number; without_email: number };
  next_run: string;
  last_run: {
    date: string;
    from: string;
    to: string;
    sent: number;
    failed: number;
    /** The first five. */
    failed_customers: { id: string; name: string }[];
  } | null;
}

export interface SepaSetupCheck {
  sepa_active: boolean | null;
  webhooks_checked: boolean;
  missing_events: string[];
}

/** What the card fee settings say about a place, and what is missing for a fee there. */
export interface CardFeeStatus {
  has_key: boolean;
  /** The highest percent there; null where a fee is not allowed. */
  limit: number | null;
  problem: "country" | "state_missing" | "state" | "company_name" | null;
  /** Whether invoices show a way to pay without the fee. */
  free_way: boolean;
  webhooks_checked: boolean;
  missing_events: string[];
}

export interface PayableInvoice {
  id: string;
  invoice_number: string;
  issue_date: string;
  due_date: string | null;
  status: string;
  currency: string;
  total: number;
  balance: number;
  /** What settles it with the early-payment discount it offers, and the last day of that. */
  reduced: number | null;
  reduced_until: string | null;
}

export const api = {
  // Auth
  login: (username: string, password: string) =>
    request<{
      success: boolean;
      data: {
        token: string;
        user: {
          id: string;
          username: string;
          email: string | null;
          display_name: string | null;
          is_admin: boolean;
        };
      };
    }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),

  /** The second step of a sign-in: a code from the authenticator app, or a recovery code. */
  verifyLogin: (challenge: string, code: string) =>
    request<{
      success: boolean;
      data: {
        token: string;
        user: {
          id: string;
          username: string;
          email: string | null;
          display_name: string | null;
          is_admin: boolean;
        };
        /** Only after a recovery code. */
        recovery_codes_left?: number;
      };
    }>("/auth/login/verify", { method: "POST", body: JSON.stringify({ challenge, code }) }),

  logout: () => request("/auth/logout", { method: "POST" }),

  getMe: () =>
    request<{
      success: boolean;
      data: {
        id: string;
        username: string;
        email: string | null;
        display_name: string | null;
        is_admin: boolean;
        permissions: { resource: string; action: string }[];
      };
    }>("/auth/me"),

  // The signed-in user's own interface language, for every role
  setMyLanguage: (language: string) =>
    request("/auth/me", { method: "PUT", body: JSON.stringify({ language }) }),

  // Whether a newer release exists (admin only; cached server-side)
  getUpdateCheck: () => request<{ success: boolean; data: UpdateCheck }>("/settings/update-check"),

  // Release notes for What's new (any signed-in user; read from GitHub and cached server-side)
  getReleaseNotes: () => request<{ success: boolean; data: ReleaseNotes }>("/release-notes"),

  // What the workspace's Stripe account still lacks for SEPA Direct Debit (admin only)
  checkSepaSetup: () =>
    request<{ success: boolean; data: SepaSetupCheck }>("/settings/stripe-sepa-check"),

  // Whether a card fee is possible in a place, as the address fields have it (admin only)
  getCardFee: (country: string, state: string) =>
    request<{ success: boolean; data: CardFeeStatus }>(
      `/settings/card-fee?${new URLSearchParams({ country, state })}`,
    ),

  // Dashboard
  getDashboardStats: () => request<{ success: boolean; data: any }>("/dashboard/stats"),
  getRevenueChart: (compareYoy = false) =>
    request<{ success: boolean; data: any }>(
      `/dashboard/revenue-chart${compareYoy ? "?compare=yoy" : ""}`,
    ),
  getRecentInvoices: () => request<{ success: boolean; data: any }>("/dashboard/recent-invoices"),
  getTopCustomers: (limit = 5) =>
    request<{
      success: boolean;
      data: { id: string; name: string; invoice_count: number; total_revenue: number }[];
    }>(`/dashboard/top-customers?limit=${limit}`),

  // Invoices
  listInvoices: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/invoices${query}`);
  },
  /** How many invoices each status tab holds under the list's other filters. */
  getInvoiceCounts: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: InvoiceCounts }>(`/invoices/counts${query}`);
  },
  getInvoice: (id: string) => request<{ success: boolean; data: any }>(`/invoices/${id}`),
  createInvoice: (data: any) =>
    request<{ success: boolean; data: any }>("/invoices", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateInvoice: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteInvoice: (id: string) => request(`/invoices/${id}`, { method: "DELETE" }),
  publishInvoice: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/publish`, { method: "POST" }),
  unpublishInvoice: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/unpublish`, { method: "POST" }),
  voidInvoice: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/void`, { method: "POST" }),
  /** Writes off all that is open; the server works out the amount. */
  writeOffInvoice: (id: string, data: { kind: WriteOffKind; date?: string; note?: string }) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/write-off`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  undoWriteOff: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/write-off`, { method: "DELETE" }),
  /** Takes back that the money for a credit note went back to the customer. */
  undoRefund: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/refund`, { method: "DELETE" }),
  setInvoiceRate: (id: string, exchangeRate: number) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/exchange-rate`, {
      method: "PUT",
      body: JSON.stringify({ exchange_rate: exchangeRate }),
    }),
  /** One rate for the invoices in a currency that count 1:1 in Reports, By currency. */
  setMissingRates: (body: {
    currency: string;
    exchange_rate: number;
    date_from?: string;
    date_to?: string;
  }) =>
    request<{ success: boolean; data: { updated: number } }>("/invoices/exchange-rate", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  disputeInvoice: (id: string, note?: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/dispute`, {
      method: "POST",
      body: JSON.stringify({ note }),
    }),
  endDispute: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/dispute`, { method: "DELETE" }),
  /** `sendConfirmation` emails the customer or not; left out, the setting decides. */
  markPaid: (id: string, sendConfirmation?: boolean) =>
    request<{ success: boolean; data: any; confirmation?: PaymentConfirmation | null }>(
      `/invoices/${id}/mark-paid`,
      { method: "POST", body: JSON.stringify({ send_confirmation: sendConfirmation }) },
    ),
  /** Marks a credit note as paid, with the day its money went back to the customer and how, if known. */
  markRefunded: (id: string, refundedOn: string, method?: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/mark-paid`, {
      method: "POST",
      body: JSON.stringify({ refunded_on: refundedOn, refund_method: method }),
    }),
  markComplete: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/mark-complete`, { method: "POST" }),
  markSent: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/mark-sent`, { method: "POST" }),
  consolidateInvoices: (data: {
    customer_id: string;
    invoice_ids: string[];
    discount_type?: "percentage" | "amount" | null;
    discount_value?: number;
  }) =>
    request<{ success: boolean; data: any }>("/invoices/consolidate", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  duplicateInvoice: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/duplicate`, { method: "POST" }),
  duplicateInvoiceAsQuote: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/duplicate-as-quote`, {
      method: "POST",
    }),
  getNextInvoiceNumber: () =>
    request<{ success: boolean; data: { number: string } }>("/invoices/next-number"),
  listXmlProfiles: () =>
    request<{ success: boolean; data: { id: string; name: string }[] }>("/invoices/xml-profiles"),
  downloadXml: (id: string, profileId: string) => `${API_BASE}/invoices/${id}/xml/${profileId}`,
  emitEinvoice: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/einvoice/emit`, { method: "POST" }),
  checkEinvoice: (id: string) =>
    request<{
      success: boolean;
      data: { format: string; file: "pdf" | "xml" | null; issues: EinvoiceIssue[] };
    }>(`/invoices/${id}/einvoice/check`),
  listEinvoiceRecords: (id: string) =>
    request<{ success: boolean; data: any[] }>(`/invoices/${id}/einvoices`),
  downloadEinvoiceXml: (id: string, recordId: string) =>
    `${API_BASE}/invoices/${id}/einvoices/${recordId}/xml`,
  downloadEinvoicePdf: (id: string, recordId: string) =>
    `${API_BASE}/invoices/${id}/einvoices/${recordId}/pdf`,
  deleteEinvoiceRecord: (id: string, recordId: string) =>
    request<{ success: boolean }>(`/invoices/${id}/einvoices/${recordId}`, { method: "DELETE" }),
  listEinvoiceInbox: (status?: string) =>
    request<{ success: boolean; data: any[] }>(
      `/einvoices/inbox${status ? `?status=${status}` : ""}`,
    ),
  importEinvoiceFile: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ success: boolean; data: { id: string; duplicate: boolean } }>(
      "/einvoices/inbox/import",
      { method: "POST", body: form },
    );
  },
  setEinvoiceInboxStatus: (id: string, status: string) =>
    request<{ success: boolean }>(`/einvoices/inbox/${id}/status`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),
  linkEinvoiceInbox: (id: string, customerId: string | null) =>
    request<{ success: boolean }>(`/einvoices/inbox/${id}/link`, {
      method: "POST",
      body: JSON.stringify({ customer_id: customerId }),
    }),
  downloadEinvoiceInboxRaw: (id: string) => `${API_BASE}/einvoices/inbox/${id}/raw`,
  transmitEinvoice: (invoiceId: string) =>
    request<{ success: boolean; data: { transmission_id: string } }>(
      `/einvoices/${invoiceId}/transmit`,
      { method: "POST" },
    ),
  listEinvoiceTransmissions: (invoiceId: string) =>
    request<{
      success: boolean;
      data: {
        transmissions: Array<{
          id: string;
          transport_id: string;
          document_type: string;
          status: "queued" | "sending" | "sent" | "delivered" | "rejected" | "failed";
          status_detail: string | null;
          provider_message_id: string | null;
          attempt_count: number;
          created_at: string;
          sent_at: string | null;
          delivered_at: string | null;
        }>;
        attempts: Record<
          string,
          Array<{
            id: string;
            attempt_number: number;
            status_code: number | null;
            error_message: string | null;
            response_body: string | null;
            created_at: string;
          }>
        >;
      };
    }>(`/einvoices/${invoiceId}/transmissions`),
  retryEinvoiceTransmission: (transmissionId: string) =>
    request<{ success: boolean }>(`/einvoices/transmissions/${transmissionId}/retry`, {
      method: "POST",
    }),
  cancelEinvoiceTransmission: (transmissionId: string) =>
    request<{ success: boolean }>(`/einvoices/transmissions/${transmissionId}/cancel`, {
      method: "POST",
    }),
  getPeppolParticipant: () =>
    request<{ success: boolean; data: any }>("/einvoices/peppol/participant"),
  registerPeppolParticipant: (data: {
    scheme: string;
    identifier: string;
    legal_name: string;
    country_code: string;
    contact_email: string;
  }) =>
    request<{ success: boolean; data: any }>("/einvoices/peppol/participant", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  refreshPeppolParticipant: () =>
    request<{ success: boolean; data: any }>("/einvoices/peppol/participant/refresh", {
      method: "POST",
    }),
  deregisterPeppolParticipant: () =>
    request<{ success: boolean }>("/einvoices/peppol/participant", { method: "DELETE" }),
  lookupPeppolParticipant: (scheme: string, identifier: string, customerId?: string) =>
    request<{
      success: boolean;
      data: {
        exists: boolean;
        documentTypes: string[];
        accessPointName: string | null;
        servedElsewhere: boolean;
      };
    }>("/einvoices/peppol/lookup", {
      method: "POST",
      body: JSON.stringify({
        scheme,
        identifier,
        ...(customerId ? { customer_id: customerId } : {}),
      }),
    }),
  franceLookup: (siren: string, customerId?: string) =>
    request<{ success: boolean; data: { exists: boolean; documentTypes: string[] } }>(
      "/einvoices/france/lookup",
      {
        method: "POST",
        body: JSON.stringify({ siren, ...(customerId ? { customer_id: customerId } : {}) }),
      },
    ),
  listPeppolTransports: () =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        label: string;
        networks: string[];
        configured: boolean;
        can_receive: boolean;
      }>;
    }>("/einvoices/peppol/transports"),
  /** A draft credit note: the whole invoice, or the given lines and quantities. */
  createCreditNote: (
    id: string,
    body?: { items?: { item_id: string; quantity: number }[]; reason?: string },
  ) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/credit-note`, {
      method: "POST",
      body: JSON.stringify(body ?? {}),
    }),
  listCreditNotes: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/credit-notes`),
  recordPayment: (id: string, data: any) =>
    request<{ success: boolean; data: any; confirmation?: PaymentConfirmation | null }>(
      `/invoices/${id}/payments`,
      { method: "POST", body: JSON.stringify(data) },
    ),
  listPayments: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/payments`),
  /** A combined payment is removed from every invoice it covered. */
  deletePayment: (invoiceId: string, paymentId: string) =>
    request(`/invoices/${invoiceId}/payments/${paymentId}`, { method: "DELETE" }),
  sendPaymentConfirmation: (invoiceId: string, paymentId: string) =>
    request(`/invoices/${invoiceId}/payments/${paymentId}/send-confirmation`, { method: "POST" }),
  /** A customer's invoices that can take a payment, oldest first. */
  listPayableInvoices: (customerId: string, currency?: string) =>
    request<{ success: boolean; data: PayableInvoice[] }>(
      `/invoices/payable?customer_id=${encodeURIComponent(customerId)}${
        currency ? `&currency=${encodeURIComponent(currency)}` : ""
      }`,
    ),
  /** One payment that covers several invoices of one customer. */
  recordGroupPayment: (data: {
    payment_date: string;
    method?: string;
    reference?: string;
    notes?: string;
    allocations: { invoice_id: string; amount: number }[];
    /** Whether to email the customer about each payment. Left out, the setting decides. */
    send_confirmation?: boolean;
  }) =>
    request<{ success: boolean; data: any }>("/invoices/group-payments", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  getInvoiceEmailDraft: (id: string) =>
    request<{ success: boolean; data: EmailDraft }>(`/invoices/${id}/email-draft`, {
      method: "POST",
    }),
  sendInvoice: (
    id: string,
    data?: {
      to?: string;
      cc?: string;
      bcc?: string;
      subject?: string;
      message?: string;
      body?: string;
      preview_number?: string;
      from?: string;
      reply_to?: string;
      attach_einvoice?: boolean;
      attach_pdf?: boolean;
      attachment_ids?: string[];
    },
  ) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/send`, {
      method: "POST",
      body: JSON.stringify(data || {}),
    }),
  /** `recurring` says that a schedule repeats the invoice, and its files with it. */
  listInvoiceFiles: (id: string) =>
    request<{ success: boolean; data: InvoiceFile[]; recurring?: boolean }>(
      `/invoices/${id}/attachments`,
    ),
  /** Adds a photo or a PDF to an invoice. The customer may have it until `updateInvoiceFile` says no. */
  addInvoiceFile: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ success: boolean; data: InvoiceFile }>(`/invoices/${id}/attachments`, {
      method: "POST",
      body: form,
    });
  },
  updateInvoiceFile: (
    id: string,
    fileId: string,
    change: { file_name?: string; for_customer?: boolean },
  ) =>
    request<{ success: boolean; data: InvoiceFile }>(`/invoices/${id}/attachments/${fileId}`, {
      method: "PATCH",
      body: JSON.stringify(change),
    }),
  deleteInvoiceFile: (id: string, fileId: string) =>
    request<{ success: boolean }>(`/invoices/${id}/attachments/${fileId}`, { method: "DELETE" }),
  /** An invoice's file: shown by the browser, or saved when `download` is set. */
  invoiceFileUrl: (id: string, fileId: string, download = false) =>
    `${API_BASE}/invoices/${id}/attachments/${fileId}${download ? "?download=1" : ""}`,
  testEmail: (to: string) =>
    request<{ success: boolean; data: any }>("/settings/test-email", {
      method: "POST",
      body: JSON.stringify({ to }),
    }),

  // Customers
  listCustomers: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/customers${query}`);
  },
  /** The size of the whole customer list. */
  getCustomerCounts: () =>
    request<{ success: boolean; data: { total: number } }>("/customers/counts"),
  getCustomer: (id: string) => request<{ success: boolean; data: any }>(`/customers/${id}`),
  /** The next invoice number of a customer with this name; null without a sequence per customer. */
  previewCustomerNumber: (name: string, next?: string) => {
    const params = new URLSearchParams({ name });
    if (next) params.set("next", next);
    return request<{ success: boolean; data: NumberPreview | null }>(
      `/customers/number-preview?${params}`,
    );
  },
  createCustomer: (data: any) =>
    request<{ success: boolean; data: any }>("/customers", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateCustomer: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/customers/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteCustomer: (id: string) => request(`/customers/${id}`, { method: "DELETE" }),
  enableCustomerPortal: (id: string) =>
    request<{
      success: boolean;
      data: { token: string; email_status: "sent" | "skipped" | "failed" };
    }>(`/customers/${id}/portal`, { method: "POST" }),
  disableCustomerPortal: (id: string) =>
    request<{ success: boolean }>(`/customers/${id}/portal`, { method: "DELETE" }),
  getCustomerPaymentMethods: (customerId: string) =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        brand: string | null;
        last4: string | null;
        exp_month: number | null;
        exp_year: number | null;
        is_default: number;
        created_at: string;
      }>;
    }>(`/customers/${customerId}/payment-methods`),
  deleteCustomerPaymentMethod: (customerId: string, methodId: string) =>
    request<{ success: boolean; data: { message: string } }>(
      `/customers/${customerId}/payment-methods/${methodId}`,
      { method: "DELETE" },
    ),
  getInvoiceComments: (invoiceId: string) =>
    request<{ success: boolean; data: InvoiceMessage[]; notice: MessageNotice }>(
      `/invoices/${invoiceId}/comments`,
    ),
  postInvoiceComment: (invoiceId: string, body: string) =>
    request<{ success: boolean; data: InvoiceMessage & { email: MessageEmail } }>(
      `/invoices/${invoiceId}/comments`,
      { method: "POST", body: JSON.stringify({ body }) },
    ),

  // Products
  listProducts: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/products${query}`);
  },
  /** How many products each category tab holds under the search. */
  getProductCounts: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: ProductCounts }>(`/products/counts${query}`);
  },
  getProduct: (id: string) => request<{ success: boolean; data: any }>(`/products/${id}`),
  createProduct: (data: any) =>
    request<{ success: boolean; data: any }>("/products", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateProduct: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/products/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteProduct: (id: string) => request(`/products/${id}`, { method: "DELETE" }),
  reactivateProduct: (id: string) =>
    request<{ success: boolean }>(`/products/${id}/reactivate`, { method: "POST" }),
  getProductUsage: (id: string) =>
    request<{ success: boolean; data: { invoice_count: number; quote_count: number } }>(
      `/products/${id}/usage`,
    ),

  // Expenses
  listExpenses: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/expenses${query}`);
  },
  /** How many expenses each tab holds under the list's other filters. */
  getExpenseCounts: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: ExpenseCounts }>(`/expenses/counts${query}`);
  },
  getExpense: (id: string) => request<{ success: boolean; data: any }>(`/expenses/${id}`),
  getExpenseSuggestions: () =>
    request<{ success: boolean; data: { categories: string[]; vendors: string[] } }>(
      "/expenses/suggestions",
    ),
  createExpense: (data: any) =>
    request<{ success: boolean; data: any }>("/expenses", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateExpense: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/expenses/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteExpense: (id: string) => request(`/expenses/${id}`, { method: "DELETE" }),
  rebillExpense: (id: string) =>
    request<{ success: boolean; data: { invoice_id: string } }>(`/expenses/${id}/rebill`, {
      method: "POST",
    }),
  rebillExpenses: (ids: string[]) =>
    request<{ success: boolean; data: { invoice_ids: string[] } }>("/expenses/rebill", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  batchExpenses: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
    }>("/expenses/batch", { method: "POST", body: JSON.stringify({ ids, action }) }),
  listRecurringExpenses: () =>
    request<{ success: boolean; data: RecurringExpense[] }>("/recurring-expenses"),
  getRecurringExpense: (id: string) =>
    request<{ success: boolean; data: RecurringExpense }>(`/recurring-expenses/${id}`),
  /** Repeats the expense `expense_id`, which is then the first one of the schedule. */
  repeatExpense: (data: {
    expense_id: string;
    frequency: string;
    interval_value: number;
    end_date: string | null;
  }) =>
    request<{ success: boolean; data: RecurringExpense }>("/recurring-expenses", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateRecurringExpense: (id: string, data: any) =>
    request<{ success: boolean; data: RecurringExpense }>(`/recurring-expenses/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  pauseRecurringExpense: (id: string) =>
    request(`/recurring-expenses/${id}/pause`, { method: "POST" }),
  resumeRecurringExpense: (id: string) =>
    request<{ success: boolean; data: RecurringExpense }>(`/recurring-expenses/${id}/resume`, {
      method: "POST",
    }),
  deleteRecurringExpense: (id: string) =>
    request(`/recurring-expenses/${id}`, { method: "DELETE" }),
  /** Attaches the receipt file (a photo or a PDF) to an expense, replacing the one it had. */
  uploadExpenseReceipt: (id: string, file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    return request<{ success: boolean; data: any }>(`/expenses/${id}/receipt`, {
      method: "POST",
      body: formData,
    });
  },
  deleteExpenseReceipt: (id: string) =>
    request<{ success: boolean; data: any }>(`/expenses/${id}/receipt`, { method: "DELETE" }),
  /** The receipt file: shown by the browser, or saved when `download` is set. */
  expenseReceiptUrl: (id: string, download = false) =>
    `${API_BASE}/expenses/${id}/receipt${download ? "?download=1" : ""}`,

  // Product Categories & Units
  listProductCategories: () => request<{ success: boolean; data: any }>("/products/categories"),
  createProductCategory: (data: { name: string }) =>
    request<{ success: boolean; data: any }>("/products/categories", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateProductCategory: (id: string, data: { name: string }) =>
    request<{ success: boolean; data: any }>("/products/categories/" + id, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteProductCategory: (id: string) =>
    request("/products/categories/" + id, { method: "DELETE" }),
  listProductUnits: () => request<{ success: boolean; data: any }>("/products/units"),
  createProductUnit: (data: { name: string; symbol?: string }) =>
    request<{ success: boolean; data: any }>("/products/units", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateProductUnit: (id: string, data: { name: string; symbol?: string }) =>
    request<{ success: boolean; data: any }>("/products/units/" + id, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteProductUnit: (id: string) => request("/products/units/" + id, { method: "DELETE" }),

  // Tax Definitions
  listTaxDefinitions: () => request<{ success: boolean; data: any }>("/tax-definitions"),
  createTaxDefinition: (data: any) =>
    request<{ success: boolean; data: any }>("/tax-definitions", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateTaxDefinition: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/tax-definitions/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteTaxDefinition: (id: string) => request(`/tax-definitions/${id}`, { method: "DELETE" }),

  // The part of Settings every role may read: currency, formats and what a new document starts with
  getWorkspaceDefaults: () =>
    request<{ success: boolean; data: Record<string, string> }>("/workspace-defaults"),

  // Settings (owners and Admins)
  getSettings: () => request<{ success: boolean; data: Record<string, string> }>("/settings"),
  updateSettings: (data: Record<string, string>) =>
    request<{ success: boolean; data: Record<string, string> }>("/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  /** The number a numbering pattern gives next, at `next` or where its sequence stands. */
  previewNumber: (kind: NumberKind, pattern: string, next?: string) => {
    const params = new URLSearchParams({ kind, pattern });
    if (next) params.set("next", next);
    return request<{ success: boolean; data: NumberPreview }>(`/settings/number-preview?${params}`);
  },
  /** The built-in emails that a saved template takes the place of, with their variables. */
  getBuiltInEmails: (language: string) =>
    request<{ success: boolean; data: BuiltInEmails }>(
      `/settings/email-templates?${new URLSearchParams({ language })}`,
    ),
  uploadLogo: (file: File) => {
    const formData = new FormData();
    formData.append("logo", file);
    return request<{ success: boolean; data: { logo: string } }>("/settings/logo", {
      method: "POST",
      body: formData,
    });
  },
  uploadWatermark: (file: File) => {
    const formData = new FormData();
    formData.append("watermark", file);
    return request<{ success: boolean; data: { watermark: string } }>("/settings/watermark", {
      method: "POST",
      body: formData,
    });
  },
  resetDemoData: () =>
    request<{ success: boolean; data: { message: string } }>("/settings/reset-demo", {
      method: "POST",
    }),
  seedSampleData: () =>
    request<{
      success: boolean;
      data: { customers: number; products: number; invoices: number };
    }>("/settings/seed-sample-data", { method: "POST" }),

  // Templates
  listTemplates: () => request<{ success: boolean; data: any }>("/templates"),
  getTemplate: (id: string) => request<{ success: boolean; data: any }>(`/templates/${id}`),
  createTemplate: (data: any) =>
    request<{ success: boolean; data: any }>("/templates", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateTemplate: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/templates/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteTemplate: (id: string) => request(`/templates/${id}`, { method: "DELETE" }),
  setDefaultTemplate: (id: string) =>
    request<{ success: boolean; data: any }>(`/templates/${id}/default`, { method: "PUT" }),
  getBundledTemplate: (id: string) =>
    request<{ success: boolean; data: { html_content: string; css_content: string } }>(
      `/templates/${id}/bundled`,
    ),

  // Users
  listUsers: () => request<{ success: boolean; data: any }>("/users"),
  getUser: (id: string) => request<{ success: boolean; data: any }>(`/users/${id}`),
  createUser: (data: any) =>
    request<{ success: boolean; data: any }>("/users", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateUser: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/users/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteUser: (id: string) => request(`/users/${id}`, { method: "DELETE" }),
  /** For somebody who lost the phone and the recovery codes; never for yourself. */
  turnOffUserTwoFactor: (id: string) => request(`/users/${id}/two-factor`, { method: "DELETE" }),
  /** Email an invited user a new link to choose a password. */
  inviteUser: (id: string) =>
    request<{ success: boolean; data: { email: string } }>(`/users/${id}/invite`, {
      method: "POST",
    }),
  updateUserPermissions: (id: string, permissions: { resource: string; action: string }[]) =>
    request(`/users/${id}/permissions`, { method: "PUT", body: JSON.stringify({ permissions }) }),

  // Public
  getPublicConfig: () =>
    request<{
      success: boolean;
      data: {
        demo_mode: boolean;
        demo_credentials: { username: string; password: string } | null;
        oidc_enabled: boolean;
        oidc_provider_name: string | null;
        /** The install-wide color theme. Absent on servers older than the setting. */
        default_palette?: string;
        /** The date and number formats from Settings. Absent on older servers. */
        display_formats?: { date_format: string | null; number_format: string | null };
        /** Sign-in options; password_reset is absent on older servers. */
        auth?: { password_reset?: boolean };
        /**
         * Optional server features; pdf_download means GET .../pdf routes print PDFs,
         * backup_import that backups of other apps can be imported.
         */
        features?: { pdf_download?: boolean; backup_import?: boolean };
        /** The largest files the server takes, in bytes. Absent on older servers. */
        limits?: { backup_import_bytes: number; backup_import_database_bytes: number };
      };
    }>("/public/config"),
  getPublicInvoice: (shareToken: string) =>
    request<{ success: boolean; data: any }>(`/public/invoices/${shareToken}`),

  // Trash
  listTrashedInvoices: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/invoices/trash/list${query}`);
  },
  restoreInvoice: (id: string) =>
    request<{ success: boolean }>(`/invoices/${id}/restore`, { method: "POST" }),
  permanentlyDeleteInvoice: (id: string) =>
    request(`/invoices/${id}/permanent`, { method: "DELETE" }),
  batchTrashInvoices: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: BatchError[] };
    }>("/invoices/trash/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),

  // Batch operations
  batchInvoices: (ids: string[], action: string, sendConfirmation?: boolean) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: BatchError[] };
    }>("/invoices/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action, send_confirmation: sendConfirmation }),
    }),
  batchCustomers: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: BatchError[] };
    }>("/customers/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),
  batchProducts: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
    }>("/products/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),
  batchUsers: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
    }>("/users/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),

  // Quotes
  listQuotes: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/quotes${query}`);
  },
  /** How many quotes each status tab holds under the list's other filters. */
  getQuoteCounts: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: QuoteCounts }>(`/quotes/counts${query}`);
  },
  getQuote: (id: string) => request<{ success: boolean; data: any }>(`/quotes/${id}`),
  createQuote: (data: any) =>
    request<{ success: boolean; data: any }>("/quotes", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateQuote: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteQuote: (id: string) => request(`/quotes/${id}`, { method: "DELETE" }),
  publishQuote: (id: string) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/publish`, { method: "POST" }),
  /** With the ids of the optional lines the customer takes. */
  acceptQuote: (id: string, option_ids: string[] = []) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/accept`, {
      method: "POST",
      body: JSON.stringify({ option_ids }),
    }),
  rejectQuote: (id: string) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/reject`, { method: "POST" }),
  convertQuoteToInvoice: (id: string) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/convert`, { method: "POST" }),
  convertQuoteToInvoices: (
    id: string,
    instalments: Array<{
      value: number;
      unit: "percent" | "amount";
      due_offset_days: number;
      label?: string;
    }>,
  ) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/convert-invoices`, {
      method: "POST",
      body: JSON.stringify(instalments),
    }),
  getQuoteInstalments: (id: string) =>
    request<{ success: boolean; data: any[] }>(`/quotes/${id}/instalments`),
  /** A copy of the same kind, or with `kind` a pro forma invoice made from a quote. */
  duplicateQuote: (id: string, kind?: "proforma") =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/duplicate`, {
      method: "POST",
      ...(kind && { body: JSON.stringify({ kind }) }),
    }),
  getNextQuoteNumber: (customerId: string, kind: QuoteKind) =>
    request<{ success: boolean; data: { number: string } }>(
      `/quotes/next-number?${new URLSearchParams({ kind, ...(customerId && { customer_id: customerId }) })}`,
    ),
  getQuoteEmailDraft: (id: string) =>
    request<{ success: boolean; data: EmailDraft }>(`/quotes/${id}/email-draft`, {
      method: "POST",
    }),
  sendQuote: (
    id: string,
    data?: {
      to?: string;
      cc?: string;
      bcc?: string;
      subject?: string;
      message?: string;
      body?: string;
      from?: string;
      reply_to?: string;
      attach_pdf?: boolean;
    },
  ) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/send`, {
      method: "POST",
      body: JSON.stringify(data || {}),
    }),
  previewQuote: async (id: string): Promise<string> => {
    const res = await sessionFetch(`/quotes/${id}/preview`);
    if (!res.ok) throw new Error("Failed to load preview");
    return res.text();
  },

  // Recurring Invoices
  listRecurring: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/recurring-invoices${query}`);
  },
  getRecurring: (id: string) =>
    request<{ success: boolean; data: any }>(`/recurring-invoices/${id}`),
  createRecurring: (data: any) =>
    request<{ success: boolean; data: any }>("/recurring-invoices", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateRecurring: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/recurring-invoices/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteRecurring: (id: string) => request(`/recurring-invoices/${id}`, { method: "DELETE" }),
  pauseRecurring: (id: string) => request(`/recurring-invoices/${id}/pause`, { method: "POST" }),
  resumeRecurring: (id: string) =>
    request<{ success: boolean; data: { status: string } }>(`/recurring-invoices/${id}/resume`, {
      method: "POST",
    }),
  generateRecurringNow: (id: string) =>
    request<{ success: boolean; data: { invoice_id: string } }>(
      `/recurring-invoices/${id}/generate-now`,
      {
        method: "POST",
      },
    ),

  // Activity Log
  listActivity: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/activity${query}`);
  },
  getResourceActivity: (type: string, id: string) =>
    request<{ success: boolean; data: any }>(`/activity/resource/${type}/${id}`),

  // Custom fields
  listCustomFields: () => request<{ success: boolean; data: CustomField[] }>("/custom-fields"),
  createCustomField: (
    data: CustomFieldInput & { place: FieldPlace; type: FieldType; label: string },
  ) =>
    request<{ success: boolean; data: CustomField }>("/custom-fields", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateCustomField: (id: string, data: CustomFieldInput) =>
    request<{ success: boolean; data: CustomField }>(`/custom-fields/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  orderCustomFields: (place: FieldPlace, ids: string[]) =>
    request<{ success: boolean; data: CustomField[] }>("/custom-fields/order", {
      method: "PUT",
      body: JSON.stringify({ place, ids }),
    }),
  deleteCustomField: (id: string) => request(`/custom-fields/${id}`, { method: "DELETE" }),

  // Reminder Rules
  listReminderRules: () => request<{ success: boolean; data: any }>("/reminder-rules"),
  createReminderRule: (data: any) =>
    request<{ success: boolean; data: any }>("/reminder-rules", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateReminderRule: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/reminder-rules/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  deleteReminderRule: (id: string) => request(`/reminder-rules/${id}`, { method: "DELETE" }),
  getInvoiceReminders: (invoiceId: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${invoiceId}/reminders`),
  getQuoteReminders: (quoteId: string) =>
    request<{ success: boolean; data: any }>(`/quotes/${quoteId}/reminders`),

  // Reports
  getTaxSummary: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/tax-summary${query}`);
  },
  getAgingReport: () => request<{ success: boolean; data: any }>("/reports/aging"),
  getPaymentTimes: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/payment-times${query}`);
  },
  getQuoteResults: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/quote-results${query}`);
  },
  getWrittenOff: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/written-off${query}`);
  },
  getRevenueByCustomer: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/revenue-by-customer${query}`);
  },
  getRevenueByProduct: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/revenue-by-product${query}`);
  },
  getCashFlowForecast: (months = 6) =>
    request<{ success: boolean; data: any }>(`/reports/cash-flow-forecast?months=${months}`),
  getExpensesByCategory: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/expenses-by-category${query}`);
  },
  getProfitLoss: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/profit-loss${query}`);
  },
  getCurrencyBreakdown: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/currency-breakdown${query}`);
  },
  getExchangeRate: (from: string, to?: string) => {
    const q = new URLSearchParams({ from, ...(to ? { to } : {}) }).toString();
    return request<{
      success: boolean;
      data: { from: string; to: string; rate: number | null };
    }>(`/exchange-rate?${q}`);
  },
  /** The rate a new document in `from` starts with. Null when nobody knows one. */
  getSuggestedRate: (from: string) =>
    request<{
      success: boolean;
      data: { from: string; to: string; rate: number | null };
    }>(`/exchange-rate/suggested?from=${encodeURIComponent(from)}`),
  reportCsvUrl: (report: string, params?: Record<string, string>) => {
    const filtered = params
      ? Object.fromEntries(Object.entries(params).filter(([, v]) => v))
      : undefined;
    const query = filtered ? `?${new URLSearchParams(filtered).toString()}` : "";
    return `${API_BASE}/reports/${report}/csv${query}`;
  },
  accountingExportCsvUrl: (params?: Record<string, string>) => {
    const filtered = params
      ? Object.fromEntries(Object.entries(params).filter(([, v]) => v))
      : undefined;
    const query = filtered ? `?${new URLSearchParams(filtered).toString()}` : "";
    return `${API_BASE}/reports/accounting-export/csv${query}`;
  },
  /** DATEV Buchungsstapel download. Fetched rather than opened, so a 400 can show its reason. */
  downloadDatevExport: async (params: Record<string, string>) => {
    const query = new URLSearchParams(
      Object.fromEntries(Object.entries(params).filter(([, v]) => v)),
    ).toString();
    const res = await sessionFetch(`/reports/accounting-export/datev?${query}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        code?: string;
        data?: unknown;
      } | null;
      throw new ApiError(
        body?.error || "Request failed",
        res.status,
        undefined,
        body?.code,
        body?.data,
      );
    }
    const name =
      /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ??
      "EXTF_Buchungsstapel.csv";
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },

  // Export
  backupUrl: () => `${API_BASE}/export/backup`,
  sqliteBackupUrl: () => `${API_BASE}/export/sqlite`,
  restoreUrl: () => `${API_BASE}/export/restore`,
  wipeUrl: () => `${API_BASE}/export/wipe`,
  /** Re-exposes the in-memory token so admin-only export routes can be hit via fetch directly (FormData uploads). */
  getAuthToken,

  // CSV Export
  exportCsvUrl: (
    resource: "invoices" | "customers" | "products" | "expenses",
    params?: Record<string, string>,
  ) => {
    const filtered = params
      ? Object.fromEntries(Object.entries(params).filter(([, v]) => v))
      : undefined;
    const query = filtered ? `?${new URLSearchParams(filtered).toString()}` : "";
    return `${API_BASE}/${resource}/export/csv${query}`;
  },

  // Full-text search (FTS5 across customers, products, invoices)
  searchAll: (q: string, limit = 15) =>
    request<{
      success: boolean;
      data: {
        hits: {
          kind: "invoice" | "customer" | "product";
          id: string;
          title: string;
          subtitle: string | null;
          snippet: string;
          rank: number;
        }[];
      };
    }>(`/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  // Tags
  listTags: () => request<{ success: boolean; data: { name: string; count: number }[] }>("/tags"),
  updateInvoiceTags: (id: string, tags: string[]) =>
    request<{ success: boolean; data: { tags: string[] } }>(`/invoices/${id}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tags }),
    }),
  updateQuoteTags: (id: string, tags: string[]) =>
    request<{ success: boolean; data: { tags: string[] } }>(`/quotes/${id}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tags }),
    }),
  updateCustomerTags: (id: string, tags: string[]) =>
    request<{ success: boolean; data: { tags: string[] } }>(`/customers/${id}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tags }),
    }),

  // Crater, InvoiceShelf and Invoice Ninja backup import: the zip goes with each step.
  previewBackupImport: (file: File, companyId?: string) => {
    const formData = new FormData();
    formData.append("backup", file);
    if (companyId) formData.append("company_id", companyId);
    return request<{ success: boolean; data: BackupImportPreview }>(
      "/invoices/import/backup/preview",
      { method: "POST", body: formData },
    );
  },
  runBackupImport: (file: File, companyId?: string) => {
    const formData = new FormData();
    formData.append("backup", file);
    if (companyId) formData.append("company_id", companyId);
    return request<{ success: boolean; data: BackupImportPreview & { imported: boolean } }>(
      "/invoices/import/backup",
      { method: "POST", body: formData },
    );
  },

  // CSV Import
  /** Harvest's invoice report and its line items go together; every other import has one file. */
  previewCsvImport: async (resource: CsvImportResource, files: File[]) => {
    const formData = new FormData();
    for (const file of files) formData.append("csv", file);
    return request<{ success: boolean; data: CsvImportPreview; error?: string }>(
      `${CSV_IMPORT_PATHS[resource]}/preview`,
      { method: "POST", body: formData },
    );
  },
  runCsvImport: (
    resource: CsvImportResource,
    payload: {
      csv: string;
      mapping: Record<string, string>;
      dry_run: boolean;
      /** Time only: name in the file to the id of the account that gets the entries. */
      people?: Record<string, string>;
    },
  ) =>
    request<{ success: boolean; data: CsvImportReport }>(CSV_IMPORT_PATHS[resource], {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  /**
   * Downloads a PDF the server prints (GET .../pdf, such as `/invoices/<id>/pdf`) and saves it.
   * Throws ApiError: code PDF_RENDERER_NOT_CONFIGURED (501) means print the preview instead.
   */
  downloadPdf: async (path: string): Promise<void> => {
    const res = await sessionFetch(path);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      throw new ApiError(
        body?.error || `Download failed: ${res.status}`,
        res.status,
        undefined,
        body?.code,
      );
    }
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    const name =
      (encoded ? decodeURIComponent(encoded) : /filename="([^"]+)"/.exec(disposition)?.[1]) ??
      "document.pdf";
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },

  // Invoice preview & PDF
  previewInvoice: async (id: string): Promise<string> => {
    const res = await sessionFetch(`/invoices/${id}/preview`);
    if (!res.ok) throw new Error("Failed to load preview");
    return res.text();
  },

  // Customer account statement (print-ready HTML + email)
  previewStatement: async (customerId: string, from: string, to: string): Promise<string> => {
    const res = await sessionFetch(`/customers/${customerId}/statement?from=${from}&to=${to}`);
    if (!res.ok) throw new Error("Failed to load statement");
    return res.text();
  },
  sendStatement: (
    customerId: string,
    body: { from: string; to: string; to_email?: string; subject?: string; message?: string },
  ) =>
    request<{ success: boolean; data: { message: string } }>(
      `/customers/${customerId}/statement/send`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  listSentStatements: (customerId: string) =>
    request<{ success: boolean; data: SentStatement[] }>(`/customers/${customerId}/statements`),
  getStatementSchedule: (choices: { frequency: string; day: string; filter: string }) =>
    request<{ success: boolean; data: StatementScheduleStatus }>(
      `/settings/statement-schedule?${new URLSearchParams(choices)}`,
    ),

  // Client Portal
  getPortalInvoices: (token: string) =>
    request<{
      success: boolean;
      data: {
        customer: { name: string; email: string };
        settings: { company_name: string; company_logo: string };
        invoices: Array<{
          id: string;
          type: string;
          invoice_number: string;
          status: string;
          total: number;
          open_amount: number;
          early_payment: { amount: number; until: string } | null;
          currency: string;
          issue_date: string;
          due_date: string | null;
          share_token: string | null;
          message_count: number;
          files: CustomerFile[];
        }>;
        amount_locale: string;
        quotes: PortalQuote[];
        downloads: PortalDownload[];
        stripe_enabled: boolean;
        save_card_offered: boolean;
      };
    }>(`/public/portal/${token}`),
  portalFileUrl: (token: string, invoiceId: string, fileId: string) =>
    `${API_BASE}/public/portal/${token}/invoices/${invoiceId}/attachments/${fileId}`,
  portalZipUrl: (token: string, { year, quarter }: PortalDownload) =>
    `${API_BASE}/public/portal/${token}/invoices.zip?year=${year}${quarter ? `&quarter=${quarter}` : ""}`,
  getPortalInvoiceComments: (token: string, invoiceId: string) =>
    request<{
      success: boolean;
      data: {
        id: string;
        author_type: string;
        author_name: string;
        body: string;
        created_at: string;
      }[];
    }>(`/public/portal/${token}/invoices/${invoiceId}/comments`),
  postPortalInvoiceComment: (token: string, invoiceId: string, body: string) =>
    request<{ success: boolean; data: any }>(
      `/public/portal/${token}/invoices/${invoiceId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body }),
      },
    ),
  getPortalPaymentMethods: (token: string) =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        brand: string | null;
        last4: string | null;
        exp_month: number | null;
        exp_year: number | null;
        is_default: number;
        created_at: string;
      }>;
    }>(`/public/portal/${token}/payment-methods`),
  deletePortalPaymentMethod: (token: string, id: string) =>
    request<{ success: boolean; data: { message: string } }>(
      `/public/portal/${token}/payment-methods/${id}`,
      { method: "DELETE" },
    ),

  // Outgoing webhooks
  listOutgoingWebhookEvents: () =>
    request<{ success: boolean; data: { events: string[] } }>("/outgoing-webhooks/events"),
  listOutgoingWebhooks: () =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        name: string;
        url: string;
        events: string;
        preset: string;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>;
    }>("/outgoing-webhooks"),
  createOutgoingWebhook: (data: {
    name: string;
    url: string;
    events: string[];
    preset?: string;
    is_active?: boolean;
  }) =>
    request<{ success: boolean; data: any }>("/outgoing-webhooks", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateOutgoingWebhook: (
    id: string,
    data: Partial<{
      name: string;
      url: string;
      events: string[];
      preset: string;
      is_active: boolean;
    }>,
  ) =>
    request<{ success: boolean; data: any }>(`/outgoing-webhooks/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  /** Gives the webhook a new signing secret and returns it, this once. */
  renewOutgoingWebhookSecret: (id: string) =>
    request<{ success: boolean; data: { secret: string } }>(`/outgoing-webhooks/${id}/secret`, {
      method: "POST",
    }),
  deleteOutgoingWebhook: (id: string) => request(`/outgoing-webhooks/${id}`, { method: "DELETE" }),
  listWebhookDeliveries: (id: string, limit = 50) =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        webhook_id: string;
        event_type: string;
        payload: string | null;
        status_code: number | null;
        response_body: string | null;
        error_message: string | null;
        attempt_count: number;
        created_at: string;
        status: "pending" | "delivered" | "failed";
        next_attempt_at: string | null;
      }>;
    }>(`/outgoing-webhooks/${id}/deliveries?limit=${limit}`),
  /** Sends one webhook.test event to the webhook and returns the logged delivery. */
  testOutgoingWebhook: (id: string) =>
    request<{
      success: boolean;
      data: {
        id: string;
        event_type: string;
        status_code: number | null;
        error_message: string | null;
      };
    }>(`/outgoing-webhooks/${id}/test`, { method: "POST" }),
  retryWebhookDelivery: (id: string) =>
    request<{ success: boolean; data: any }>(`/outgoing-webhooks/deliveries/${id}/retry`, {
      method: "POST",
    }),

  // API tokens (public REST API / integrations)
  listApiTokenScopes: () =>
    request<{
      success: boolean;
      data: { resources: string[]; actions: string[]; plugins?: string[] };
    }>("/api-tokens/scopes"),
  listApiTokens: () =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        name: string;
        token_prefix: string;
        scopes: string[];
        last_used_at: string | null;
        created_at: string;
      }>;
    }>("/api-tokens"),
  createApiToken: (data: { name: string; scopes?: string[] }) =>
    request<{ success: boolean; data: { id: string; token: string } }>("/api-tokens", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteApiToken: (id: string) => request(`/api-tokens/${id}`, { method: "DELETE" }),

  // Signed-in devices (mobile app sessions)
  listDeviceSessions: () =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        name: string;
        platform: "ios" | "android" | "macos" | "browser";
        model: string | null;
        os_version: string | null;
        app_version: string | null;
        created_at: string;
        last_seen_at: string | null;
        expires_at: string;
        current: boolean;
      }>;
    }>("/auth/device-sessions"),
  revokeDeviceSession: (id: string) =>
    request(`/auth/device-sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Two-factor authentication of the signed-in user
  getTwoFactor: () => request<{ success: boolean; data: TwoFactorStatus }>("/auth/two-factor"),
  setupTwoFactor: (password: string) =>
    request<{ success: boolean; data: TwoFactorSetup }>("/auth/two-factor/setup", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  enableTwoFactor: (code: string) =>
    request<{ success: boolean; data: { recovery_codes: string[]; session_token: string } }>(
      "/auth/two-factor/enable",
      { method: "POST", body: JSON.stringify({ code }) },
    ),
  renewRecoveryCodes: (password: string, code: string) =>
    request<{ success: boolean; data: { recovery_codes: string[] } }>(
      "/auth/two-factor/recovery-codes",
      { method: "POST", body: JSON.stringify({ password, code }) },
    ),
  disableTwoFactor: (password: string, code: string) =>
    request("/auth/two-factor/disable", {
      method: "POST",
      body: JSON.stringify({ password, code }),
    }),

  // Feedback
  submitFeedback: (data: { message: string; page_url?: string }) =>
    request<{ success: boolean; data: any }>("/feedback", {
      method: "POST",
      body: JSON.stringify(data),
    }),
};

// ---- Backup import (Crater, InvoiceShelf, Invoice Ninja) --------------------

export interface BackupImportCounts {
  customers: number;
  products: number;
  invoices: number;
  payments: number;
  quotes: number;
  recurring: number;
  expenses: number;
  recurring_expenses: number;
}

export interface BackupImportCompany {
  id: string;
  name: string;
  currency: string | null;
  counts: { customers: number; invoices: number; quotes: number; expenses: number };
}

export interface BackupImportDifference {
  kind: "invoice" | "quote" | "recurring" | "expense" | "recurring_expense";
  number: string;
  currency: string;
  field: "total" | "open" | "amount" | "missing";
  source: number | null;
  inkvoice: number | null;
  reason:
    | "compound_tax"
    | "payments_mismatch"
    | "number_taken"
    | "in_trash"
    | "unsupported_frequency"
    | "no_customer"
    | null;
}

/** A limit in the way of an import. `upgrade` marks one an overlay's plans lift. */
export interface BackupImportRefusal {
  error: string;
  code: string;
  upgrade?: boolean;
  [detail: string]: unknown;
}

export interface CsvImportPreview {
  headers: string[];
  sample_rows: string[][];
  total_rows: number;
  suggested_mapping: Record<string, string>;
  available_fields: readonly string[];
  /** Custom fields a column can go into: the name for the mapping, and the label. */
  custom_fields?: { name: string; label: string }[];
  /** Two files joined to one, which the import goes on with. */
  csv?: string;
  lines_without_invoice?: number;
}

/** What a CSV import did, or would do in a dry run. Not every import fills every field. */
export interface CsvImportReport {
  dry_run?: boolean;
  would_create?: number;
  would_update?: number;
  created?: number;
  updated?: number;
  new_customers?: number;
  customers_created?: number;
  skipped_existing?: number;
  failed?: number;
  errors: { row: number; reason: string }[];
  first_preview?: Record<string, unknown>[];
  /** Invoice numbers. */
  written_off?: string[];
  paid_amount_unknown?: string[];
  /** What the file says as a status and the import can't read. */
  unknown_statuses?: string[];
  /** The first date that can be read both ways when nothing in the file says which, and the day it was read as. */
  date_read?: { text: string; day: string } | null;
  /** Time entries. */
  hours?: number;
  new_projects?: number;
  skipped_empty?: number;
  other_currency?: string[];
  people?: { name: string; entries: number; user_id: string | null }[];
}

const CSV_IMPORT_PATHS: Record<CsvImportResource, string> = {
  customers: "/customers/import",
  products: "/products/import",
  expenses: "/expenses/import",
  invoices: "/invoices/import",
  time: "/plugins/time-tracker/import",
};

export interface BackupImportPreview {
  source: {
    app: "crater" | "invoiceshelf" | "invoiceninja";
    version: string | null;
    /** The database in the backup; "json" when it holds a JSON file instead. */
    dialect: "mysql" | "postgres" | "sqlite" | "json";
    payment_shape: "invoice_column" | "allocations";
  };
  companies: BackupImportCompany[];
  needs_company: boolean;
  company: BackupImportCompany | null;
  counts: { source: BackupImportCounts; inkvoice: BackupImportCounts } | null;
  totals: {
    currency: string;
    source_revenue: number;
    inkvoice_revenue: number;
    source_open: number;
    inkvoice_open: number;
  }[];
  differences: BackupImportDifference[];
  will_create: BackupImportCounts & { taxes: number; custom_fields: number };
  existing: { invoices: number; quotes: number; recurring: number; expenses: number };
  rounding_adjusted: number;
  warnings: { code: string; count: number; detail?: string }[];
  refusal: BackupImportRefusal | null;
  can_import: boolean;
}
