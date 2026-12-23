// CAMT.053 import plugin: upload a bank statement, match its transactions
// against open invoices, and record the payments. Mounted at
// /api/v1/plugins/camt-import. Recording a payment requires the core
// invoices:update permission, and from a scoped API token the invoices:write
// scope on top of the plugin's own.

import { Hono } from "hono";
import { requireApiScope } from "../../middleware/api-token-scope";
import { hasPermission, requirePermission } from "../../middleware/auth";
import { publicOrigin } from "../../utils/public-origin";
import { registerBackendPlugin } from "../registry";
import { MAX_CAMT_BYTES } from "./camt-parser";
import * as svc from "./service";

const routes = new Hono();

const ok = (data: unknown) => ({ success: true as const, data });

routes.post(
  "/import",
  requireApiScope("invoices", "write"),
  requirePermission("invoices", "update"),
  async (c) => {
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      return c.json({ success: false, error: "Upload the statement as the file field" }, 400);
    }
    if (file.size > MAX_CAMT_BYTES) {
      return c.json({ success: false, error: "The file is too large to be a bank statement" }, 400);
    }
    // Left out, the workspace's setting decides about the confirmation emails.
    const choice = form?.get("send_confirmation") ?? null;
    if (choice !== null && choice !== "true" && choice !== "false") {
      return c.json({ success: false, error: "send_confirmation must be true or false" }, 400);
    }
    if (choice === "true" && !hasPermission(c.get("user"), "invoices", "publish")) {
      return c.json({ success: false, error: "Forbidden" }, 403);
    }
    const result = svc.importCamt(
      await file.text(),
      { id: c.get("userId"), name: c.get("user")?.username },
      { confirm: choice === null ? undefined : choice === "true", origin: publicOrigin(c) },
    );
    if ("error" in result) return c.json({ success: false, error: result.error }, 400);
    return c.json(ok(result));
  },
);

registerBackendPlugin({
  id: "camt-import",
  version: "1.1.0",
  routes,
  // No tables of its own: duplicate detection rides on payments.reference.
  migrations: [],
  // Only banks in Europe give out CAMT.053 files.
  defaultEnabled: false,
});
