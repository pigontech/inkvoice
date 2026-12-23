type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The server's own reasons why an email did not go out. The API gives them in English. */
export const OWN_REASONS: Record<string, string> = {
  "No recipient email address": "send_error.no_recipient",
  "Email is not configured": "send_error.not_configured",
  "SMTP is not configured": "send_error.not_configured",
  "Email could not be delivered": "send_error.not_delivered",
  "The public address is not set": "send_error.no_public_address",
};
const REFUSED = "The mail server refused ";

/** Why an email did not go out, for the user. What the mail server said stays as it is. */
export function sendError(error: string, t: Translate): string {
  if (error.startsWith(REFUSED)) {
    return t("send_error.refused", { to: error.slice(REFUSED.length) });
  }
  const key = OWN_REASONS[error];
  return key ? t(key) : error;
}
