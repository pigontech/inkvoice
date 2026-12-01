import type { EinvoiceIssue } from "@/lib/einvoice-issues";

const API_BASE = "/api/v1";

let authToken: string | null = null;
let onUnauthorized: (() => void) | null = null;
let onUpgradeRequired: ((message: string) => void) | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setOnUnauthorized(callback: () => void) {
  onUnauthorized = callback;
}

export function setOnUpgradeRequired(callback: (message: string) => void) {
  onUpgradeRequired = callback;
}

/**
 * Low-level request helper (auth header, 401/402 handling, error shaping).
 * Exported so a downstream overlay can build additional API methods on the
 * same machinery.
 */
export interface TimeMonthOverview {
  terms: {
    hourly_rate: number;
    included_minutes_per_month: number;
    included_from: string | null;
  } | null;
  entries: Array<{ id: string; work_date: string; minutes: number; description: string }>;
  releases: Array<{ id: string; month: string; minutes: number; expired_year: string }>;
  expired: Array<{ year: string; minutes: number; released_minutes: number }>;
  balance: {
    month: string;
    worked_minutes: number;
    released_minutes: number;
    credit_before_minutes: number;
    credit_used_minutes: number;
    credit_after_minutes: number;
    overage_minutes: number;
    billed_minutes: number;
    amount: number;
  };
  settlement: { invoice_id: string | null } | null;
  open: boolean;
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
  };

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  if (!(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });

  const ct = res.headers.get("content-type") || "";
  let data: {
    success?: boolean;
    error?: string;
    code?: string;
    errors?: Record<string, string[]>;
    data?: unknown;
    upgrade?: boolean;
  } = {};

  if (ct.includes("application/json")) {
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }
  }

  if (res.status === 401) {
    const msg =
      typeof data.error === "string" && data.error.length > 0 ? data.error : "Unauthorized";
    // Both steps of the sign-in flow answer 401 for bad credentials; that is
    // an expected outcome there, not an expired session to tear down.
    if (path !== "/auth/login" && path !== "/auth/2fa/verify") {
      authToken = null;
      if (onUnauthorized) onUnauthorized();
    }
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
    throw new ApiError(msg, res.status, data.errors, data.code);
  }

  return data as T;
}

export type ApiErrorCode =
  | "NOT_FOUND"
  | "VALIDATION_FAILED"
  | "FORBIDDEN"
  | "UNAUTHORIZED"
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

  constructor(message: string, status: number, errors?: Record<string, string[]>, code?: string) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.code = code;
  }
}

export interface SessionPayload {
  token: string;
  user: {
    id: string;
    username: string;
    email: string | null;
    display_name: string | null;
    is_admin: boolean;
  };
}

/** A password-only login either finishes, or hands back a 2FA challenge. */
export interface MfaChallengePayload {
  mfa_required: true;
  mfa_token: string;
}

export type LoginPayload = SessionPayload | MfaChallengePayload;

export function isMfaChallenge(data: LoginPayload): data is MfaChallengePayload {
  return "mfa_required" in data;
}

export interface AttachmentRecord {
  id: string;
  entity_type: string;
  entity_id: string;
  file_name: string;
  content_type: string | null;
  bytes: number;
  sha256: string;
  uploaded_by: string | null;
  created_at: string;
}

export interface TwoFactorStatus {
  enabled: boolean;
  confirmed_at: string | null;
  recovery_codes_remaining: number;
  pending: boolean;
}

