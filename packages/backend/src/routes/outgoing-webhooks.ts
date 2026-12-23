import { Hono } from "hono";
import { z } from "zod";
import * as webhookService from "../services/outgoing-webhooks.service";
import { validateUrl } from "../utils/ssrf-protection";

const outgoingWebhooks = new Hono();

/** Refuses an address that could never be delivered to as it is entered.
 *  Delivery checks again on every send, so this is the early answer, not the
 *  guard. Unresolvable hosts fail too and every failure gets one message, so
 *  the answer reveals nothing about what this server's DNS can see. */
async function isDeliverableUrl(url: string): Promise<boolean> {
  try {
    await validateUrl(url, { allowUnresolvable: false });
    return true;
  } catch {
    return false;
  }
}

const URL_NOT_ALLOWED = { success: false, error: "Webhook URL must be a public https:// address" };

const SUPPORTED_EVENTS = [
  "invoice.paid",
  "invoice.sent",
  "invoice.overdue",
  "invoice.created",
  "invoice.voided",
  "invoice.viewed",
  "invoice.auto_bill_failed",
  "payment.received",
  "quote.accepted",
  "quote.rejected",
  "customer.created",
  "einvoice.transmitted",
  "einvoice.delivered",
  "einvoice.rejected",
  "einvoice.failed",
  "einvoice.received",
] as const;

const webhookSchema = z.object({
  name: z.string().min(1).max(100),
  url: z.string().url(),
  events: z.array(z.enum(SUPPORTED_EVENTS)).min(1),
  preset: z.enum(["generic", "slack"]).optional(),
  is_active: z.boolean().optional(),
});

outgoingWebhooks.get("/events", (c) => {
  return c.json({ success: true, data: { events: SUPPORTED_EVENTS } });
});

outgoingWebhooks.get("/", (c) => {
  return c.json({ success: true, data: webhookService.listWebhooks() });
});

outgoingWebhooks.post("/", async (c) => {
  const body = await c.req.json();
  const parsed = webhookSchema.parse(body);
  if (!(await isDeliverableUrl(parsed.url))) return c.json(URL_NOT_ALLOWED, 400);
  const created = webhookService.createWebhook(parsed);
  return c.json({ success: true, data: created }, 201);
});

outgoingWebhooks.put("/:id", async (c) => {
  const body = await c.req.json();
  const parsed = webhookSchema.partial().parse(body);
  if (parsed.url !== undefined && !(await isDeliverableUrl(parsed.url))) {
    return c.json(URL_NOT_ALLOWED, 400);
  }
  const updated = webhookService.updateWebhook(c.req.param("id"), parsed);
  if (!updated) return c.json({ success: false, error: "Webhook not found" }, 404);
  return c.json({ success: true, data: updated });
});

// A new signing secret. Like the first one, which the answer to a create holds,
// it is shown this once.
outgoingWebhooks.post("/:id/secret", (c) => {
  const secret = webhookService.renewSecret(c.req.param("id"));
  if (!secret) return c.json({ success: false, error: "Webhook not found" }, 404);
  return c.json({ success: true, data: { secret } });
});

outgoingWebhooks.delete("/:id", (c) => {
  const ok = webhookService.deleteWebhook(c.req.param("id"));
  if (!ok) return c.json({ success: false, error: "Webhook not found" }, 404);
  return c.json({ success: true });
});

outgoingWebhooks.get("/:id/deliveries", (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10) || 50, 200);
  const deliveries = webhookService.listDeliveries(c.req.param("id"), limit);
  return c.json({ success: true, data: deliveries });
});

// "Send test": one webhook.test event, whatever events the webhook is set up for.
outgoingWebhooks.post("/:id/test", async (c) => {
  const delivery = await webhookService.sendTestEvent(c.req.param("id"));
  if (!delivery) return c.json({ success: false, error: "Webhook not found" }, 404);
  return c.json({ success: true, data: delivery });
});

outgoingWebhooks.post("/deliveries/:id/retry", async (c) => {
  const result = await webhookService.retryDelivery(c.req.param("id"));
  if (!result) return c.json({ success: false, error: "Delivery not found" }, 404);
  return c.json({ success: true, data: result });
});

export { outgoingWebhooks };
