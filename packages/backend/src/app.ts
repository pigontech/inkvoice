import type { Context, Next } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { apiTokenScopeMiddleware } from "./middleware/api-token-scope";
import { authMiddleware, managesWorkspace, readOnlyRoleGuard } from "./middleware/auth";
import { errorHandler } from "./middleware/error-handler";
import { metricsMiddleware, metricsRoute } from "./middleware/metrics";
import { requestContextMiddleware } from "./middleware/request-context";
import { securityHeaders } from "./middleware/security";
import { pluginGate } from "./plugins/gate";
import "./plugins"; // side-effect: registers official plugins
import { getBackendPlugins } from "./plugins/registry";
import { pluginsAdminRoutes } from "./plugins/routes";
import { activity } from "./routes/activity";
import { apiTokens } from "./routes/api-tokens";
import { auth } from "./routes/auth";
import { customers } from "./routes/customers";
import { dashboard } from "./routes/dashboard";
import { deviceSessions } from "./routes/device-sessions";
import { einvoices } from "./routes/einvoice";
import { exchangeRate } from "./routes/exchange-rate";
import { expenses } from "./routes/expenses";
import { exportRoutes } from "./routes/export";
import { feedback } from "./routes/feedback";
import { healthRoute } from "./routes/health";
import { invoices } from "./routes/invoices";
import { createMcpRoutes } from "./routes/mcp";
import { oidcRoutes } from "./routes/oidc";
import { outgoingWebhooks } from "./routes/outgoing-webhooks";
import { products } from "./routes/products";
import { publicRoutes } from "./routes/public";
import { quotes } from "./routes/quotes";
import { recurring } from "./routes/recurring";
import { releaseNotes } from "./routes/release-notes";
import { reminders } from "./routes/reminders";
import { reports } from "./routes/reports";
import { searchRoutes } from "./routes/search";
import { settings } from "./routes/settings";
import { tags } from "./routes/tags";
import { tax } from "./routes/tax";
import { templates } from "./routes/templates";
import { users } from "./routes/users";
import { webhooks } from "./routes/webhooks";
import { workspaceDefaults } from "./routes/workspace-defaults";
import { getEnv } from "./utils/env";
import { initXmlProfiles } from "./xml/init";

export interface CreateAppOptions {
  /** Middleware to run before all other middleware (e.g. tenant resolution) */
  // biome-ignore lint/suspicious/noConfusingVoidType: mirrors Hono's MiddlewareHandler return type
  preMiddleware?: Array<(c: Context, next: Next) => Promise<void | Response>>;
  /**
   * Additional route registrations to run after the public core routes are
   * set up. They are mounted BEFORE authMiddleware, so a route added here is
   * public unless it applies its own auth (an overlay's signup, OAuth and
   * billing webhooks rely on that).
   */
  registerRoutes?: (app: Hono) => void;
}

