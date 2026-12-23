import crypto from "node:crypto";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";
import { z } from "zod";
import { getDb } from "../database/connection";
import { authMiddleware, bumpSessionVersion, currentSessionVersion } from "../middleware/auth";
import { bucketRateLimiter, codeRateLimiter, rateLimiter } from "../middleware/rate-limiter";
import { logActivity } from "../services/activity.service";
import { revokeAllTokens } from "../services/api-token.service";
import { getCurrentUser, setUserLanguage, verifyCredentials } from "../services/auth.service";
import { revokeAllDeviceSessions } from "../services/device-session.service";
import { isEmailConfigured, sendEmail } from "../services/email.service";
import { accountEmailLanguage, passwordResetEmail } from "../services/email-templates";
import { getSystemMailSender } from "../services/system-mail";
import { answerLoginChallenge, createLoginChallenge } from "../services/two-factor.service";
import { UI_LANGUAGES } from "../types/user";
import { getEnv } from "../utils/env";
import { HttpError } from "../utils/http-error";
import { type JWTPayload, verifyToken } from "../utils/jwt";
import { hashPassword } from "../utils/password";
import { startBrowserSession } from "../utils/session-cookie";
import {
  challengeAnswerSchema,
  challengeRefused,
  codeMetadata,
  codesLeft,
  twoFactorRequired,
} from "./login-challenge";

// Extension point: a deployment can override how password-reset links are
// built (e.g. per-tenant subdomains). Returning null falls back to the
// default PUBLIC_BASE_URL-based link.
type ResetUrlBuilder = (c: Context, token: string) => string | null;

let resetUrlBuilder: ResetUrlBuilder | null = null;

export function setResetUrlBuilder(fn: ResetUrlBuilder | null): void {
  resetUrlBuilder = fn;
}

/**
 * Whether a forgotten password can be reset by email here: a reset email can
 * go out, and its link has an address to point at. The sign-in page offers
 * "Forgot password?" only then.
 */
export async function passwordResetAvailable(): Promise<boolean> {
  const linkBase = resetUrlBuilder !== null || !!(process.env.PUBLIC_BASE_URL || "").trim();
  if (!linkBase) return false;
  if (getSystemMailSender()) return true;
  try {
    return await isEmailConfigured();
  } catch {
    // No settings to read (a shared sign-in host): no reset by email.
    return false;
  }
}

const auth = new Hono();

const loginSchema = z.object({
  username: z.string().min(1, "Username is required"),
  password: z.string().min(1, "Password is required"),
});

auth.post("/login", rateLimiter, async (c) => {
  const body = await c.req.json();
  const parsed = loginSchema.parse(body);

  const user = await verifyCredentials(parsed.username, parsed.password);
  if (!user) {
    return c.json(
      { success: false, error: "Invalid credentials", code: "INVALID_CREDENTIALS" },
      401,
    );
  }
  const challenge = createLoginChallenge(user);
  if (challenge) return twoFactorRequired(c, challenge);

  return c.json({ success: true, data: await signInBrowser(c, user.id, user.session_version) });
});

// The second step, for a user with two-factor on.
auth.post("/login/verify", codeRateLimiter, async (c) => {
  const { challenge, code } = challengeAnswerSchema.parse(await c.req.json());
  const answer = answerLoginChallenge(challenge, code);
  if (!answer.ok) return challengeRefused(c, answer);

  const data = await signInBrowser(
    c,
    answer.userId,
    currentSessionVersion(answer.userId),
    codeMetadata(answer.check),
  );
  return c.json({ success: true, data: { ...data, ...codesLeft(answer.check) } });
});

async function signInBrowser(
  c: Context,
  userId: string,
  sessionVersion: number | undefined,
  metadata?: Record<string, unknown>,
) {
  // The same shape as GET /auth/me, so the app knows what to offer from the
  // first screen on.
  const user = getCurrentUser(userId);
  if (!user) throw new HttpError(401, "Invalid credentials");

  // A multi-tenant deployment's middleware sets c.get("tenant"). Bind the
  // issued token to that tenant so it can't be replayed against another
  // subdomain.
  const tenant = c.get("tenant") as { id: string } | undefined;
  const token = await startBrowserSession(c, {
    sub: user.id,
    username: user.username,
    is_admin: user.is_admin,
    tenant_id: tenant?.id,
    sv: sessionVersion ?? 0,
  });

  logActivity({
    user_id: user.id,
    user_name: user.username,
    action: "login",
    resource_type: "user",
    resource_id: user.id,
    metadata,
  });
  return { token, user };
}

auth.post("/logout", async (c) => {
  await endPresentedSession(c);
  deleteCookie(c, "session", { path: "/" });
  return c.json({ success: true });
});

/**
 * Deleting the cookie alone leaves a copy of the JWT (the login response also
 * returns it) valid until it expires. Bump the user's session version so it,
 * and every other browser session of that account, stops working. Only a
 * current, non-impersonation token of this tenant can do that, so an old or
 * foreign token cannot be used to sign someone out.
 */
async function endPresentedSession(c: Context): Promise<void> {
  const header = c.req.header("Authorization");
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const token = bearer && !bearer.startsWith("ink_") ? bearer : getCookie(c, "session");
  if (!token) return;
  let payload: JWTPayload;
  try {
    payload = await verifyToken(token);
  } catch {
    return;
  }
  if (payload.sv === undefined || payload.impersonator_id) return;
  const tenant = c.get("tenant") as { id: string } | undefined;
  if (tenant && payload.tenant_id !== tenant.id) return;
  if (currentSessionVersion(payload.sub) !== payload.sv) return;
  bumpSessionVersion(payload.sub);
}

