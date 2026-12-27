import { ApiError, isUnreachable } from "@/api/client";
import type { TFunction } from "@/i18n";
import { formatFeePercent } from "@/lib/card-fee";
import { formatCurrency, formatDate } from "@/lib/utils";

/** What fetch says when no answer came, in English in every browser: Chrome, Firefox, Safari. */
const NO_ANSWER = /^(Failed to fetch|NetworkError when attempting to fetch|Load failed)/;

/** What can still be credited on an invoice that has credit notes, and what to do for more. */
export function creditLimitText(amount: number, currency: string, t: TFunction): string {
  return amount > 0
    ? t("credit_note_dialog.limit", { amount: formatCurrency(amount, currency) })
    : t("credit_note_dialog.limit_none");
}

/**
 * User-facing message for API failures and thrown errors.
 *
 * Resolution order:
 * 1. If the backend returned a `code`, use it to pick a translated message.
 * 2. Otherwise fall back to status-based heuristics, preferring the message the
 *    backend sent if it's specific (i.e. not the generic "Request failed").
 * 3. As a last resort, use a generic translated string.
 */
export function formatApiError(err: unknown, t: TFunction): string {
  if (err instanceof ApiError) {
    // Code-based resolution (preferred — backend tells us what went wrong)
    switch (err.code) {
      case "UNAUTHORIZED":
        return t("common.error_session_expired");
      case "INVALID_CREDENTIALS":
        return t("auth.invalid_credentials");
      case "RATE_LIMITED":
        return t("two_factor.error_too_many");
      case "FORBIDDEN":
        return t("common.error_forbidden");
      case "DEMO_ACCOUNT_LOCKED":
        return t("common.error_demo_account_locked");
      case "DEMO_UPLOADS_OFF":
        return t("common.error_demo_uploads");
      case "ATTACHMENT_NOT_FOUND":
        return t("invoice_files.gone");
      case "CUSTOM_FIELD_IN_USE":
        return t("custom_fields.in_use");
      case "TOO_MANY_FIELDS":
        return t("custom_fields.too_many", { limit: (err.data as { limit: number }).limit });
      case "TOO_MANY_WEBHOOKS":
        return t("webhooks.too_many", { limit: (err.data as { limit: number }).limit });
      case "CUSTOMER_IN_USE":
        return t(`customers.in_use.${(err.data as { by: string }).by}`);
      case "CREDIT_NOTE":
        return t("invoices.credit_note_not_editable");
      case "CREDIT_LIMIT": {
        const { creditable_amount, currency } = err.data as {
          creditable_amount: number;
          currency: string;
        };
        return creditLimitText(creditable_amount, currency, t);
      }
      case "QUOTE_OPTION_REQUIRED":
        return t("quotes.option_required");
      case "QUOTE_OPTION_UNKNOWN":
      case "QUOTE_CHANGED":
        return t("quotes.option_changed");
      case "UNKNOWN_CURRENCY":
        return t("common.error_unknown_currency", err.data as { currency: string });
      case "IN_TRASH":
        return t("common.error_in_trash");
      case "PAYMENT_IN_TRASH":
        return t("group_payment.in_trash", {
          number: (err.data as { invoice_number: string }).invoice_number,
        });
      case "PAYMENT_REFERENCE_TAKEN": {
        const text = t("record_payment.reference_taken");
        // One of several invoices that a payment covers.
        const about = err.data as { invoice_number: string } | undefined;
        return about ? `${about.invoice_number}: ${text}` : text;
      }
      case "USERNAME_TAKEN":
        return t("users.username_taken");
      case "CATEGORY_EXISTS":
        return t("product_settings.category_exists");
      case "UNIT_EXISTS":
        return t("product_settings.unit_exists");
      case "ENTRY_GONE":
        return t("common.error_entry_gone");
      case "ALREADY_EXISTS":
        return t("common.error_already_exists");
      case "STILL_USED":
        return t("common.error_still_used");
      case "CARD_FEE_UNAVAILABLE":
        return t("card_fee.error_unavailable");
      case "CARD_FEE_PERCENT":
        return t("card_fee.error_percent", {
          limit: formatFeePercent((err.data as { limit: number }).limit),
        });
      case "CARD_FEE_CONFIRM":
        return t("card_fee.error_confirm");
      case "NO_CASH":
        return t("record_payment.no_cash");
      case "NO_CASH_REFUND":
        return t("refund.no_cash");
      case "CASH_NEEDS_COUNTRY":
        return t("record_payment.cash_needs_country");
      case "DATEV_OPTIONS": {
        const { problem, digits } = err.data as { problem: string; digits?: number };
        return t(`reports.datev_problem.${problem}`, { digits: digits ?? "" });
      }
      case "REBILL_REFUSED": {
        const about = err.data as {
          reason: string;
          name: string;
          expense_date: string;
          total: number;
          currency: string;
          customer_name: string | null;
        };
        if (about.reason === "not_found") return t("expenses.rebill_refused.not_found");
        // Monthly bills look alike, so the date, the amount and the customer are named too.
        const expense = [
          about.name,
          formatDate(about.expense_date),
          formatCurrency(about.total, about.currency),
          about.customer_name,
        ]
          .filter(Boolean)
          .join(", ");
        return t(`expenses.rebill_refused.${about.reason}`, { expense });
      }
      case "PAYLOAD_TOO_LARGE":
        return t("common.error_request_too_large");
      case "IBAN_INVALID":
        return t("settings.iban_invalid");
      case "BIC_INVALID":
        return t("settings.bic_invalid");
      case "INTERNAL_ERROR":
        return t("common.error_server");
      case "VALIDATION_FAILED":
        if (err.errors) {
          const first = Object.values(err.errors)
            .flat()
            .find((m) => typeof m === "string" && m.length > 0);
          if (first) return first;
        }
        if (err.message && err.message !== "Request failed") return err.message;
        return t("common.error_request_failed");
    }

    // Status-based fallback for legacy responses without a code
    // A refused sign-in has a code. The server's words for an ended session are for API clients.
    if (err.status === 401) return t("common.error_session_expired");
    if (err.status === 403) {
      return err.message && err.message !== "Request failed"
        ? err.message
        : t("common.error_forbidden");
    }
    if (err.status === 413) {
      return t("common.error_request_too_large");
    }
    if (err.status === 500) {
      return t("common.error_server");
    }
    if (err.status === 400 && err.errors && Object.keys(err.errors).length > 0) {
      const first = Object.values(err.errors)
        .flat()
        .find((m) => typeof m === "string" && m.length > 0);
      if (first) return first;
    }
    if (isUnreachable(err)) return t("common.error_unavailable");
    if (err.message && err.message !== "Request failed" && err.message !== "Unauthorized") {
      return err.message;
    }
    return t("common.error_request_failed");
  }
  // No answer came. A TypeError with other words is a fault of the app and keeps them.
  if (err instanceof TypeError && NO_ANSWER.test(err.message)) {
    return t("common.error_unavailable");
  }
  if (err instanceof Error) {
    if (err.message === "Unauthorized") return t("common.error_session_expired");
    if (err.message) return err.message;
  }
  return t("common.error_request_failed");
}
