import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

const MB = 1024 * 1024;

/** The largest database a restore takes. */
export const MAX_RESTORE_BYTES = 500 * MB;

// bodyLimit counts the bytes as they are read, so a chunked body without
// Content-Length is capped too, not just one that declares its size.
function limit(maxSize: number): MiddlewareHandler {
  return bodyLimit({
    maxSize,
    onError: (c: Context) => c.json({ success: false, error: "Request too large" }, 413),
  });
}

/**
 * The limit of a route that takes one file: the file's own limit and 1 MB for
 * the multipart framing around it. The route checks the size of the file.
 */
export function uploadLimit(maxFileBytes: number): MiddlewareHandler {
  return limit(maxFileBytes + MB);
}

/** The largest body any route takes, for the server's own limit in front of the app. */
export const MAX_BODY_BYTES = MAX_RESTORE_BYTES + MB;

// Routes with a larger limit of their own, set by the route itself behind its
// permission check: a body without Content-Length is held in memory while it
// is counted, and a stranger should not get to fill that. A route listed here
// that sets none has no limit at all; content-safety.test.ts tries each one.
const OWN_LIMIT = [
  /^\/api\/v1\/export\/restore$/,
  /^\/api\/v1\/expenses\/[^/]+\/receipt$/,
  /^\/api\/v1\/invoices\/[^/]+\/attachments$/,
  /^\/api\/v1\/invoices\/import\/backup(\/preview)?$/,
];

const defaultLimit = limit(10 * MB);

/** 10 MB for every request, except for the uploads that bring their own limit. */
export const defaultBodyLimit: MiddlewareHandler = (c, next) => {
  if (c.req.method === "POST" && OWN_LIMIT.some((path) => path.test(c.req.path))) return next();
  return defaultLimit(c, next);
};