/** Reset tokens are stored as their SHA-256, so a database copy holds no
 *  working reset links. */
function hashResetToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/** How long an invitation link works: a week, where a reset link lasts an hour. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A link that lets a user choose a password, working for `ttlMs`: the reset
 * link, and the link in an invitation. Only the token's hash is stored.
 */
export function setPasswordLink(c: Context, userId: string, ttlMs: number): string {
  const token = crypto.randomBytes(32).toString("hex");
  getDb().run("INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES (?, ?, ?)", [
    hashResetToken(token),
    userId,
    new Date(Date.now() + ttlMs).toISOString(),
  ]);
  // Deliberately no request-origin fallback: deriving the link base from
  // the Host header would enable reset-link poisoning.
  const base = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  return resetUrlBuilder?.(c, token) ?? `${base}/reset-password?token=${token}`;
}

// Forgot-password: ALWAYS returns 202 to avoid leaking whether an email is
// registered. Rate-limited per IP. The token is opaque (32 bytes hex) and
// is stored only in the tenant DB; no copy in logs or response.
const forgotSchema = z.object({ email: z.string().email() });

auth.post("/forgot-password", bucketRateLimiter("forgot-password", 3, 3600), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = forgotSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ success: true }, 202); // don't reveal validation issues either
  }

  const db = getDb();
  const user = db
    .query("SELECT id, email, username FROM users WHERE email = ? AND is_active = 1")
    .get(parsed.data.email) as { id: string; email: string; username: string } | null;

  if (user?.email) {
    const resetUrl = setPasswordLink(c, user.id, 60 * 60 * 1000);

    const locale = accountEmailLanguage();
    const sendMail = getSystemMailSender();
    if (sendMail) {
      // A registered platform sender (e.g. a hosted deployment) owns delivery.
      await sendMail({
        to: user.email,
        template: "password-reset",
        locale,
        vars: { email: user.email, resetUrl },
      });
    } else {
      // Standalone install: deliver through the configured SMTP server. When
      // SMTP isn't configured this fails quietly — still 202, never leaking
      // whether the address exists.
      await sendEmail({
        to: user.email,
        ...passwordResetEmail({ email: user.email, reset_url: resetUrl, locale }),
      });
    }
  }

  return c.json(
    { success: true, data: { message: "If this email is registered, a reset link was sent." } },
    202,
  );
});

const resetSchema = z.object({
  token: z.string().min(32),
  password: z.string().min(12, "Password must be at least 12 characters"),
});

auth.post("/reset-password", bucketRateLimiter("reset-password", 10, 3600), async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = resetSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { success: false, error: "Validation failed", details: parsed.error.flatten() },
      400,
    );
  }

  const db = getDb();
  const tokenHash = hashResetToken(parsed.data.token);
  const row = db
    .query("SELECT user_id, expires_at, consumed_at FROM password_reset_tokens WHERE token = ?")
    .get(tokenHash) as {
    user_id: string;
    expires_at: string;
    consumed_at: string | null;
  } | null;

  if (!row || row.consumed_at) {
    return c.json({ success: false, error: "Invalid or already-used token" }, 410);
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    return c.json({ success: false, error: "Token expired" }, 410);
  }

  const newHash = await hashPassword(parsed.data.password);
  db.transaction(() => {
    db.run("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?", [
      newHash,
      row.user_id,
    ]);
    db.run("UPDATE password_reset_tokens SET consumed_at = datetime('now') WHERE token = ?", [
      tokenHash,
    ]);
    // Invalidate any other outstanding reset tokens for this user.
    db.run(
      "UPDATE password_reset_tokens SET consumed_at = datetime('now') WHERE user_id = ? AND consumed_at IS NULL",
      [row.user_id],
    );
    // A reset usually means the old password was lost or leaked: end every
    // browser session, sign out every phone and revoke every API token that
    // whoever had it could have created.
    bumpSessionVersion(row.user_id);
    revokeAllDeviceSessions(row.user_id, "password_reset");
    revokeAllTokens(row.user_id);
    // Two-factor stays on, and so does a lock after wrong codes: an email
    // account alone must not get past it. A recovery code works during a lock.
  })();

  logActivity({
    user_id: row.user_id,
    user_name: "",
    action: "password_reset",
    resource_type: "user",
    resource_id: row.user_id,
  });

  return c.json({ success: true });
});

auth.get("/me", authMiddleware, async (c) => {
  const userId = c.get("userId");
  const user = getCurrentUser(userId);
  if (!user) {
    return c.json({ success: false, error: "User not found" }, 404);
  }
  // Surface impersonation state so the SPA can render the banner.
  const payload = c.get("user") as
    | { impersonator_id?: string; impersonation_reason?: string }
    | undefined;
  const impersonation = payload?.impersonator_id
    ? { impersonator_id: payload.impersonator_id, reason: payload.impersonation_reason ?? null }
    : null;
  return c.json({ success: true, data: { ...user, impersonation } });
});

const ownAccountSchema = z.object({ language: z.enum(UI_LANGUAGES).nullable() });

// What users change about their own account, whatever their role.
auth.put("/me", authMiddleware, async (c) => {
  // These routes come before the scope check, and no integration needs this one.
  if (c.get("apiToken")) {
    return c.json({ success: false, error: "API tokens can't change the account" }, 403);
  }
  const { language } = ownAccountSchema.parse(await c.req.json());
  const userId = c.get("userId");
  // Every visitor of a demo shares one account, and support looking into
  // someone's account must leave it as it is: there the pick stays in the browser.
  if (!getEnv().DEMO_MODE && !c.get("user")?.impersonator_id) setUserLanguage(userId, language);
  return c.json({ success: true, data: getCurrentUser(userId) });
});

export { auth };
