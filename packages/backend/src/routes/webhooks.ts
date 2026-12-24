import type { Context } from "hono";
import { Hono } from "hono";
import {
  handleTransportWebhook,
  TransportWebhookSizeError,
} from "../services/einvoice-transport.service";
import { getGateway } from "../services/payment-gateways/registry";
import { logger } from "../utils/logger";

const webhooks = new Hono();

// Extension point: a deployment that terminates gateway webhooks on its own
// endpoint (e.g. with per-workspace routing) disables the core handler by
// registering the message callers should see instead.
let gatewayWebhooksDisabledNotice: string | null = null;

export function setGatewayWebhooksDisabled(notice: string | null): void {
  gatewayWebhooksDisabledNotice = notice;
}

// Shared handler: verify + process an inbound webhook for one gateway.
async function handleGatewayWebhook(c: Context, gatewayId: string) {
  if (gatewayWebhooksDisabledNotice) {
    return c.json({ error: gatewayWebhooksDisabledNotice }, 410);
  }

  const gateway = getGateway(gatewayId);
  if (!gateway?.isConfigured()) {
    return c.json({ error: `${gatewayId} not configured` }, 400);
  }

  const rawBody = await c.req.text();
  try {
    await gateway.handleWebhook({ rawBody, headers: c.req.header() });
    return c.json({ received: true });
  } catch (err) {
    // The reason (bad signature, a provider message) is for the operator's
    // log, not for whoever sent the request.
    // Only its message: Stripe's error carries everything that was sent.
    const reason = err instanceof Error ? err.message : String(err);
    logger.warn({ reason, gateway: gatewayId }, "Gateway webhook rejected");
    return c.json({ error: "Webhook rejected" }, 400);
  }
}

webhooks.post("/stripe", (c) => handleGatewayWebhook(c, "stripe"));
webhooks.post("/paypal", (c) => handleGatewayWebhook(c, "paypal"));

// PEPPOL inbound callbacks (document.delivered / document.failed event
// payloads, plus legacy document.received / document.status /
// participant.status shapes). Public and CSRF-exempt like the gateway
// webhooks; the transport driver verifies the HMAC over the raw body. Any
// verification failure returns 401 with no detail — never echo why.
webhooks.post("/peppol", async (c) => {
  const rawBody = await c.req.text();
  try {
    const result = await handleTransportWebhook({ rawBody, headers: c.req.header() });
    return c.json({ received: true, kind: result.kind });
  } catch (err) {
    if (err instanceof TransportWebhookSizeError) {
      return c.json({ error: "Payload too large" }, 413);
    }
    return c.json({ error: "Webhook rejected" }, 401);
  }
});

export { webhooks };
