// Outgoing webhooks. An event is a row per webhook that asked for it, written
// with the change it is about, so a change that is rolled back takes its events
// with it. One loop per webhook sends the rows one by one: a receiver gets one
// request at a time, however many events come at once, and one that doesn't
// answer holds up only itself. What fails goes again, later each time. The
// loops are kept in memory, as the app is one process; a crash in the middle
// may repeat a request, which the receiver can tell by its X-Inkvoice-Delivery.

import crypto from "node:crypto";
import { getCurrentTenantId, getDb } from "../database/connection";
import { webhookDeliveriesTotal } from "../middleware/metrics";
import { HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";
import { publicFetchError, readBody, safeFetch } from "../utils/safe-fetch";
import { withCustomFields } from "./custom-fields.service";

export type WebhookPreset = "generic" | "slack";

/** How much of the receiver's answer is kept on the delivery row. */
const RESPONSE_BODY_LIMIT = 4000;

/** How long a delivery can be looked up. It holds what was sent, with customer names in it. */
const DELIVERY_DAYS = 30;

/** The waits after each attempt but the last, about 31 hours together. */
const RETRY_AFTER_SECONDS = [30, 5 * 60, 60 * 60, 6 * 60 * 60, 24 * 60 * 60];

/** Later than any attempt is due: what still waits then was held up by a switch or an outage. */
const GIVE_UP_AFTER = "-2 days";

/** An event goes to all of them at once, each to an address somebody typed in. */
const MAX_WEBHOOKS = 50;

/** What is due later than this is sent by the hourly tick. */
const TIMER_SECONDS = 60 * 60;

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
  status: "pending" | "delivered" | "failed";
  /** When a pending one goes again. */
  next_attempt_at: string | null;
}

/** All but the secret, which is only shown when it is made. */
const COLUMNS = "id, name, url, events, preset, is_active, created_at, updated_at";

const newSecret = () => crypto.randomBytes(32).toString("hex");

export function listWebhooks(): OutgoingWebhook[] {
  const db = getDb();
  return db
    .query(`SELECT ${COLUMNS} FROM outgoing_webhooks ORDER BY created_at DESC`)
    .all() as OutgoingWebhook[];
}

export function getWebhook(id: string): OutgoingWebhook | null {
  const db = getDb();
  return db
    .query(`SELECT ${COLUMNS} FROM outgoing_webhooks WHERE id = ?`)
    .get(id) as OutgoingWebhook | null;
}

export function createWebhook(data: {
  name: string;
  url: string;
  events: string[];
  preset?: WebhookPreset;
  is_active?: boolean;
}): OutgoingWebhook & { secret: string } {
  const db = getDb();
  const { n } = db.query("SELECT COUNT(*) AS n FROM outgoing_webhooks").get() as { n: number };
  if (n >= MAX_WEBHOOKS) {
    const message = `There can be up to ${MAX_WEBHOOKS} webhooks. Delete one you no longer need first.`;
    throw new HttpError(409, message, undefined, "TOO_MANY_WEBHOOKS", { limit: MAX_WEBHOOKS });
  }
  const id = crypto.randomBytes(16).toString("hex");
  const secret = newSecret();
  db.run(
    "INSERT INTO outgoing_webhooks (id, name, url, events, preset, is_active, secret) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [
      id,
      data.name,
      data.url,
      JSON.stringify(data.events),
      data.preset ?? "generic",
      data.is_active === false ? 0 : 1,
      secret,
    ],
  );
  return { ...getWebhook(id)!, secret };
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
  // What waited while it was off goes out now.
  void sendWaiting(getCurrentTenantId(), id);
  return getWebhook(id);
}

/** Gives a webhook a new secret, from the next attempt on. Null when there is no such webhook. */
export function renewSecret(id: string): string | null {
  const secret = newSecret();
  const { changes } = getDb().run(
    "UPDATE outgoing_webhooks SET secret = ?, updated_at = datetime('now') WHERE id = ?",
    [secret, id],
  );
  return changes > 0 ? secret : null;
}

