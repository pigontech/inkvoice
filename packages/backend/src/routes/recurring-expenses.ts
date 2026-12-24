import { type Context, Hono } from "hono";
import { z } from "zod";
import { requirePermission } from "../middleware/auth";
import { logActivity } from "../services/activity.service";
import * as service from "../services/recurring-expense.service";
import { currencyFor } from "../utils/currency-code";
import { expenseFields } from "./expenses";

const recurringExpenses = new Hono();

const scheduleFields = z.object({
  frequency: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval_value: z.number().int().min(1).max(1000).optional(),
  // An empty end date is no end date.
  end_date: z.preprocess((v) => (v === "" ? null : v), z.iso.date().nullable()).optional(),
});

const repeatSchema = scheduleFields.extend({ expense_id: z.string().min(1) });
const createSchema = expenseFields
  .extend(scheduleFields.shape)
  .extend({ next_run_date: z.iso.date() });

const notFound = (c: Context) =>
  c.json({ success: false, error: "Recurring expense not found" }, 404);

/** The entry in the activity log, under the expenses. */
function log(c: Context, action: string, schedule: service.RecurringExpenseRow): void {
  logActivity({
    user_id: c.get("userId"),
    user_name: c.get("user")?.username,
    action: `schedule_${action}`,
    resource_type: "expense",
    metadata: { vendor: schedule.vendor || schedule.category, schedule_id: schedule.id },
  });
}

/** Adds what is due already, so nobody waits for the hourly run to see it. */
function withDue(id: string): service.RecurringExpenseRow {
  service.runRecurringExpense(id);
  return service.getRecurringExpense(id)!;
}

recurringExpenses.get("/", requirePermission("expenses", "read"), (c) =>
  c.json({ success: true, data: service.listRecurringExpenses() }),
);

recurringExpenses.get("/:id", requirePermission("expenses", "read"), (c) => {
  const schedule = service.getRecurringExpense(c.req.param("id"));
  return schedule ? c.json({ success: true, data: schedule }) : notFound(c);
});

// With an expense_id it repeats that expense, which is then the first one of the
// schedule. Without one the body has the fields of an expense.
recurringExpenses.post("/", requirePermission("expenses", "create"), async (c) => {
  const body = await c.req.json();
  let schedule: service.RecurringExpenseRow | null;
  if (body?.expense_id) {
    const { expense_id, ...data } = repeatSchema.parse(body);
    schedule = service.repeatExpense(expense_id, data);
    if (!schedule) return c.json({ success: false, error: "Expense not found" }, 404);
  } else {
    const data = createSchema.parse(body);
    data.currency = currencyFor("recurring_expenses", data.currency);
    schedule = service.createRecurringExpense(data);
  }
  log(c, "created", schedule);
  return c.json({ success: true, data: withDue(schedule.id) }, 201);
});

recurringExpenses.put("/:id", requirePermission("expenses", "update"), async (c) => {
  const id = c.req.param("id");
  const data = createSchema.partial().parse(await c.req.json());
  data.currency = currencyFor("recurring_expenses", data.currency, id);
  const schedule = service.updateRecurringExpense(id, data);
  if (!schedule) return notFound(c);
  log(c, "updated", schedule);
  return c.json({ success: true, data: withDue(id) });
});

recurringExpenses.post("/:id/pause", requirePermission("expenses", "update"), (c) => {
  const id = c.req.param("id");
  if (!service.pauseRecurringExpense(id)) {
    return c.json({ success: false, error: "Cannot pause" }, 400);
  }
  const schedule = service.getRecurringExpense(id)!;
  log(c, "paused", schedule);
  return c.json({ success: true, data: schedule });
});

recurringExpenses.post("/:id/resume", requirePermission("expenses", "update"), (c) => {
  const id = c.req.param("id");
  if (!service.resumeRecurringExpense(id)) {
    return c.json({ success: false, error: "Cannot resume" }, 400);
  }
  log(c, "resumed", service.getRecurringExpense(id)!);
  return c.json({ success: true, data: withDue(id) });
});

recurringExpenses.delete("/:id", requirePermission("expenses", "delete"), (c) => {
  const id = c.req.param("id");
  const schedule = service.getRecurringExpense(id);
  if (!schedule || !service.deleteRecurringExpense(id)) return notFound(c);
  log(c, "deleted", schedule);
  return c.json({ success: true });
});

export { recurringExpenses };
