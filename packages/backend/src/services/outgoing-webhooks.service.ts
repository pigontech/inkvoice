import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { logger } from "../utils/logger";
import { publicFetchError, readBody, safeFetch } from "../utils/safe-fetch";
import { withCustomFields } from "./custom-fields.service";

export type WebhookPreset = "generic" | "slack";

/** How much of the receiver's answer is kept on the delivery row. */
const RESPONSE_BODY_LIMIT = 4000;

/** How long a delivery can be looked up. It holds what was sent, with customer names in it. */
const DELIVERY_DAYS = 30;

export interface OutgoingWebhook {
  id: string;
  name: string;
  url: string;
  events: string;
  preset: WebhookPreset;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface WebhookDelivery {
  id: string;
  webhook_id: string;
  event_type: string;
  payload: string | null;
  status_code: number | null;
  response_body: string | null;
  error_message: string | null;
  attempt_count: number;
  created_at: string;
}

export function listWebhooks(): OutgoingWebhook[] {
  const db = getDb();
  return db
    .query("SELECT * FROM outgoing_webhooks ORDER BY created_at DESC")
    .all() as OutgoingWebhook[];
}

export function getWebhook(id: string): OutgoingWebhook | null {
  const db = getDb();
  return db.query("SELECT * FROM outgoing_webhooks WHERE id = ?").get(id) as OutgoingWebhook | null;
}

export function createWebhook(data: {
  name: string;
  url: string;
  events: string[];
  preset?: WebhookPreset;
  is_active?: boolean;
}): OutgoingWebhook {
  const db = getDb();
  const id = crypto.randomBytes(16).toString("hex");
  db.run(
    "INSERT INTO outgoing_webhooks (id, name, url, events, preset, is_active) VALUES (?, ?, ?, ?, ?, ?)",
    [
      id,
      data.name,
      data.url,
      JSON.stringify(data.events),
      data.preset ?? "generic",
      data.is_active === false ? 0 : 1,
    ],
  );
  return getWebhook(id)!;
}

export function updateWebhook(
  id: string,
  data: Partial<{
    name: string;
    url: string;
    events: string[];
    preset: WebhookPreset;
    is_active: boolean;
  }>,
): OutgoingWebhook | null {
  const existing = getWebhook(id);
  if (!existing) return null;
  const db = getDb();
  db.run(
    `UPDATE outgoing_webhooks
     SET name = ?, url = ?, events = ?, preset = ?, is_active = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [
      data.name ?? existing.name,
      data.url ?? existing.url,
      data.events ? JSON.stringify(data.events) : existing.events,
      data.preset ?? existing.preset,
      data.is_active === undefined ? existing.is_active : data.is_active ? 1 : 0,
      id,
    ],
  );
  return getWebhook(id);
}

export function deleteWebhook(id: string): boolean {
  const db = getDb();
  const result = db.run("DELETE FROM outgoing_webhooks WHERE id = ?", [id]);
  return result.changes > 0;
}

export function listDeliveries(webhookId: string, limit = 50): WebhookDelivery[] {
  const db = getDb();
  return db
    .query("SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC LIMIT ?")
    .all(webhookId, limit) as WebhookDelivery[];
}

/** Deletes the deliveries that are too old to look up. Returns how many there were. */
export function deleteOldDeliveries(): number {
  return getDb().run("DELETE FROM webhook_deliveries WHERE created_at < datetime('now', ?)", [
    `-${DELIVERY_DAYS} days`,
  ]).changes;
}

export function getDelivery(id: string): WebhookDelivery | null {
  const db = getDb();
  return db
    .query("SELECT * FROM webhook_deliveries WHERE id = ?")
    .get(id) as WebhookDelivery | null;
}

const EINVOICE_SLACK: Record<string, string> = {
  "einvoice.transmitted": ":outbox_tray: E-invoice sent",
  "einvoice.delivered": ":white_check_mark: E-invoice delivered",
  "einvoice.rejected": ":no_entry: E-invoice rejected",
  "einvoice.failed": ":x: E-invoice could not be sent",
  "einvoice.received": ":inbox_tray: E-invoice received",
};

/**
 * Format an event payload for the destination. Generic webhooks receive the
 * raw event JSON; Slack receives a pre-rendered "Slack incoming-webhook"
 * shape so users can paste their workspace URL and get a readable message.
 */
function formatPayload(
  preset: WebhookPreset,
  event_type: string,
  data: Record<string, unknown>,
): string {
  if (preset === "slack") {
    let message = `*${event_type}*`;
    if (event_type === "invoice.paid") {
      const inv = data as {
        invoice_number?: string;
        total?: number;
        currency?: string;
        customer_name?: string;
      };
      message = `:moneybag: Invoice *${inv.invoice_number ?? ""}* paid by *${inv.customer_name ?? ""}*: ${inv.total ?? ""} ${inv.currency ?? ""}`;
    } else if (event_type === "invoice.sent") {
      const inv = data as { invoice_number?: string; customer_name?: string };
      message = `:envelope: Invoice *${inv.invoice_number ?? ""}* sent to *${inv.customer_name ?? ""}*`;
    } else if (event_type === "invoice.overdue") {
      const inv = data as { invoice_number?: string; customer_name?: string };
      message = `:warning: Invoice *${inv.invoice_number ?? ""}* from *${inv.customer_name ?? ""}* is overdue`;
    } else if (event_type === "invoice.viewed") {
      const inv = data as { invoice_number?: string; customer_name?: string };
      message = `:eyes: Invoice *${inv.invoice_number ?? ""}* was viewed by *${inv.customer_name ?? ""}*`;
    } else if (event_type === "quote.accepted" || event_type === "quote.rejected") {
      const q = data as {
        quote_number?: string;
        total?: number;
        currency?: string;
        customer_name?: string;
      };
      const [icon, verb] =
        event_type === "quote.accepted" ? [":tada:", "accepted"] : [":x:", "rejected"];
      message = `${icon} Quote *${q.quote_number ?? ""}* ${verb} by *${q.customer_name ?? ""}*: ${q.total ?? ""} ${q.currency ?? ""}`;
    } else if (event_type === "invoice.auto_bill_failed") {
      const inv = data as { invoice_number?: string; reason?: string };
      message = `:x: Automatic payment for invoice *${inv.invoice_number ?? ""}* failed${inv.reason ? `: ${inv.reason}` : ""}`;
    } else if (event_type in EINVOICE_SLACK) {
      const ev = data as { invoice_number?: string; sender_id?: string; detail?: string };
      message = EINVOICE_SLACK[event_type];
      if (ev.invoice_number) message += ` for invoice *${ev.invoice_number}*`;
      if (ev.sender_id) message += ` from *${ev.sender_id}*`;
      if (ev.detail && event_type !== "einvoice.delivered") message += `: ${ev.detail}`;
    } else if (event_type === TEST_EVENT) {
      message = ":wave: Test from Inkvoice: this webhook works.";
    }
    return JSON.stringify({ text: message });
  }
  return JSON.stringify({ event: event_type, data, timestamp: new Date().toISOString() });
}

async function deliver(
  webhook: OutgoingWebhook,
  event_type: string,
  data: Record<string, unknown>,
): Promise<{ status_code: number | null; response_body: string | null; error: string | null }> {
  const payload = formatPayload(webhook.preset as WebhookPreset, event_type, data);
  try {
    // The receiver's answer is stored and shown back, so the address is
    // checked again on every send and a redirect is never followed: a URL
    // that answers 302 toward an internal address gets its 302 logged instead.
    const res = await safeFetch(webhook.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      timeoutMs: 10_000,
    });
    const body = await readBody(res, RESPONSE_BODY_LIMIT, { truncate: true });
    return { status_code: res.status, response_body: body, error: null };
  } catch (err) {
    logger.warn({ err, webhook_id: webhook.id }, "Outgoing webhook delivery failed");
    return { status_code: null, response_body: null, error: publicFetchError(err) };
  }
}

/** The event "Send test" fires, whatever events the webhook is set up for. */
export const TEST_EVENT = "webhook.test";

/** Logs one delivery attempt so the UI can show it and offer a retry. */
function logDelivery(
  webhook: OutgoingWebhook,
  event_type: string,
  data: Record<string, unknown>,
  result: Awaited<ReturnType<typeof deliver>>,
): string {
  const id = crypto.randomBytes(16).toString("hex");
  getDb().run(
    `INSERT INTO webhook_deliveries
     (id, webhook_id, event_type, payload, status_code, response_body, error_message)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      webhook.id,
      event_type,
      formatPayload(webhook.preset as WebhookPreset, event_type, data),
      result.status_code,
      result.response_body,
      result.error,
    ],
  );
  return id;
}