export function createApp(options?: CreateAppOptions): Hono {
  initXmlProfiles();

  const app = new Hono();

  // Request context (request_id, ALS for logging) — must be first.
  app.use("*", requestContextMiddleware);

  // Metrics (counts every request including ones that 4xx/5xx).
  app.use("*", metricsMiddleware);

  // Pre-middleware (e.g. tenant resolution in a multi-tenant overlay)
  if (options?.preMiddleware) {
    for (const mw of options.preMiddleware) {
      app.use("*", mw);
    }
  }

  // Global middleware
  app.use("*", securityHeaders);
  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!origin) return origin;
        const env = getEnv();
        // Disallowed origins get no Access-Control-Allow-Origin header at all
        // (returning a fallback origin would just be confusing in DevTools).
        return env.ALLOWED_ORIGINS.includes(origin) ? origin : null;
      },
      credentials: true,
    }),
  );
  app.onError(errorHandler);

  // API responses must never be cached by browsers or proxies — a cached
  // error (e.g. a 404 captured for a URL while logged out) would otherwise
  // be replayed forever. Static assets keep their own long-lived headers.
  app.use("/api/*", async (c: Context, next: Next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  // Unknown /api/* paths (including trailing-slash variants of real routes)
  // must honour the JSON error contract instead of Hono's default 404 body.
  app.notFound((c) => {
    if (c.req.path.startsWith("/api/")) {
      return c.json({ success: false, error: "Not found" }, 404);
    }
    return c.text("404 Not Found", 404);
  });

  // Request body size limit (10MB). An expense receipt or an invoice's file may
  // be a full 10 MB, so an upload gets 1 MB of headroom for the multipart framing;
  // the route itself enforces the 10 MB file limit. bodyLimit counts the
  // bytes as they are read, so a chunked body without Content-Length is
  // capped too, not just one that declares its size.
  const tooLarge = (c: Context) => c.json({ success: false, error: "Request too large" }, 413);
  const uploadBodyLimit = bodyLimit({ maxSize: 11 * 1024 * 1024, onError: tooLarge });
  const defaultBodyLimit = bodyLimit({ maxSize: 10 * 1024 * 1024, onError: tooLarge });
  // A Crater or InvoiceShelf backup zip may be up to 100 MB (the route checks it).
  const backupBodyLimit = bodyLimit({ maxSize: 101 * 1024 * 1024, onError: tooLarge });
  app.use("*", (c: Context, next: Next) => {
    if (/^\/api\/v1\/(expenses\/[^/]+\/receipt|invoices\/[^/]+\/attachments)$/.test(c.req.path)) {
      return uploadBodyLimit(c, next);
    }
    if (/^\/api\/v1\/invoices\/import\/backup(\/preview)?$/.test(c.req.path)) {
      return backupBodyLimit(c, next);
    }
    return defaultBodyLimit(c, next);
  });

  // Health check (deep — checks DB connectivity, scheduler heartbeat, etc.)
  app.get("/health", healthRoute);

  // Metrics scrape endpoint. Disabled (404) unless METRICS_TOKEN is set; then Bearer-gated.
  app.get("/metrics", metricsRoute);

  // Public routes (no auth required)
  app.route("/api/v1/auth", auth);
  app.route("/api/v1/auth/device-sessions", deviceSessions);
  app.route("/api/v1/auth/oidc", oidcRoutes);
  app.route("/api/v1/public", publicRoutes);
  app.route("/api/v1/webhooks", webhooks);

  // Additional routes registered by an overlay (e.g. OAuth, billing)
  if (options?.registerRoutes) {
    options.registerRoutes(app);
  }

  // Protected routes (auth required)
  app.use("/api/v1/*", authMiddleware);
  // Enforce per-token scopes (no-op for session auth).
  app.use("/api/v1/*", apiTokenScopeMiddleware);
  // A read-only role (the outside accountant) changes nothing anywhere.
  app.use("/api/v1/*", readOnlyRoleGuard);

  // Owners only (is_admin): backups, restore and wipe.
  const ownerOnly = async (c: Context, next: Next) => {
    const user = c.get("user");
    if (!user?.is_admin) return c.json({ success: false, error: "Forbidden" }, 403);
    await next();
  };
  // Owners and the Admin role: Settings and Users. Owners' own accounts stay
  // with owners (routes/users.ts).
  const workspaceAdminOnly = async (c: Context, next: Next) => {
    if (!managesWorkspace(c.get("user"))) {
      return c.json({ success: false, error: "Forbidden" }, 403);
    }
    await next();
  };
  app.use("/api/v1/users/*", workspaceAdminOnly);
  app.use("/api/v1/users", workspaceAdminOnly);
  app.use("/api/v1/settings/*", workspaceAdminOnly);
  app.use("/api/v1/settings", workspaceAdminOnly);
  app.use("/api/v1/export/*", ownerOnly);
  app.use("/api/v1/export", ownerOnly);
  // Webhooks decide where invoice events go, and a Slack URL is a credential.
  app.use("/api/v1/outgoing-webhooks/*", workspaceAdminOnly);
  app.use("/api/v1/outgoing-webhooks", workspaceAdminOnly);

  app.route("/api/v1/invoices", invoices);
  app.route("/api/v1/einvoices", einvoices);
  app.route("/api/v1/quotes", quotes);
  app.route("/api/v1/customers", customers);
  app.route("/api/v1/products", products);
  app.route("/api/v1/expenses", expenses);
  app.route("/api/v1/exchange-rate", exchangeRate);
  app.route("/api/v1/tax-definitions", tax);
  app.route("/api/v1/settings", settings);
  app.route("/api/v1/workspace-defaults", workspaceDefaults);
  app.route("/api/v1/users", users);
  app.route("/api/v1/templates", templates);
  app.route("/api/v1/dashboard", dashboard);
  app.route("/api/v1/recurring-invoices", recurring);
  app.route("/api/v1/reports", reports);
  app.route("/api/v1/search", searchRoutes);
  app.route("/api/v1/reminder-rules", reminders);
  app.route("/api/v1/activity", activity);
  app.route("/api/v1/feedback", feedback);
  app.route("/api/v1/export", exportRoutes);
  app.route("/api/v1/outgoing-webhooks", outgoingWebhooks);
  app.route("/api/v1/api-tokens", apiTokens);
  app.route("/api/v1/tags", tags);
  app.route("/api/v1/release-notes", releaseNotes);
  // MCP server for AI assistants; its tools call the routes above through the app.
  app.route(
    "/api/v1/mcp",
    createMcpRoutes((req, env) => app.fetch(req, env)),
  );

  // Official plugins. Mounted after core auth (registered above), each behind
  // its per-install enablement gate; the management API lists the catalog and
  // toggles plugins (admin only for writes). Overlays register extra plugins
  // into the same registry at import time, so they mount here too.
  app.route("/api/v1/plugins", pluginsAdminRoutes);
  for (const plugin of getBackendPlugins()) {
    app.use(`/api/v1/plugins/${plugin.id}/*`, pluginGate(plugin));
    app.route(`/api/v1/plugins/${plugin.id}`, plugin.routes);
  }
  return app;
}
