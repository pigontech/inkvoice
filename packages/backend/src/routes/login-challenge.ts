import type { Context } from "hono";
import { z } from "zod";
import type { ChallengeAnswer, CodeCheck, LoginChallenge } from "../services/two-factor.service";

// What both password sign-ins (browser and device) say about the second step.

export const challengeAnswerSchema = z.object({
  challenge: z.string().min(1).max(200),
  code: z.string().min(1, "Code is required").max(100),
});

/**
 * The password was right, and nothing is given away yet but the challenge. A
 * 403, because released versions of the mobile app show the server's text for
 * it, while a 401 reads as a wrong password there.
 */
export function twoFactorRequired(c: Context, challenge: LoginChallenge) {
  // Not a failed attempt, and not a finished sign-in that clears the count.
  c.set("rateLimitNeutral", true);
  return c.json(
    {
      success: false,
      error:
        "This account needs a code from your authenticator app. Update the Inkvoice app to enter it.",
      code: "TWO_FACTOR_REQUIRED",
      data: challenge,
    },
    403,
  );
}

export function codeLocked(c: Context, retryAfter: number) {
  c.header("Retry-After", String(retryAfter));
  return c.json(
    {
      success: false,
      error:
        "Too many wrong codes. Wait before you try an app code again, or use a recovery code now.",
      code: "CODE_LOCKED",
      data: { retry_after: retryAfter },
    },
    429,
  );
}

export function challengeRefused(c: Context, answer: Extract<ChallengeAnswer, { ok: false }>) {
  if (answer.reason === "locked") return codeLocked(c, answer.retryAfter);
  if (answer.reason === "expired") {
    return c.json(
      {
        success: false,
        error: "This sign-in took too long or was ended. Enter your password again.",
        code: "CHALLENGE_EXPIRED",
      },
      410,
    );
  }
  return c.json({ success: false, error: "This code is not right", code: "INVALID_CODE" }, 401);
}

/** For the activity log: which kind of code it was. */
export function codeMetadata(check: Extract<CodeCheck, { ok: true }>) {
  return check.method === "recovery_code"
    ? { two_factor: check.method, recovery_codes_left: check.codesLeft }
    : { two_factor: check.method };
}

/** For the client, which warns when few recovery codes are left. */
export function codesLeft(check: Extract<CodeCheck, { ok: true }>) {
  return check.method === "recovery_code" ? { recovery_codes_left: check.codesLeft } : {};
}