/**
 * Sends one test event to a webhook, active or not, and logs it with its
 * deliveries. Returns the delivery, or null when the webhook doesn't exist.
 */
export async function sendTestEvent(webhookId: string): Promise<WebhookDelivery | null> {
  const webhook = getWebhook(webhookId);
  if (!webhook) return null;
  const data = {
    message: "Test event from Inkvoice",
    webhook_id: webhook.id,
    webhook_name: webhook.name,
  };
  const result = await deliver(webhook, TEST_EVENT, data);
  return getDelivery(logDelivery(webhook, TEST_EVENT, data, result));
}

/** What an event says, with the custom fields of the invoice or quote it is about, if that has any. */
function withFieldsOf(data: Record<string, unknown>): Record<string, unknown> {
  const [table, id] = data.quote_id ? ["quotes", data.quote_id] : ["invoices", data.invoice_id];
  if (typeof id !== "string") return data;
  const row = getDb().query(`SELECT custom_values FROM ${table} WHERE id = ?`).get(id);
  const { custom_fields } = withCustomFields(row ?? {});
  return Object.keys(custom_fields).length > 0 ? { ...data, custom_fields } : data;
}

/**
 * Fire a webhook event to all matching subscribers. Each delivery is logged
 * to webhook_deliveries (success or failure) so the UI can show recent
 * attempts and offer a retry button.
 */
