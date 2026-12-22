import { type Context, Hono, type MiddlewareHandler, type Next } from "hono";
import { z } from "zod";
import { authMiddleware, currentSessionVersion } from "../middleware/auth";
import { failureRateLimiter } from "../middleware/rate-limiter";
import { logActivity } from "../services/activity.service";
import { confirmPassword } from "../services/auth.service";
import {
  checkTwoFactorCode,
  disableTwoFactor,
  enableTwoFactor,
  replaceRecoveryCodes,
  startTwoFactorSetup,
  twoFactorEnabled,
  twoFactorStatus,
} from "../services/two-factor.service";
import { getEnv } from "../utils/env";
import { publicOrigin } from "../utils/public-origin";
import { startBrowserSession } from "../utils/session-cookie";
import { codeLocked, codeMetadata } from "./login-challenge";

// Mounted at /api/v1/auth/two-factor, before the global auth middleware, so
// that everyone can protect their own account, a read-only role included.
//
// A wrong password or code answers 403 here, not 401: the session is fine.
const twoFactor = new Hono();

/**
 * A token that leaked, or support looking at the account, must not be able to
 * change how somebody signs in.
 */
export const browserSessionOnly: MiddlewareHandler = async (c, next) => {
  if (c.get("apiToken") || c.get("deviceSession") || c.get("user").impersonator_id) {
    return c.json(
      {
        success: false,
        error: "Two-factor sign-in can only be managed after signing in to the web app",
        code: "BROWSER_SESSION_ONLY",
      },
      403,
    );
  }
  await next();
};

twoFactor.use("*", authMiddleware, browserSessionOnly);

twoFactor.use("*", async (c: Context, next: Next) => {
  // Every visitor of a demo shares one account.
  if (getEnv().DEMO_MODE && c.req.method !== "GET") {
    return c.json(
      {
        success: false,
        error: "Two-factor sign-in can't be changed in the demo",
        code: "DEMO_TWO_FACTOR_OFF",
      },
      403,
    );
  }
  await next();
});

const ALREADY_ON = {
  success: false,
  error: "Two-factor sign-in is already on",
  code: "TWO_FACTOR_ON",
} as const;

const NOT_ON = {
  success: false,
  error: "Two-factor sign-in is not on",
  code: "TWO_FACTOR_OFF",
} as const;

const WRONG_PASSWORD = {
  success: false,
  error: "This password is not right",
  code: "WRONG_PASSWORD",
} as const;

const INVALID_CODE = {
  success: false,
  error: "This code is not right",
  code: "INVALID_CODE",
} as const;

const passwordSchema = z.object({ password: z.string().min(1, "Password is required") });
const codeSchema = z.object({ code: z.string().min(1, "Code is required").max(100) });
const passwordAndCodeSchema = passwordSchema.extend(codeSchema.shape);

const passwordLimit = failureRateLimiter("two-factor-password");
const setupCodeLimit = failureRateLimiter("two-factor-setup", 20);

function log(c: Context, action: string, metadata?: Record<string, unknown>): void {
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user").username,
    action,
    resource_type: "user",
    resource_id: c.get("userId"),
    metadata,
  });
}

twoFactor.get("/", (c) => c.json({ success: true, data: twoFactorStatus(c.get("userId")) }));

// A new key for the authenticator app. It counts once a code from the app
// confirmed it; asking again before that gives another one.
twoFactor.post("/setup", passwordLimit, async (c) => {
  const { password } = passwordSchema.parse(await c.req.json());
  const userId = c.get("userId");
  if (!(await confirmPassword(userId, password))) return c.json(WRONG_PASSWORD, 403);
  const origin = publicOrigin(c);
  const setup = startTwoFactorSetup(
    { id: userId, username: c.get("user").username },
    origin && new URL(origin).host,
  );
  if (!setup) return c.json(ALREADY_ON, 409);
  return c.json({ success: true, data: setup });
});

twoFactor.post("/enable", setupCodeLimit, async (c) => {
  const { code } = codeSchema.parse(await c.req.json());
  const session = c.get("user");
  const result = enableTwoFactor(session.sub, code);
  if (!result.ok) {
    if (result.reason === "already_on") return c.json(ALREADY_ON, 409);
    if (result.reason === "wrong") return c.json(INVALID_CODE, 403);
    return c.json(
      {
        success: false,
        error: "Start the setup again to get a new key",
        code: "SETUP_NOT_STARTED",
      },
      409,
    );
  }
  log(c, "two_factor_enabled");

  // Every session ended, this one included, so this browser gets a new one.
  const token = await startBrowserSession(c, {
    sub: session.sub,
    username: session.username,
    is_admin: session.is_admin,
    tenant_id: session.tenant_id,
    sv: currentSessionVersion(session.sub),
  });
  return c.json({
    success: true,
    data: { recovery_codes: result.recoveryCodes, session_token: token },
  });
});

/** The password and a code. Returns the refusal, or how the code was checked. */
async function confirmBoth(c: Context) {
  const { password, code } = passwordAndCodeSchema.parse(await c.req.json());
  const userId = c.get("userId");
  if (!(await confirmPassword(userId, password))) {
    return { refused: c.json(WRONG_PASSWORD, 403) };
  }
  if (!twoFactorEnabled(userId)) return { refused: c.json(NOT_ON, 409) };
  const check = checkTwoFactorCode(userId, code);
  if (check.ok) return { check };
  return {
    refused:
      check.reason === "locked" ? codeLocked(c, check.retryAfter) : c.json(INVALID_CODE, 403),
  };
}

twoFactor.post("/recovery-codes", passwordLimit, async (c) => {
  const { refused, check } = await confirmBoth(c);
  if (refused) return refused;
  const recoveryCodes = replaceRecoveryCodes(c.get("userId"));
  log(c, "two_factor_recovery_codes", { two_factor: check.method });
  return c.json({ success: true, data: { recovery_codes: recoveryCodes } });
});

twoFactor.post("/disable", passwordLimit, async (c) => {
  const { refused, check } = await confirmBoth(c);
  if (refused) return refused;
  disableTwoFactor(c.get("userId"));
  log(c, "two_factor_disabled", codeMetadata(check));
  return c.json({ success: true });
});

export { twoFactor };
