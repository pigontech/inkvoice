export type EinvoiceSeverity = "error" | "warning";

export interface EinvoiceIssue {
  severity: EinvoiceSeverity;
  /** Stable id; the app shows the message translated by this code. */
  code: string;
  /** English text, for API clients and codes the app has no translation for. */
  message: string;
  /** The values inside `message`, so a client can word it in another language. */
  params?: Record<string, string>;
}

export function error(
  code: string,
  message: string,
  params?: Record<string, string>,
): EinvoiceIssue {
  return { severity: "error", code, message, ...(params && { params }) };
}

export function warning(
  code: string,
  message: string,
  params?: Record<string, string>,
): EinvoiceIssue {
  return { severity: "warning", code, message, ...(params && { params }) };
}