export async function dispatchEvent(
  event_type: string,
  data: Record<string, unknown>,
): Promise<void> {
  const db = getDb();
  const webhooks = db
    .query("SELECT * FROM outgoing_webhooks WHERE is_active = 1")
    .all() as OutgoingWebhook[];
  if (webhooks.length === 0) return;
  const payload = withFieldsOf(data);

  for (const webhook of webhooks) {
    let events: string[] = [];
    try {
      events = JSON.parse(webhook.events) as string[];
    } catch {
      events = [];
    }
    if (!events.includes(event_type)) continue;

    const result = await deliver(webhook, event_type, payload);
    logDelivery(webhook, event_type, payload, result);
  }
}

/**
 * Re-fire a single delivery using the current webhook config. Returns the
 * new delivery record.
 */
export async function retryDelivery(deliveryId: string): Promise<WebhookDelivery | null> {
  const db = getDb();
  const original = getDelivery(deliveryId);
  if (!original) return null;
  const webhook = getWebhook(original.webhook_id);
  if (!webhook) return null;

  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(original.payload || "{}");
    data = parsed.data ?? parsed;
  } catch {
    // Use empty payload — at least the URL gets re-pinged
  }

  const result = await deliver(webhook, original.event_type, data);
  const id = crypto.randomBytes(16).toString("hex");
  db.run(
    `INSERT INTO webhook_deliveries
     (id, webhook_id, event_type, payload, status_code, response_body, error_message, attempt_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      webhook.id,
      original.event_type,
      original.payload,
      result.status_code,
      result.response_body,
      result.error,
      original.attempt_count + 1,
    ],
  );
  return getDelivery(id);
}
