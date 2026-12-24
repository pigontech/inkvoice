// Sentry wiring is opt-in via SENTRY_DSN. When the env var is unset (default
// in OSS / dev), every function here is a cheap no-op so we don't import the
// SDK or pay any runtime cost.

import type { ErrorEvent } from "@sentry/bun";
import { logger } from "./logger";

let initialised = false;
let sentryModule: typeof import("@sentry/bun") | null = null;

const REDACTED = "[redacted]";

/**
 * The fields whose values an error report may hold. Of any other field it has
 * the name only, so a new field can't leak what a list of private ones forgot.
 */
const SAFE_FIELDS = new Set([
  "currency",
  "format",
  "kind",
  "language",
  "limit",
  "locale",
  "method",
  "page",
  "status",
  "status_code",
  "type",
]);

/** A value of a safe field, as long as it looks like one: a number or one short word. */
const isPlain = (value: unknown) =>
  typeof value === "number" || (typeof value === "string" && /^[\w./-]{1,32}$/.test(value));

function scrub(value: unknown, field = "", depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "object" && depth < 6) {
    if (Array.isArray(value)) return value.slice(0, 20).map((v) => scrub(v, field, depth + 1));
    return Object.fromEntries(
      Object.entries(value).map(([name, v]) => [name, scrub(v, name.toLowerCase(), depth + 1)]),
    );
  }
  // Where a request went, without the path: the address of a Slack webhook is a secret.
  if (field === "url") return originOf(value);
  return SAFE_FIELDS.has(field) && isPlain(value) ? value : REDACTED;
}

/** The fields of a request body that arrived as text. */
function scrubBody(data: unknown): unknown {
  if (typeof data !== "string") return scrub(data);
  try {
    return scrub(JSON.parse(data));
  } catch {
    return REDACTED;
  }
}

function originOf(url: unknown): string {
  try {
    return new URL(String(url)).origin;
  } catch {
    return REDACTED;
  }
}

/**
 * An id or a token in a path, but not a long word such as "outgoing-webhooks"
 * nor the host. A link from the customer portal has a dot: "<id>.<signature>".
 */
const ID = /(?<=^\/|[^/]\/)(?:(?=[\w.-]*[\dA-Z_])[\w.-]{16,}|[\w.-]{32,})(?=\/|$)/g;

/** An address without its query and its ids: the id in a customer's link opens the document. */
const withoutIds = (address: string) => address.replace(/[?#].*$/, "").replace(ID, ":id");

/** The names in a query string, which Sentry may hold as text, pairs or an object. */
function queryFields(query: NonNullable<ErrorEvent["request"]>["query_string"]): string {
  return [...new URLSearchParams(query as string).keys()].join("&");
}

/**
 * What an error report may leave the server with: the error, the route, the
 * names of the fields that were sent and a few harmless values. Not what
 * somebody typed, whom it is about, their address or a link's token.
 */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const { request, user } = event;
  if (request) {
    const agent = request.headers?.["user-agent"] ?? request.headers?.["User-Agent"];
    event.request = {
      method: request.method,
      url: request.url && withoutIds(request.url),
      query_string: request.query_string && queryFields(request.query_string),
      data: request.data && scrubBody(request.data),
      headers: agent ? { "user-agent": agent } : undefined,
    };
  }
  if (event.transaction) event.transaction = withoutIds(event.transaction);
  // A log line can quote anything, so only what kind of step it was stays.
  event.breadcrumbs = event.breadcrumbs?.map(({ message: _, data, ...step }) => ({
    ...step,
    data: data && (scrub(data) as Record<string, unknown>),
  }));
  event.user = user?.id ? { id: user.id } : undefined;
  return event;
}

export async function initSentry(): Promise<void> {
  if (initialised) return;
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return; // No-op when unconfigured.

  try {
    sentryModule = await import("@sentry/bun");
    sentryModule.init({
      dsn,
      environment: process.env.NODE_ENV || "development",
      release: process.env.SENTRY_RELEASE || undefined,
      // Sample-rate kept conservative; bump after launch when traffic profile is known.
      tracesSampleRate: 0,
      beforeSend: scrubEvent,
    });
    initialised = true;
    logger.info({ release: process.env.SENTRY_RELEASE }, "Sentry initialised");
  } catch (err) {
    logger.warn({ err }, "Sentry init failed; continuing without error reporting");
  }
}

export function captureException(err: unknown, tags?: Record<string, string | undefined>): void {
  if (!sentryModule) return;
  if (tags) {
    sentryModule.withScope((scope) => {
      for (const [k, v] of Object.entries(tags)) {
        if (v !== undefined) scope.setTag(k, v);
      }
      sentryModule!.captureException(err);
    });
  } else {
    sentryModule.captureException(err);
  }
}

/** Wrap a function so any sync/async throw goes to Sentry, then re-throws. */
export function withSentry<T extends (...args: any[]) => unknown>(
  fn: T,
  tags?: Record<string, string>,
): T {
  return (async (...args: any[]) => {
    try {
      return await (fn as any)(...args);
    } catch (err) {
      captureException(err, tags);
      throw err;
    }
  }) as unknown as T;
}

export async function flushSentry(timeoutMs = 2000): Promise<boolean> {
  if (!sentryModule) return true;
  return sentryModule.flush(timeoutMs);
}
