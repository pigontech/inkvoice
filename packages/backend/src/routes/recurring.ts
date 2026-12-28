import { Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import * as recurringService from "../services/recurring.service";

const recurring = new Hono();

recurring.get("/", requirePermission("invoices", "read"), (c) => {
  const status = c.req.query("status");
  const data = recurringService.listRecurring(status ? { status } : undefined);
  return c.json({ success: true, data });
});

recurring.get("/:id", requirePermission("invoices", "read"), (c) => {
  const item = recurringService.getRecurring(c.req.param("id"));
  if (!item) return c.json({ success: false, error: "Not found" }, 404);
  return c.json({ success: true, data: item });
});

// GET returns 0 or 1 for it, which can go back in a PUT.
const flag = z.union([z.boolean(), z.literal(0), z.literal(1)]).transform(Boolean);

const createSchema = z.object({
  customer_id: z.string().min(1),
  template_invoice_id: z.string().min(1),
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval_value: z.number().int().min(1).optional(),
  next_run_date: z.iso.date(),
  // An empty end date is no end date.
  end_date: z.preprocess((v) => (v === "" ? null : v), z.iso.date().nullable()).optional(),
  auto_send: flag.optional(),
  auto_bill: flag.optional(),
});

recurring.post("/", requirePermission("invoices", "create"), async (c) => {
  const body = await c.req.json();
  const parsed = createSchema.parse(body);
  const item = recurringService.createRecurring(parsed);
  return c.json({ success: true, data: item }, 201);
});

recurring.put("/:id", requirePermission("invoices", "update"), async (c) => {
  const body = await c.req.json();
  const parsed = createSchema.partial().parse(body);
  const item = recurringService.updateRecurring(c.req.param("id"), parsed);
  if (!item) return c.json({ success: false, error: "Not found" }, 404);
  return c.json({ success: true, data: item });
});

recurring.delete("/:id", requirePermission("invoices", "delete"), (c) => {
  const result = recurringService.deleteRecurring(c.req.param("id"));
  if (!result.success) return c.json({ success: false, error: result.error }, 400);
  return c.json({ success: true });
});

recurring.post("/:id/pause", requirePermission("invoices", "update"), (c) => {
  const id = c.req.param("id");
  if (!recurringService.pauseRecurring(id)) {
    return c.json({ success: false, error: "Cannot pause" }, 400);
  }
  return c.json({ success: true, data: recurringService.getRecurring(id) });
});

recurring.post("/:id/resume", requirePermission("invoices", "update"), (c) => {
  const id = c.req.param("id");
  if (!recurringService.resumeRecurring(id)) {
    return c.json({ success: false, error: "Cannot resume" }, 400);
  }
  // With the schedule, so the caller sees whether it runs again or its end date has passed.
  return c.json({ success: true, data: recurringService.getRecurring(id) });
});

recurring.post("/:id/generate-now", requirePermission("invoices", "create"), async (c) => {
  const invoiceId = await recurringService.generateInvoice(c.req.param("id"));
  if (!invoiceId) return c.json({ success: false, error: "Cannot generate" }, 400);
  return c.json({ success: true, data: { invoice_id: invoiceId } });
});

export { recurring };
