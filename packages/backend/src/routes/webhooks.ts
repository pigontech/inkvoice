import type { Context } from "hono";
import { Hono } from "hono";
import { getGateway } from "../services/payment-gateways/registry";
import { logger } from "../utils/logger";

const webhooks = new Hono();

async function handleGatewayWebhook(c: Context, gatewayId: string) {
  const gateway = getGateway(gatewayId);
  if (!gateway?.isConfigured()) {
    return c.json({ error: `${gatewayId} not configured` }, 400);
  }

  const rawBody = await c.req.text();
  try {
    await gateway.handleWebhook({ rawBody, headers: c.req.header() });
    return c.json({ received: true });
  } catch (err) {
    logger.warn({ err, gatewayId }, "Payment webhook rejected");
    return c.json({ error: "Webhook rejected" }, 400);
  }
}

webhooks.post("/stripe", (c) => handleGatewayWebhook(c, "stripe"));
webhooks.post("/paypal", (c) => handleGatewayWebhook(c, "paypal"));
webhooks.post("/mollie", (c) => handleGatewayWebhook(c, "mollie"));

export { webhooks };