export function deleteWebhook(id: string): boolean {
  const db = getDb();
  const result = db.run("DELETE FROM outgoing_webhooks WHERE id = ?", [id]);
  return result.changes > 0;
}

export function listDeliveries(webhookId: string, limit = 50): WebhookDelivery[] {
  const db = getDb();
  return db
    .query(
      "SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
    )
    .all(webhookId, limit) as WebhookDelivery[];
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
    } else if (event_type === "payment.received") {
      const p = data as {
        invoice_number?: string;
        amount?: number;
        currency?: string;
        customer_name?: string;
      };
      message = `:moneybag: Payment of ${p.amount ?? ""} ${p.currency ?? ""} received from *${p.customer_name ?? ""}* for invoice *${p.invoice_number ?? ""}*`;
    } else if (event_type === "customer.created") {
      const { customer_name } = data as { customer_name?: string };
      message = `:bust_in_silhouette: New customer *${customer_name ?? ""}*`;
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
        chosen_options?: string[];
      };
      const [icon, verb] =
        event_type === "quote.accepted" ? [":tada:", "accepted"] : [":x:", "rejected"];
      message = `${icon} Quote *${q.quote_number ?? ""}* ${verb} by *${q.customer_name ?? ""}*: ${q.total ?? ""} ${q.currency ?? ""}`;
      if (q.chosen_options?.length) message += ` (options: ${q.chosen_options.join(", ")})`;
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
  return JSON.stringify({
    event: event_type,
    // `action` repeats the event for a receiver that only gets to see `data`.
    data: { ...data, action: event_type },
    timestamp: new Date().toISOString(),
  });
}

/** The event "Send test" fires, whatever events the webhook is set up for. */
export const TEST_EVENT = "webhook.test";

/** Writes an event down for one webhook. Only a pending one is sent by itself. */
function addDelivery(
  webhook: OutgoingWebhook,
  event_type: string,
  data: Record<string, unknown>,
  status: "pending" | "failed",
): string {
  const id = crypto.randomBytes(16).toString("hex");
  getDb().run(
    `INSERT INTO webhook_deliveries
     (id, webhook_id, event_type, payload, attempt_count, status, next_attempt_at)
     VALUES (?, ?, ?, ?, 0, ?, CASE WHEN ? = 'pending' THEN datetime('now') END)`,
    [id, webhook.id, event_type, formatPayload(webhook.preset, event_type, data), status, status],
  );
  return id;
}

/** What an event says, with the custom fields of what it is about, if that has any. */
function withFieldsOf(data: Record<string, unknown>): Record<string, unknown> {
  const [table, id] = data.quote_id
    ? ["quotes", data.quote_id]
    : data.invoice_id
      ? ["invoices", data.invoice_id]
      : ["customers", data.customer_id];
  if (typeof id !== "string") return data;
  const row = getDb().query(`SELECT custom_values FROM ${table} WHERE id = ?`).get(id);
  const { custom_fields } = withCustomFields(row ?? {});
  return Object.keys(custom_fields).length > 0 ? { ...data, custom_fields } : data;
}

/**
 * Tells every webhook that asked for the event. It is written down at once and
 * sent after the running work is over. Resolves when nothing is left to send
 * right now, which the caller need not wait for, and never throws.
 */
export function dispatchEvent(event_type: string, data: Record<string, unknown>): Promise<void> {
  try {
    const webhooks = getDb()
      .query(`SELECT ${COLUMNS} FROM outgoing_webhooks WHERE is_active = 1`)
      .all() as OutgoingWebhook[];
    const asked = webhooks.filter((webhook) => wants(webhook, event_type));
    if (asked.length === 0) return Promise.resolve();
    const payload = withFieldsOf(data);
    for (const webhook of asked) addDelivery(webhook, event_type, payload, "pending");
    const workspace = getCurrentTenantId();
    return Promise.all(asked.map((webhook) => sendWaiting(workspace, webhook.id))).then(() => {});
  } catch (err) {
    logger.error({ err, event_type }, "Could not queue a webhook event");
    return Promise.resolve();
  }
}

