import { SQLiteError } from "bun:sqlite";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";
import { type ErrorCode, HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";
import { requestLanguage } from "../utils/request-language";
import { captureException } from "../utils/sentry";

function zodClientSummary(issues: ZodError["issues"]): string {
  const parts = issues.slice(0, 4).map((issue) => {
    const path = issue.path.filter((p) => typeof p !== "number").join(".");
    const prefix = path ? `${path}: ` : "";
    return `${prefix}${issue.message}`;
  });
  return parts.join("; ");
}

/**
 * What to answer when the database refused a row because of another one: it
 * refers to an entry that is gone, is one that others still refer to, or has a
 * name or number that is taken. Null for every other error.
 */
function refusedByDatabase(err: Error, c: Context): { error: string; code: ErrorCode } | null {
  if (!(err instanceof SQLiteError)) return null;
  if (err.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return { error: "An entry with this name or number already exists.", code: "ALREADY_EXISTS" };
  }
  if (err.code !== "SQLITE_CONSTRAINT_FOREIGNKEY") return null;
  return c.req.method === "DELETE"
    ? {
        error: "This is still used somewhere else, so it can't be deleted.",
        code: "STILL_USED",
      }
    : {
        error: "Something this entry refers to no longer exists. Reload the page and try again.",
        code: "ENTRY_GONE",
      };
}

export function errorHandler(err: Error, c: Context) {
  if (err instanceof HttpError) {
    logger.warn({ status: err.status, message: err.message }, "[HttpError]");
    return c.json(
      {
        success: false,
        error: err.texts ? err.texts[requestLanguage(c)] : err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.errors ? { errors: err.errors } : {}),
        ...(err.data ? { data: err.data } : {}),
      },
      err.status as ContentfulStatusCode,
    );
  }

  if (err instanceof ZodError) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of err.issues) {
      const path = issue.path.map(String).join(".") || "_root";
      if (!fieldErrors[path]) fieldErrors[path] = [];
      fieldErrors[path].push(issue.message);
    }
    return c.json(
      {
        success: false,
        error: zodClientSummary(err.issues),
        code: "VALIDATION_FAILED",
        errors: fieldErrors,
      },
      400,
    );
  }

  if (err instanceof SyntaxError && err.message.includes("JSON")) {
    logger.warn({ message: err.message }, "[Invalid JSON]");
    return c.json(
      { success: false, error: "Invalid JSON in request body", code: "VALIDATION_FAILED" },
      400,
    );
  }

  logger.error({ err }, "[Error]");
  const tenant = c.get("tenant") as { id?: string } | undefined;
  captureException(err, {
    route: c.req.routePath || c.req.path,
    method: c.req.method,
    tenant_id: tenant?.id,
  });

  const refused = refusedByDatabase(err, c);
  if (refused) return c.json({ success: false, ...refused }, 409);

  return c.json({ success: false, error: "Internal server error", code: "INTERNAL_ERROR" }, 500);
}
