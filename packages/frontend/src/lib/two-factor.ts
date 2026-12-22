import { ApiError } from "@/api/client";
import type { TFunction } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatDate, getCurrentLocale } from "@/lib/utils";

/** From this many recovery codes on, the app asks to get new ones. */
export const FEW_RECOVERY_CODES = 3;

const APP_CODE_LENGTH = 6;

/** What was typed or pasted as an app code: "123 456" counts as 123456. */
export function appCodeDigits(text: string): string {
  return text.replace(/[^0-9]/g, "").slice(0, APP_CODE_LENGTH);
}

export function isAppCode(code: string): boolean {
  return code.length === APP_CODE_LENGTH;
}

/** The key in groups of four, which are easier to type. */
export function groupKey(key: string): string {
  return key.replace(/(.{4})(?=.)/g, "$1 ");
}

/** The challenge of a sign-in that needs a code now, or null for any other error. */
export function twoFactorChallenge(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== "TWO_FACTOR_REQUIRED") return null;
  const challenge = (err.data as { challenge?: unknown } | undefined)?.challenge;
  return typeof challenge === "string" ? challenge : null;
}

/** When a lock ends: the time, with the date when that is not today. */
export function lockEnd(seconds: number, now = new Date()): string {
  const end = new Date(now.getTime() + seconds * 1000);
  const time = end.toLocaleTimeString(getCurrentLocale(), { hour: "2-digit", minute: "2-digit" });
  return end.toDateString() === now.toDateString()
    ? time
    : `${formatDate(end.toISOString())} ${time}`;
}

/** What went wrong with a password or a code, in the interface language. */
export function twoFactorError(err: unknown, t: TFunction): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "INVALID_CODE":
        return t("two_factor.error_code");
      case "WRONG_PASSWORD":
        return t("two_factor.error_password");
      case "CODE_LOCKED": {
        const seconds = (err.data as { retry_after?: number } | undefined)?.retry_after ?? 0;
        return t("two_factor.error_locked", { time: lockEnd(seconds) });
      }
      case "BROWSER_SESSION_ONLY":
        return t("two_factor.error_browser");
      case "DEMO_TWO_FACTOR_OFF":
        return t("two_factor.error_demo");
      case "TWO_FACTOR_ON":
      case "TWO_FACTOR_OFF":
        return t("two_factor.error_changed");
      case "SETUP_NOT_STARTED":
        return t("two_factor.error_setup_over");
    }
    if (err.status === 429) return t("two_factor.error_too_many");
  }
  return formatApiError(err, t);
}

/** The text file with the recovery codes. It says whose they are, as people keep several. */
export function recoveryCodesText(codes: string[], account: string, t: TFunction): string {
  return [
    `Inkvoice: ${t("two_factor.recovery_codes")}`,
    account,
    formatDate(new Date().toISOString()),
    "",
    ...codes,
    "",
    t("two_factor.file_note"),
    "",
  ].join("\r\n");
}

export function downloadRecoveryCodes(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "inkvoice-recovery-codes.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