function wants(webhook: OutgoingWebhook, event_type: string): boolean {
  try {
    return (JSON.parse(webhook.events) as string[]).includes(event_type);
  } catch {
    return false;
  }
}

/** Clears the log, and sends nothing. */
export function deleteOldDeliveries(): void {
  getDb().run("DELETE FROM webhook_deliveries WHERE created_at < datetime('now', ?)", [
    `-${DELIVERY_DAYS} days`,
  ]);
}

/** The hourly job: gives up on what waits too long, clears the log and sends what is due. */
export function tickWebhooks(): void {
  const db = getDb();
  const { changes } = db.run(
    `UPDATE webhook_deliveries
     SET status = 'failed', error_message = 'not delivered in time', next_attempt_at = NULL
     WHERE status = 'pending' AND created_at <= datetime('now', ?)`,
    [GIVE_UP_AFTER],
  );
  if (changes > 0) webhookDeliveriesTotal.inc({ status: "failed" }, changes);
  deleteOldDeliveries();
  const waiting = db
    .query("SELECT DISTINCT webhook_id FROM webhook_deliveries WHERE status = 'pending'")
    .all() as Array<{ webhook_id: string }>;
  for (const { webhook_id } of waiting) void sendWaiting(getCurrentTenantId(), webhook_id);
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
  return retryDelivery(addDelivery(webhook, TEST_EVENT, data, "failed"));
}

/**
 * Sends a delivery again right now, as it was, to where its webhook points
 * today. One that waits for its next attempt goes on waiting if this one fails.
 */
export async function retryDelivery(deliveryId: string): Promise<WebhookDelivery | null> {
  const target = getDb().query(`${TARGET} WHERE d.id = ?`).get(deliveryId) as DeliveryTarget | null;
  if (!target) return null;
  recordAttempt(target.id, await send(target));
  return getDelivery(deliveryId);
}

/** What a request needs. */
interface DeliveryTarget {
  id: string;
  payload: string | null;
  url: string;
  secret: string;
}

const TARGET = `SELECT d.id, d.payload, w.url, w.secret
  FROM webhook_deliveries d JOIN outgoing_webhooks w ON w.id = d.webhook_id`;

interface Attempt {
  status_code: number | null;
  response_body: string | null;
  error: string | null;
}

async function send({ id, payload, url, secret }: DeliveryTarget): Promise<Attempt> {
  const body = payload ?? "{}";
  try {
    // The receiver's answer is stored and shown back, so the address is
    // checked again on every send and a redirect is never followed: a URL
    // that answers 302 toward an internal address gets its 302 logged instead.
    const res = await safeFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Inkvoice-Signature": `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`,
        // The same on every attempt, so a receiver can tell a repeat.
        "X-Inkvoice-Delivery": id,
      },
      body,
      timeoutMs: 10_000,
    });
    const response_body = await readBody(res, RESPONSE_BODY_LIMIT, { truncate: true });
    return { status_code: res.status, response_body, error: null };
  } catch (err) {
    logger.warn({ err, delivery_id: id }, "Outgoing webhook delivery failed");
    return { status_code: null, response_body: null, error: publicFetchError(err) };
  }
}

