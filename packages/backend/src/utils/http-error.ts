import type { UI_LANGUAGES } from "../types/user";

/**
 * Stable, machine-readable identifiers for common error categories. Routes are
 * free to ignore this and just throw with `(status, message)`, but using a code
 * lets the client distinguish e.g. "couldn't find a customer" from "couldn't
 * find an invoice" without string-matching the message.
 *
 * Add new codes here as needed — they're additive, not exhaustive.
 */
export type ErrorCode =
  | "NOT_FOUND"
  | "VALIDATION_FAILED"
  | "FORBIDDEN"
  | "UNAUTHORIZED"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "PLAN_LIMIT"
  | "PDF_RENDERER_NOT_CONFIGURED"
  | "PDF_RENDER_FAILED"
  | "BACKUP_UNREADABLE"
  | "BACKUP_TOO_LARGE"
  | "BACKUP_DATABASE_TOO_LARGE"
  | "IMPORT_DIFFERS"
  | "FILE_TYPE_NOT_ALLOWED"
  | "FILE_TOO_LARGE"
  | "FILES_TOO_LARGE"
  | "TOO_MANY_FILES"
  | "ATTACHMENT_NOT_FOUND"
  | "DEMO_UPLOADS_OFF"
  | "BASE_CURRENCY_RATE_MISSING"
  | "CREDIT_NOTE"
  | "CREDIT_LIMIT"
  | "CUSTOM_FIELD_IN_USE"
  | "TOO_MANY_FIELDS"
  | "TOO_MANY_WEBHOOKS"
  | "IN_TRASH"
  | "PAYMENT_IN_TRASH"
  | "PAYMENT_REFERENCE_TAKEN"
  | "NOTHING_DUE"
  | "PAYMENT_PROCESSING"
  | "PAYMENT_UNAVAILABLE"
  | "PAYMENT_UNCONFIRMED"
  | "AMOUNT_CHANGED"
  | "CARD_DECLINED"
  | "CARD_FORM_UNAVAILABLE"
  | "CARD_FEE_UNAVAILABLE"
  | "CARD_FEE_PERCENT"
  | "CARD_FEE_CONFIRM"
  | "QUOTE_CHANGED"
  | "UNKNOWN_CURRENCY"
  | "QUOTE_OPTION_REQUIRED"
  | "QUOTE_OPTION_UNKNOWN"
  | "NOT_FOR_PROFORMA"
  | "KIND_FIXED"
  | "USERNAME_TAKEN"
  | "CATEGORY_EXISTS"
  | "UNIT_EXISTS"
  | "ENTRY_GONE"
  | "ALREADY_EXISTS"
  | "STILL_USED"
  | "NO_CASH"
  | "NO_CASH_REFUND"
  | "CASH_NEEDS_COUNTRY"
  | "DATEV_OPTIONS"
  | "REBILL_REFUSED"
  | "IBAN_INVALID"
  | "BIC_INVALID"
  | "INTERNAL_ERROR";

export class HttpError extends Error {
  readonly status: number;
  readonly errors?: Record<string, string[]>;
  readonly code?: ErrorCode;
  /** What the client needs to say it in its own words, such as an amount. */
  readonly data?: Record<string, unknown>;
  /** The message in every language of the app, for clients that show it as it is. */
  readonly texts?: Record<(typeof UI_LANGUAGES)[number], string>;

  constructor(
    status: number,
    message: string,
    errors?: Record<string, string[]>,
    code?: ErrorCode,
    data?: Record<string, unknown>,
    texts?: Record<(typeof UI_LANGUAGES)[number], string>,
  ) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.errors = errors;
    this.code = code;
    this.data = data;
    this.texts = texts;
  }
}