export const api = {
  // Auth
  login: (username: string, password: string) =>
    request<{ success: boolean; data: LoginPayload }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),

  verifyTwoFactor: (mfaToken: string, code: string) =>
    request<{ success: boolean; data: SessionPayload }>("/auth/2fa/verify", {
      method: "POST",
      body: JSON.stringify({ mfa_token: mfaToken, code }),
    }),

  getTwoFactorStatus: () => request<{ success: boolean; data: TwoFactorStatus }>("/auth/2fa"),

  setupTwoFactor: () =>
    request<{
      success: boolean;
      data: { secret: string; otpauth_uri: string; qr: string };
    }>("/auth/2fa/setup", { method: "POST", body: JSON.stringify({}) }),

  enableTwoFactor: (code: string) =>
    request<{ success: boolean; data: { recovery_codes: string[] } }>("/auth/2fa/enable", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),

  disableTwoFactor: (password: string) =>
    request<{ success: boolean }>("/auth/2fa/disable", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),

  logout: () => request("/auth/logout", { method: "POST" }),

  // Attachments
  listAttachments: (entityType: string, entityId: string) =>
    request<{ success: boolean; data: AttachmentRecord[] }>(
      `/attachments?entity_type=${encodeURIComponent(entityType)}&entity_id=${encodeURIComponent(entityId)}`,
    ),

  uploadAttachment: (entityType: string, entityId: string, file: File) => {
    const form = new FormData();
    form.append("entity_type", entityType);
    form.append("entity_id", entityId);
    form.append("file", file);
    // No Content-Type header: the browser has to set the multipart boundary.
    return request<{ success: boolean; data: AttachmentRecord }>("/attachments", {
      method: "POST",
      body: form,
    });
  },

  deleteAttachment: (id: string) => request(`/attachments/${id}`, { method: "DELETE" }),

  attachmentDownloadUrl: (id: string) => `/api/v1/attachments/${id}/download`,

  listMissingReceipts: (year: number) =>
    request<{
      success: boolean;
      data: Array<{
        id: string;
        expense_date: string;
        vendor: string | null;
        description: string | null;
        total: number;
        currency: string;
      }>;
    }>(`/export/year/${year}/missing-receipts`),

  validateCustomerVat: (id: string) =>
    request<{
      success: boolean;
      data: {
        status: "valid" | "invalid" | "unsupported" | "unavailable";
        name: string | null;
        address: string | null;
        checked_at: string | null;
        detail?: string;
      };
    }>(`/customers/${id}/validate-vat`, { method: "POST" }),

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
  markPaid: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/mark-paid`, { method: "POST" }),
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
  createCreditNote: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/credit-note`, { method: "POST" }),
  listCreditNotes: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/credit-notes`),
  recordPayment: (id: string, data: any) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/payments`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  listPayments: (id: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/payments`),
  deletePayment: (invoiceId: string, paymentId: string) =>
    request(`/invoices/${invoiceId}/payments/${paymentId}`, { method: "DELETE" }),
  sendInvoice: (
    id: string,
    data?: {
      to?: string;
      subject?: string;
      message?: string;
      from?: string;
      reply_to?: string;
      attach_einvoice?: boolean;
    },
  ) =>
    request<{ success: boolean; data: any }>(`/invoices/${id}/send`, {
      method: "POST",
      body: JSON.stringify(data || {}),
    }),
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
  getCustomer: (id: string) => request<{ success: boolean; data: any }>(`/customers/${id}`),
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
  listTimeCustomers: () =>
    request<{ success: boolean; data: Array<{ customer_id: string; name: string }> }>(
      "/time-tracking/customers",
    ),
  getTimeMonth: (customerId: string, month: string) =>
    request<{ success: boolean; data: TimeMonthOverview }>(
      `/time-tracking/${customerId}/months/${month}`,
    ),
  saveTimeTerms: (
    customerId: string,
    data: { hourly_rate: number; included_minutes_per_month: number; included_from: string | null },
  ) =>
    request<{ success: boolean }>(`/time-tracking/${customerId}/terms`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),
  createTimeEntry: (
    customerId: string,
    data: { work_date: string; minutes: number; description: string },
  ) =>
    request<{ success: boolean }>(`/time-tracking/${customerId}/entries`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteTimeEntry: (customerId: string, entryId: string) =>
    request<{ success: boolean }>(`/time-tracking/${customerId}/entries/${entryId}`, {
      method: "DELETE",
    }),
  releaseExpiredCredit: (
    customerId: string,
    data: { month: string; expired_year: string; minutes: number },
  ) =>
    request<{ success: boolean }>(`/time-tracking/${customerId}/releases`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteCreditRelease: (customerId: string, releaseId: string) =>
    request<{ success: boolean }>(`/time-tracking/${customerId}/releases/${releaseId}`, {
      method: "DELETE",
    }),
  settleTimeMonth: (customerId: string, month: string) =>
    request<{ success: boolean; data: { invoice_id: string | null } }>(
      `/time-tracking/${customerId}/months/${month}/settle`,
      { method: "POST" },
    ),
  reopenTimeMonth: (customerId: string, month: string) =>
    request<{ success: boolean }>(`/time-tracking/${customerId}/months/${month}/reopen`, {
      method: "POST",
    }),
  getInvoiceComments: (invoiceId: string) =>
    request<{
      success: boolean;
      data: {
        id: string;
        author_type: string;
        author_name: string;
        body: string;
        created_at: string;
      }[];
    }>(`/invoices/${invoiceId}/comments`),
  postInvoiceComment: (invoiceId: string, body: string) =>
    request<{ success: boolean; data: any }>(`/invoices/${invoiceId}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    }),

  // Products
  listProducts: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/products${query}`);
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
  getExpense: (id: string) => request<{ success: boolean; data: any }>(`/expenses/${id}`),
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
  batchExpenses: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
    }>("/expenses/batch", { method: "POST", body: JSON.stringify({ ids, action }) }),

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

  // Settings
  listActivity: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/activity${query}`);
  },
  getSettings: () => request<{ success: boolean; data: Record<string, string> }>("/settings"),
  updateSettings: (data: Record<string, string>) =>
    request<{ success: boolean; data: Record<string, string> }>("/settings", {
      method: "PUT",
      body: JSON.stringify(data),
    }),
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

  // Public
  getPublicConfig: () =>
    request<{
      success: boolean;
      data: {};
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
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
    }>("/invoices/trash/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),

  // Batch operations
  batchInvoices: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
    }>("/invoices/batch", {
      method: "POST",
      body: JSON.stringify({ ids, action }),
    }),
  batchCustomers: (ids: string[], action: string) =>
    request<{
      success: boolean;
      data: { succeeded: number; failed: number; errors: { id: string; reason: string }[] };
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
  // Quotes
  listQuotes: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/quotes${query}`);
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
  acceptQuote: (id: string) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/accept`, { method: "POST" }),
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
  duplicateQuote: (id: string) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/duplicate`, { method: "POST" }),
  getNextQuoteNumber: () =>
    request<{ success: boolean; data: { number: string } }>("/quotes/next-number"),
  sendQuote: (
    id: string,
    data?: {
      to?: string;
      subject?: string;
      message?: string;
      from?: string;
      reply_to?: string;
    },
  ) =>
    request<{ success: boolean; data: any }>(`/quotes/${id}/send`, {
      method: "POST",
      body: JSON.stringify(data || {}),
    }),
  previewQuote: async (id: string): Promise<string> => {
    const headers: Record<string, string> = {};
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(`${API_BASE}/quotes/${id}/preview`, {
      headers,
      credentials: "include",
    });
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
  resumeRecurring: (id: string) => request(`/recurring-invoices/${id}/resume`, { method: "POST" }),
  generateRecurringNow: (id: string) =>
    request<{ success: boolean; data: { invoice_id: string } }>(
      `/recurring-invoices/${id}/generate-now`,
      {
        method: "POST",
      },
    ),

  getResourceActivity: (type: string, id: string) =>
    request<{ success: boolean; data: any }>(`/activity/resource/${type}/${id}`),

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

  // Reports
  getTaxSummary: (params?: Record<string, string>) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : "";
    return request<{ success: boolean; data: any }>(`/reports/tax-summary${query}`);
  },
  getAgingReport: () => request<{ success: boolean; data: any }>("/reports/aging"),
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
  getEuerReport: (year: number) =>
    request<{ success: boolean; data: any }>(`/reports/euer?year=${year}`),
  reportCsvUrl: (report: string, params?: Record<string, string>) => {
    const filtered = params
      ? Object.fromEntries(Object.entries(params).filter(([, v]) => v))
      : undefined;
    const query = filtered ? `?${new URLSearchParams(filtered).toString()}` : "";
    return `${API_BASE}/reports/${report}/csv${query}`;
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
  updateCustomerTags: (id: string, tags: string[]) =>
    request<{ success: boolean; data: { tags: string[] } }>(`/customers/${id}/tags`, {
      method: "PUT",
      body: JSON.stringify({ tags }),
    }),

  // CSV Import
  previewCsvImport: async (
    resource: "customers" | "products" | "expenses",
    file: File,
  ): Promise<{
    success: boolean;
    data: {
      headers: string[];
      sample_rows: string[][];
      total_rows: number;
      suggested_mapping: Record<string, string>;
      available_fields: readonly string[];
    };
    error?: string;
  }> => {
    const formData = new FormData();
    formData.append("csv", file);
    return request(`/${resource}/import/preview`, { method: "POST", body: formData });
  },
  runCsvImport: (
    resource: "customers" | "products" | "expenses",
    payload: { csv: string; mapping: Record<string, string>; dry_run: boolean },
  ) =>
    request<{
      success: boolean;
      data: {
        dry_run?: boolean;
        would_create?: number;
        created?: number;
        failed?: number;
        errors: { row: number; reason: string }[];
        first_preview?: Record<string, unknown>[];
      };
    }>(`/${resource}/import`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Invoice preview & PDF
  previewInvoice: async (id: string): Promise<string> => {
    const headers: Record<string, string> = {};
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    const res = await fetch(`${API_BASE}/invoices/${id}/preview`, {
      headers,
      credentials: "include",
    });
    if (!res.ok) throw new Error("Failed to load preview");
    return res.text();
  },

  // Customer account statement (print-ready HTML + email)
  previewStatement: async (customerId: string, from: string, to: string): Promise<string> => {
    const headers: Record<string, string> = {};
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(`${API_BASE}/customers/${customerId}/statement?from=${from}&to=${to}`, {
      headers,
      credentials: "include",
    });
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

  // Client Portal
  getPortalInvoices: (token: string) =>
    request<{
      success: boolean;
      data: {
        customer: { name: string; email: string };
        invoices: Array<{
          id: string;
          invoice_number: string;
          status: string;
          total: number;
          currency: string;
          issue_date: string;
          due_date: string | null;
        }>;
      };
    }>(`/public/portal/${token}`),
  portalYearZipUrl: (token: string, year: number) =>
    `${API_BASE}/public/portal/${token}/invoices.zip?year=${year}`,
  portalInvoicePreviewUrl: (token: string, invoiceId: string) =>
    `${API_BASE}/public/portal/${token}/invoices/${invoiceId}/preview`,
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
      }>;
    }>(`/outgoing-webhooks/${id}/deliveries?limit=${limit}`),
  retryWebhookDelivery: (id: string) =>
    request<{ success: boolean; data: any }>(`/outgoing-webhooks/deliveries/${id}/retry`, {
      method: "POST",
    }),
};
