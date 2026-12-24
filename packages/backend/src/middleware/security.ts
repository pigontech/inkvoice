import type { Context, Next } from "hono";
import { isCardFeeOn } from "../services/card-fee.service";
import { getEnv } from "../utils/env";

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self';";

/** The same with what Stripe's card form needs: https://docs.stripe.com/security/guide#content-security-policy */
const STRIPE_JS = "https://js.stripe.com https://*.js.stripe.com";
const CARD_FORM_CSP = `${CSP.replace("script-src 'self'", `script-src 'self' ${STRIPE_JS}`)} connect-src 'self' https://api.stripe.com; frame-src 'self' ${STRIPE_JS} https://hooks.stripe.com;`;

export async function securityHeaders(c: Context, next: Next) {
  const env = getEnv();

  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  c.header("Content-Security-Policy", CSP);

  if (env.ENABLE_HSTS) {
    c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  await next();

  // Where customers pay with a card fee, Stripe's card form is on our own page.
  if (/^\/public\/invoice\/[^/]+\/?$/.test(c.req.path) && isCardFeeOn()) {
    c.header("Content-Security-Policy", CARD_FORM_CSP);
  }
}
