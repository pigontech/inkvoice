import { Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import * as timeTracking from "../services/time-tracking.service";

const timeTrackingRoutes = new Hono();

const isoDate = z
  .string()
  .regex(/^20\d{2}-\d{2}-\d{2}$/)
  .refine((v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v), {
    message: "Expected a calendar date",
  });
const month = z.string().refine(timeTracking.isMonth, "Expected YYYY-MM");

const termsSchema = z.object({
  hourly_rate: z.number().min(0),
  included_minutes_per_month: z.number().int().min(0),
  included_from: month.nullable(),
});

const releaseSchema = z.object({
  month,
  expired_year: z.string().regex(/^20\d{2}$/),
  minutes: z.number().int().min(1),
});

const entrySchema = z.object({
  work_date: isoDate,
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  description: z.string().trim().min(1).max(200),
});

function fail(error: string) {
  return { success: false as const, error };
}

function statusFor(error: string): 404 | 409 {
  return error === "Not found" ? 404 : 409;
}

timeTrackingRoutes.get("/customers", requirePermission("invoices", "read"), (c) => {
  return c.json({ success: true, data: timeTracking.listCustomersWithTerms() });
});

timeTrackingRoutes.get("/:customerId/months/:month", requirePermission("invoices", "read"), (c) => {
  const parsedMonth = month.safeParse(c.req.param("month"));
  if (!parsedMonth.success) return c.json(fail("Expected YYYY-MM"), 400);
  const data = timeTracking.getMonthOverview(c.req.param("customerId"), parsedMonth.data);
  return c.json({ success: true, data });
});

timeTrackingRoutes.put(
  "/:customerId/terms",
  requirePermission("customers", "update"),
  async (c) => {
    const parsed = termsSchema.parse(await c.req.json());
    const data = timeTracking.saveTerms(c.req.param("customerId"), parsed);
    return c.json({ success: true, data });
  },
);

timeTrackingRoutes.post(
  "/:customerId/entries",
  requirePermission("invoices", "create"),
  async (c) => {
    const parsed = entrySchema.parse(await c.req.json());
    const result = timeTracking.createEntry(c.req.param("customerId"), parsed);
    if (!result.success) return c.json(fail(result.error), statusFor(result.error));
    return c.json({ success: true, data: result.data }, 201);
  },
);

timeTrackingRoutes.delete(
  "/:customerId/entries/:id",
  requirePermission("invoices", "update"),
  (c) => {
    const result = timeTracking.deleteEntry(c.req.param("customerId"), c.req.param("id"));
    if (!result.success) return c.json(fail(result.error), statusFor(result.error));
    return c.json({ success: true });
  },
);

timeTrackingRoutes.post(
  "/:customerId/releases",
  requirePermission("invoices", "create"),
  async (c) => {
    const parsed = releaseSchema.parse(await c.req.json());
    const result = timeTracking.releaseExpiredCredit(c.req.param("customerId"), parsed);
    if (!result.success) return c.json(fail(result.error), 409);
    return c.json({ success: true, data: result.data }, 201);
  },
);

timeTrackingRoutes.delete(
  "/:customerId/releases/:id",
  requirePermission("invoices", "update"),
  (c) => {
    const result = timeTracking.deleteRelease(c.req.param("customerId"), c.req.param("id"));
    if (!result.success) return c.json(fail(result.error), statusFor(result.error));
    return c.json({ success: true });
  },
);

timeTrackingRoutes.post(
  "/:customerId/months/:month/settle",
  requirePermission("invoices", "create"),
  (c) => {
    const parsedMonth = month.safeParse(c.req.param("month"));
    if (!parsedMonth.success) return c.json(fail("Expected YYYY-MM"), 400);
    const result = timeTracking.settleMonth(c.req.param("customerId"), parsedMonth.data);
    if (!result.success) return c.json(fail(result.error), 409);
    return c.json({ success: true, data: result.data });
  },
);

timeTrackingRoutes.post(
  "/:customerId/months/:month/reopen",
  requirePermission("invoices", "delete"),
  (c) => {
    const parsedMonth = month.safeParse(c.req.param("month"));
    if (!parsedMonth.success) return c.json(fail("Expected YYYY-MM"), 400);
    const result = timeTracking.reopenMonth(c.req.param("customerId"), parsedMonth.data);
    if (!result.success) return c.json(fail(result.error), 409);
    return c.json({ success: true });
  },
);

export { timeTrackingRoutes };
