import type { Context, MiddlewareHandler, Next } from "hono";
import { getBackendPlugin } from "../plugins/registry";

// Resources an API token can be scoped to. These are the integration-relevant
// REST surfaces; anything not listed here (settings, users, dashboard, …) is
// off-limits to a *scoped* token. The first path segment after /api/v1/ is
// matched against these keys.
//
// A plugin's own routes (/api/v1/plugins/<id>/...) form one more resource per
// registered plugin, written "plugins:<id>", so a token can be limited to
// e.g. "plugins:time-tracker:write".
export const API_SCOPE_RESOURCES = [
  "invoices",
  "customers",
  "quotes",
  "products",
  "expenses",
] as const;

export const API_SCOPE_ACTIONS = ["read", "write"] as const;

export type ApiScopeResource = (typeof API_SCOPE_RESOURCES)[number];
export type ApiScopeAction = (typeof API_SCOPE_ACTIONS)[number];

const RESOURCE_SET = new Set<string>(API_SCOPE_RESOURCES);
const ACTION_SET = new Set<string>(API_SCOPE_ACTIONS);

const PLUGIN_SCOPE_PREFIX = "plugins:";

function actionForMethod(method: string): ApiScopeAction {
  return method === "GET" || method === "HEAD" ? "read" : "write";
}

/** The scope resource naming a plugin's own routes. */
export function pluginScopeResource(pluginId: string): string {
  return `${PLUGIN_SCOPE_PREFIX}${pluginId}`;
}

/** Whether a "resource:action" string is a grant this install understands. */
export function isValidApiScope(scope: string): boolean {
  const cut = scope.lastIndexOf(":");
  if (cut <= 0) return false;
  const resource = scope.slice(0, cut);
  if (!ACTION_SET.has(scope.slice(cut + 1))) return false;
  if (RESOURCE_SET.has(resource)) return true;
  return (
    resource.startsWith(PLUGIN_SCOPE_PREFIX) &&
    !!getBackendPlugin(resource.slice(PLUGIN_SCOPE_PREFIX.length))
  );
}

// A write grant implies read on the same resource.
function grants(scopes: string[], resource: string, action: ApiScopeAction): boolean {
  return (
    scopes.includes(`${resource}:${action}`) ||
    (action === "read" && scopes.includes(`${resource}:write`))
  );
}

/** The scope resource a request path belongs to, or null when scoped tokens
 *  have no business there. */
function resourceForPath(path: string): string | null {
  // Path shape is /api/v1/<resource>/...
  const segments = path.split("/");
  const resource = segments[3];
  if (RESOURCE_SET.has(resource)) return resource;
  // Their schedules hold nothing but expenses.
  if (resource === "recurring-expenses") return "expenses";
  if (resource !== "plugins") return null;
  // /api/v1/plugins/<id>/<something>: a plugin's own routes. The management
  // routes (/plugins, /plugins/catalog/..., PUT /plugins/<id>) stay closed:
  // "catalog" is a reserved id, and a path that ends at the id is the toggle.
  const pluginId = segments[4];
  if (!pluginId || !segments[5] || !getBackendPlugin(pluginId)) return null;
  return pluginScopeResource(pluginId);
}

/**
 * Enforces API-token scopes. A no-op for session (cookie/JWT) auth — it only
 * acts when the request was authenticated with an API token. A token with an
 * empty scope list is a full-access token and behaves as its owner; a token
 * with scopes may only touch the resources/actions it was granted.
 */
export async function apiTokenScopeMiddleware(c: Context, next: Next) {
  const apiToken = c.get("apiToken");
  if (!apiToken || apiToken.scopes.length === 0) {
    return next();
  }

  // The MCP endpoint holds no data itself: each tool is a REST call that
  // passes back through this middleware, so the token's scopes apply there.
  if (c.req.path === "/api/v1/mcp") return next();

  const resource = resourceForPath(c.req.path);
  if (!resource) {
    return c.json({ success: false, error: "API token is not permitted for this resource" }, 403);
  }

  const action = actionForMethod(c.req.method);
  if (!grants(apiToken.scopes, resource, action)) {
    return c.json(
      { success: false, error: `API token is missing the '${resource}:${action}' scope` },
      403,
    );
  }

  return next();
}

/** Whether the request's API token has this scope. True for a person who is
 *  signed in and for a full-access token, which have no scopes to lack. */
export function scopeAllows(
  c: Context,
  resource: ApiScopeResource,
  action: ApiScopeAction,
): boolean {
  const apiToken = c.get("apiToken");
  return !apiToken || apiToken.scopes.length === 0 || grants(apiToken.scopes, resource, action);
}

/**
 * Route guard for a route that reaches into a second resource, such as making
 * an invoice of a quote, or of the time a plugin tracked. The path only proves
 * the scope of the first one, so the route names what it needs on top. Like the
 * middleware above, it only acts on scoped API tokens.
 */
export function requireApiScope(
  resource: ApiScopeResource,
  action: ApiScopeAction,
): MiddlewareHandler {
  return async (c, next) => {
    if (!scopeAllows(c, resource, action)) {
      return c.json(
        { success: false, error: `API token is missing the '${resource}:${action}' scope` },
        403,
      );
    }
    await next();
  };
}
