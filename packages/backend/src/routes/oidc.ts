import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { currentSessionVersion } from "../middleware/auth";
import { bucketRateLimiter } from "../middleware/rate-limiter";
import { logActivity } from "../services/activity.service";
import {
  buildOidcAuthorizationUrl,
  discoverOidc,
  exchangeOidcCode,
  type OidcDiscoveryDocument,
  OidcLoginError,
  type OidcResolution,
  type OidcUserInfo,
  resolveOrProvisionUser,
  type OidcErrorCode as ServiceOidcErrorCode,
} from "../services/oidc.service";
import { getEnv } from "../utils/env";
import { signToken } from "../utils/jwt";
import { logger } from "../utils/logger";
import { STATE_TTL_SECONDS, signOidcState, verifyOidcState } from "../utils/oidc-state";
import { configuredPublicOrigin } from "../utils/public-origin";

const STATE_COOKIE = "oidc_state";

type OidcErrorCode = ServiceOidcErrorCode | "invalid_state" | "misconfigured";

function errorRedirect(c: Context, code: OidcErrorCode) {
  return c.redirect(`/login?oidc_error=${code}`);
}

function redirectUri(c: Context): string {
  // A top-level navigation sends no Origin header, so the request URL is the
  // fallback; the provider still only accepts a registered redirect URI.
  const origin = configuredPublicOrigin() || new URL(c.req.url).origin;
  return `${origin}/api/v1/auth/oidc/callback`;
}

const oidcRoutes = new Hono();

oidcRoutes.get("/start", bucketRateLimiter("oidc-start", 10, 300), async (c) => {
  const env = getEnv();
  if (!env.OIDC_ENABLED) {
    return c.json({ success: false, error: "Not found" }, 404);
  }
  let doc: OidcDiscoveryDocument;
  try {
    doc = await discoverOidc();
  } catch (err) {
    logger.error({ err }, "OIDC discovery failed");
    return c.json({ success: false, error: "OIDC is not configured correctly" }, 503);
  }
  const start = buildOidcAuthorizationUrl(doc, redirectUri(c));
  const token = signOidcState({
    state: start.state,
    codeVerifier: start.codeVerifier,
    nonce: start.nonce,
  });
  setCookie(c, STATE_COOKIE, token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: "Lax",
    maxAge: STATE_TTL_SECONDS,
    path: "/",
  });
  return c.redirect(start.url);
});

oidcRoutes.get("/callback", async (c) => {
  const env = getEnv();
  const code = c.req.query("code") || "";
  const state = c.req.query("state") || "";
  const claims = verifyOidcState(getCookie(c, STATE_COOKIE) ?? "");
  // Single-use: the state cookie never survives a callback attempt.
  deleteCookie(c, STATE_COOKIE, { path: "/" });

  if (!env.OIDC_ENABLED || !code || !claims || claims.state !== state) {
    return errorRedirect(c, "invalid_state");
  }

  let doc: OidcDiscoveryDocument;
  try {
    doc = await discoverOidc();
  } catch (err) {
    logger.error({ err }, "OIDC discovery failed");
    return errorRedirect(c, "misconfigured");
  }

  let userInfo: OidcUserInfo;
  try {
    userInfo = await exchangeOidcCode(doc, code, claims.codeVerifier, claims.nonce, redirectUri(c));
  } catch (err) {
    if (err instanceof OidcLoginError) {
      return errorRedirect(c, err.code);
    }
    logger.error({ err }, "OIDC token exchange failed");
    return errorRedirect(c, "auth_failed");
  }

  let resolution: OidcResolution;
  try {
    resolution = await resolveOrProvisionUser(env.OIDC_ISSUER_URL, userInfo);
  } catch (err) {
    if (err instanceof OidcLoginError) {
      return errorRedirect(c, err.code);
    }
    logger.error({ err }, "OIDC provisioning failed");
    return errorRedirect(c, "auth_failed");
  }

  const jwt = await signToken({
    sub: resolution.userId,
    username: resolution.username,
    is_admin: resolution.isAdmin,
    sv: currentSessionVersion(resolution.userId),
  });
  setCookie(c, "session", jwt, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: "Strict",
    maxAge: env.SESSION_TTL,
    path: "/",
  });
  logActivity({
    user_id: resolution.userId,
    user_name: resolution.username,
    action: "login",
    resource_type: "user",
    resource_id: resolution.userId,
  });
  return c.redirect("/");
});

export { oidcRoutes };