/** Writes down how an attempt went and, for a pending delivery, when the next one is due. */
function recordAttempt(id: string, { status_code, response_body, error }: Attempt): void {
  const delivery = getDelivery(id);
  if (!delivery) return;
  const attempts = delivery.attempt_count + 1;
  const delivered = status_code !== null && status_code >= 200 && status_code < 300;
  // The next attempt would be redirected as well, and some receivers do their
  // work first and redirect then, as a Google Apps Script does.
  const redirected = status_code !== null && status_code >= 300 && status_code < 400;
  const wait =
    delivered || redirected || delivery.status !== "pending"
      ? undefined
      : RETRY_AFTER_SECONDS[attempts - 1];
  const status = delivered ? "delivered" : wait ? "pending" : "failed";
  getDb().run(
    `UPDATE webhook_deliveries
     SET status = ?, attempt_count = ?, status_code = ?, response_body = ?, error_message = ?,
         next_attempt_at = CASE WHEN ? THEN datetime('now', ?) END
     WHERE id = ?`,
    [
      status,
      attempts,
      status_code,
      response_body,
      error,
      wait ? 1 : 0,
      `+${wait ?? 0} seconds`,
      id,
    ],
  );
  webhookDeliveriesTotal.inc({ status: status === "pending" ? "retried" : status });
}

/** Runs `work` on a workspace's database, or returns null when nothing may be sent for it. */
type DatabaseAccess = <T>(workspace: string | undefined, work: () => T) => T | null;
const onlyDatabase: DatabaseAccess = (_, work) => work();
let inDatabase = onlyDatabase;

/**
 * Extension point: a deployment with a database per workspace says how to reach
 * one. A loop asks for it at every step, as a request can take seconds and the
 * next one can be due in an hour.
 */
export function setWebhookDatabaseAccess(access: DatabaseAccess | null): void {
  inDatabase = access ?? onlyDatabase;
}

/** The loops that are sending now, and the timers of those that wait, by workspace and webhook. */
const loops = new Map<string, Promise<void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Starts the loop of a webhook, unless it runs already. Resolves when it has nothing to send right now. */
function sendWaiting(workspace: string | undefined, webhookId: string): Promise<void> {
  const key = `${workspace ?? ""}/${webhookId}`;
  const running = loops.get(key);
  if (running) return running;
  clearTimeout(timers.get(key));
  timers.delete(key);
  // Not before the running synchronous work is over: it may roll its rows back.
  const loop = Promise.resolve()
    .then(() => sendAllDue(key, workspace, webhookId))
    .catch((err) => logger.error({ err, webhook_id: webhookId }, "Webhook delivery error"));
  loops.set(key, loop);
  return loop;
}

async function sendAllDue(
  key: string,
  workspace: string | undefined,
  webhookId: string,
): Promise<void> {
  try {
    for (;;) {
      const next = inDatabase(workspace, () => nextDelivery(webhookId));
      if (!next || next.wait > TIMER_SECONDS) return;
      if (next.wait > 0) {
        const timer = setTimeout(() => void sendWaiting(workspace, webhookId), next.wait * 1000);
        timer.unref();
        timers.set(key, timer);
        return;
      }
      const attempt = await send(next);
      inDatabase(workspace, () => recordAttempt(next.id, attempt));
    }
  } finally {
    // Together with the last look at the rows, so an event finds either this
    // loop still looking or no loop.
    loops.delete(key);
  }
}

/** The webhook's next delivery, and in how many seconds it is due. */
function nextDelivery(webhookId: string): (DeliveryTarget & { wait: number }) | null {
  // By rowid: created_at only has seconds.
  return getDb()
    .query(
      `SELECT *, MAX(0, COALESCE(unixepoch(next_attempt_at) - unixepoch('now'), 0)) AS wait
       FROM (SELECT d.rowid AS nr, d.next_attempt_at, d.id, d.payload, w.url, w.secret
             FROM webhook_deliveries d JOIN outgoing_webhooks w ON w.id = d.webhook_id
             WHERE d.webhook_id = ? AND d.status = 'pending' AND w.is_active = 1
               AND d.created_at > datetime('now', ?))
       ORDER BY wait, nr LIMIT 1`,
    )
    .get(webhookId, GIVE_UP_AFTER) as (DeliveryTarget & { wait: number }) | null;
}
