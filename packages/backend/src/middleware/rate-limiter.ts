import { isIP } from "node:net";
import type { Context, Next } from "hono";
import { getEnv } from "../utils/env";
import { isLocalNetworkAddress } from "../utils/ssrf-protection";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

// Single in-process Map keyed by `${bucket}:${ip}`. Per the launch spec we
// commit to single-replica deployment; multi-replica would need Redis.
const attempts = new Map<string, RateLimitEntry>();

declare module "hono" {
  interface ContextVariableMap {
    /** Set by a route whose answer a failure limiter should ignore. */
    rateLimitNeutral?: boolean;
  }
}

// Cleanup expired entries every 5 minutes.
setInterval(
  () => {
    const now = Date.now();
    for (const [key, entry] of attempts) {
      if (entry.resetAt <= now) {
        attempts.delete(key);
      }
    }
  },
  5 * 60 * 1000,
);

type BunServerLike = { requestIP?: (req: Request) => { address: string } | null };

/** The address of the TCP peer, from the Bun server Hono gets as `c.env`.
 *  Null for an in-process `app.request()`, which has no socket. */
function socketAddress(c: Context): string | null {
  const env = c.env as (BunServerLike & { server?: BunServerLike }) | undefined;
  if (!env || typeof env !== "object") return null;
  const server = env.server ?? env;
  if (typeof server.requestIP !== "function") return null;
  try {
    return server.requestIP(c.req.raw)?.address || null;
  } catch {
    return null;
  }
}

function addressIn(header: string | undefined): string | null {
  const address = header?.trim();
  return address && isIP(address) ? address : null;
}

/** The hop the nearest proxy appended to X-Forwarded-For. Everything left of
 *  it arrived from the client and can say anything. */
function lastForwardedHop(header: string | undefined): string | null {
  return addressIn(header?.split(",").pop());
}

/**
 * The client address used for rate limits and device-session records. A
 * forwarding header is only believed when TRUST_PROXY says it was set by a
 * proxy, not by the client: by default, only on connections from a loopback
 * or private-network address, and then only the hop that proxy appended.
 * "unknown" only for in-process requests, which have no socket.
 */
export function clientIp(c: Context): string {
  const peer = socketAddress(c);
  const mode = getEnv().TRUST_PROXY;
  const fromLocalProxy = !!peer && isLocalNetworkAddress(peer);

  let client: string | null = null;
  if (mode === "cloudflare") {
    client = addressIn(c.req.header("cf-connecting-ip"));
  } else if (mode === "x-real-ip" && fromLocalProxy) {
    client = addressIn(c.req.header("x-real-ip"));
  } else if (mode === "true" || (mode === "private" && fromLocalProxy)) {
    client = lastForwardedHop(c.req.header("x-forwarded-for"));
  }
  return client ?? peer ?? "unknown";
}

/**
 * Counts failures per IP: increments on a 4xx or 5xx answer, resets on success.
 * `max` defaults to RATE_LIMIT_MAX_ATTEMPTS; the window is RATE_LIMIT_WINDOW.
 */
export function failureRateLimiter(bucket: string, max?: number) {
  return async (c: Context, next: Next) => {
    const env = getEnv();

    if (!env.RATE_LIMIT_ENABLED) {
      await next();
      return;
    }

    const ip = clientIp(c);
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const windowMs = env.RATE_LIMIT_WINDOW * 1000;

    const entry = attempts.get(key);

    if (entry) {
      if (entry.resetAt <= now) {
        attempts.delete(key);
      } else if (entry.count >= (max ?? env.RATE_LIMIT_MAX_ATTEMPTS)) {
        const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
        c.header("Retry-After", String(retryAfter));
        return c.json(
          {
            success: false,
            error: "Too many login attempts. Please try again later.",
            code: "RATE_LIMITED",
          },
          429,
        );
      }
    }

    await next();

    if (c.get("rateLimitNeutral")) return;

    // If login failed (non-2xx), increment counter; on success, clear.
    if (c.res.status >= 400) {
      const existing = attempts.get(key);
      if (existing && existing.resetAt > now) {
        existing.count++;
      } else {
        attempts.set(key, { count: 1, resetAt: now + windowMs });
      }
    } else {
      attempts.delete(key);
    }
  };
}

/** The password step of signing in, in a browser or on a device. */
export const rateLimiter = failureRateLimiter("login");

/**
 * The code step after it. Wide enough that somebody whose app codes are locked
 * can still get in with a recovery code; the lock per user does the rest.
 */
export const codeRateLimiter = failureRateLimiter("login-code", 20);

/**
 * Generic IP-based bucket limiter. Counts every request (regardless of
 * outcome) and rejects with 429 once `max` is exceeded within `windowSec`.
 *
 * Use for endpoints where any traffic — successful or not — should be
 * throttled (signup, password reset, OAuth start). Pre-flight rejection
 * means abusers can't even reach the route handler.
 *
 * @param bucket Stable name used as the cache key prefix. Buckets are
 *   isolated from each other.
 * @param max Maximum requests per IP within the window.
 * @param windowSec Window length in seconds.
 */
export function bucketRateLimiter(bucket: string, max: number, windowSec: number) {
  return async (c: Context, next: Next) => {
    const env = getEnv();
    if (!env.RATE_LIMIT_ENABLED) {
      await next();
      return;
    }

    const ip = clientIp(c);
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    const windowMs = windowSec * 1000;

    const entry = attempts.get(key);
    if (entry && entry.resetAt > now) {
      if (entry.count >= max) {
        const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
        c.header("Retry-After", String(retryAfter));
        return c.json(
          {
            success: false,
            error: "Too many requests. Please try again later.",
            code: "RATE_LIMITED",
          },
          429,
        );
      }
      entry.count++;
    } else {
      attempts.set(key, { count: 1, resetAt: now + windowMs });
    }

    await next();
  };
}

/** Test-only — clears all bucket counters. */
export function resetRateLimitsForTesting(): void {
  attempts.clear();
}
