import type { Context } from "hono";
import { getSetting } from "../services/settings.service";
import { getEnv } from "./env";
import { logger } from "./logger";

/** The origin of an http(s) URL, or "" for anything else. */
function toOrigin(raw: string | null | undefined): string {
  if (!raw?.trim()) return "";
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : "";
  } catch {
    return "";
  }
}

/**
 * The public address the operator configured: PUBLIC_BASE_URL, else the
 * "Public URL" setting. "" when neither is set to an http(s) URL.
 */
export function configuredPublicOrigin(): string {
  return toOrigin(getEnv().PUBLIC_BASE_URL) || toOrigin(getSetting("public_url"));
}

let warnedUnconfigured = false;

/**
 * The origin for links that leave this server: e-mailed invoice, quote and
 * portal links and payment return URLs. A token rides on those links, so the
 * host must not be whatever the request claims.
 *
 * The configured address always wins. Without one, the browser's Origin is
 * used only when it names the host the request was sent to (or is listed in
 * ALLOWED_ORIGINS). Behind a reverse proxy that routes by host, a forged
 * Origin therefore cannot point a link elsewhere. Returns "" when there is
 * nothing trustworthy; callers leave the link out or refuse.
 */
export function publicOrigin(c?: Context): string {
  const configured = configuredPublicOrigin();
  if (configured) return configured;

  if (!warnedUnconfigured) {
    warnedUnconfigured = true;
    logger.warn(
      "PUBLIC_BASE_URL is not set: e-mailed and payment links follow the browser's address. Set PUBLIC_BASE_URL (or Settings > Public URL) to your public https address.",
    );
  }
  if (!c) return "";

  const origin = toOrigin(c.req.header("origin"));
  if (!origin) return "";
  const host = c.req.header("host")?.trim().toLowerCase();
  if (host && new URL(origin).host === host) return origin;
  return getEnv().ALLOWED_ORIGINS.includes(origin) ? origin : "";
}
