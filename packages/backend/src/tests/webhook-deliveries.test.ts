// How outgoing webhooks are delivered: one event is one signed request, a
// failed one goes out again at its time with the same id, and nothing goes out
// for a change that was rolled back or a webhook that is off.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import {
  dispatchEvent,
  retryDelivery,
  setWebhookDatabaseAccess,
} from "../services/outgoing-webhooks.service";
import { runScheduledTasks } from "../services/scheduler";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";
import { setAddressResolver } from "../utils/ssrf-protection";

const TEST_DB = "./data/test-webhook-deliveries.db";
const SECRET = "s3cret";
const realFetch = globalThis.fetch;
let app: Hono;
let headers: Record<string, string> = {};

interface Call {
  host: string;
  headers: Headers;
  body: string;
  event: string;
  data: Record<string, unknown>;
}

interface Row {
  id: string;
  status: string;
  attempt_count: number;
  wait: number | null;
  status_code: number | null;
  error_message: string | null;
}

let calls: Call[] = [];
/** Answers a request by its host; 200 for a host that is not here. */
let answers: Record<string, () => Response | Promise<Response>> = {};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "webhookdeliverypass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  setAddressResolver(async () => ["93.184.216.34"]);
  app = createApp();
  const { id } = getDb().query("SELECT id FROM users").get() as { id: string };
  const token = await signToken({ sub: id, username: "admin", is_admin: true });
  headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
});

beforeEach(() => {
  calls = [];
  answers = {};
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Headers(init?.headers);
    const host = sent.get("host") ?? "";
    const body = String(init?.body);
    calls.push({ host, headers: sent, body, ...JSON.parse(body) });
    return (await answers[host]?.()) ?? new Response("ok");
  }) as typeof fetch;
  addWebhook("one");
});

afterEach(async () => {
  // A loop left over from one test must not send in the next.
  getDb().run("DELETE FROM outgoing_webhooks");
  await Bun.sleep(20);
  globalThis.fetch = realFetch;
});

afterAll(() => {
  setAddressResolver(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

/** A webhook at https://<id>.test. */
const addWebhook = (id: string) =>
  getDb().run(
    `INSERT INTO outgoing_webhooks (id, name, url, events, secret)
     VALUES (?, ?, ?, '["invoice.paid"]', ?)`,
    [id, id, `https://${id}.test/hook`, SECRET],
  );

const fire = (...numbers: number[]) =>
  Promise.all(numbers.map((n) => dispatchEvent("invoice.paid", { n })));

/** The deliveries, with the seconds until the next attempt to the nearest ten. */
const rows = () =>
  getDb()
    .query(
      `SELECT id, status, attempt_count, status_code, error_message,
              round((unixepoch(next_attempt_at) - unixepoch('now')) / 10.0) * 10 AS wait
       FROM webhook_deliveries ORDER BY rowid`,
    )
    .all() as Row[];

const dueNow = () =>
  getDb().run(
    "UPDATE webhook_deliveries SET next_attempt_at = datetime('now') WHERE status = 'pending'",
  );

const sentNumbers = (host = "one.test") =>
  calls.filter((c) => c.host === host).map((c) => c.data.n);

const no = () => new Response("no", { status: 500 });

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: ((await res.json()) as { data?: any }).data };
};

async function until(done: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error("It did not happen in time");
    await Bun.sleep(5);
  }
}

test("a request is signed with the webhook's secret and says what it is", async () => {
  await fire(1);
  const [{ headers: sent, body, event, data }] = calls;
  const signature = crypto.createHmac("sha256", SECRET).update(body).digest("hex");
  expect(sent.get("X-Inkvoice-Signature")).toBe(`sha256=${signature}`);
  expect(sent.get("X-Inkvoice-Delivery")).toBe(rows()[0].id);
  expect({ event, data }).toEqual({
    event: "invoice.paid",
    data: { n: 1, action: "invoice.paid" },
  });
});

describe("one event is one request", () => {
  test("five at once go out in order, one at a time", async () => {
    let open = 0;
    answers["one.test"] = async () => {
      expect(++open).toBe(1);
      await Bun.sleep(1);
      open--;
      return new Response("ok");
    };
    await fire(1, 2, 3, 4, 5);
    expect(sentNumbers()).toEqual([1, 2, 3, 4, 5]);
    expect(calls.map((c) => c.headers.get("X-Inkvoice-Delivery"))).toEqual(rows().map((r) => r.id));
    expect(rows().every((r) => r.status === "delivered" && r.attempt_count === 1)).toBe(true);
  });

  test("one that comes while another is on its way goes out after it", async () => {
    let answer = (_: Response) => {};
    answers["one.test"] = () => new Promise<Response>((resolve) => (answer = resolve));
    void fire(1);
    await until(() => calls.length === 1);
    const others = fire(2, 3);
    await Bun.sleep(20);
    expect(sentNumbers()).toEqual([1]);
    answers = {};
    answer(new Response("ok"));
    await others;
    expect(sentNumbers()).toEqual([1, 2, 3]);
  });

  test("nothing goes out for a change that was rolled back", async () => {
    const change = getDb().transaction(() => {
      void fire(1);
      throw new Error("no");
    });
    expect(change).toThrow("no");
    await Bun.sleep(20);
    expect(calls).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("a receiver that does not answer holds up only itself", async () => {
    addWebhook("dead");
    let answer = (_: Response) => {};
    answers["dead.test"] = () => new Promise<Response>((resolve) => (answer = resolve));
    void fire(1, 2);
    await until(() => sentNumbers().length === 2);
    expect(sentNumbers("dead.test")).toEqual([1]);
    answers = {};
    answer(new Response("ok"));
  });
});

describe("a failed delivery", () => {
  beforeEach(() => {
    answers["one.test"] = no;
  });

  test("goes out again at its time, the same as before", async () => {
    await fire(1);
    expect(rows()).toMatchObject([
      { status: "pending", attempt_count: 1, status_code: 500, wait: 30 },
    ]);
    await runScheduledTasks();
    await Bun.sleep(20);
    expect(calls).toHaveLength(1);

    answers = {};
    dueNow();
    await runScheduledTasks();
    await until(() => rows()[0].status === "delivered");
    expect(rows()).toMatchObject([{ attempt_count: 2, status_code: 200, wait: null }]);
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toBe(calls[0].body);
    for (const name of ["X-Inkvoice-Delivery", "X-Inkvoice-Signature"]) {
      expect(calls[1].headers.get(name)).toBe(calls[0].headers.get(name));
    }
  });

  test("does not wait for the hourly run when its time comes sooner", async () => {
    await fire(1);
    answers = {};
    getDb().run("UPDATE webhook_deliveries SET next_attempt_at = datetime('now', '+1 seconds')");
    await runScheduledTasks();
    await Bun.sleep(20);
    expect(calls).toHaveLength(1);
    await until(() => calls.length === 2, 2500);
  });

  test("has six attempts, the last one a day after the fifth", async () => {
    await fire(1);
    const waits: Array<number | null> = [];
    for (let attempt = 1; attempt <= 6; attempt++) {
      await until(() => rows()[0].attempt_count === attempt);
      waits.push(rows()[0].wait);
      dueNow();
      await runScheduledTasks();
    }
    await Bun.sleep(20);
    expect(waits).toEqual([30, 300, 3600, 21600, 86400, null]);
    expect(calls).toHaveLength(6);
    expect(rows()[0].status).toBe("failed");
  });

  test("that was redirected is not sent again by itself", async () => {
    answers["one.test"] = () =>
      new Response(null, { status: 302, headers: { Location: "https://two.test/done" } });
    await fire(1);
    expect(rows()).toMatchObject([
      { status: "failed", attempt_count: 1, status_code: 302, wait: null },
    ]);
    expect(calls.map((c) => c.host)).toEqual(["one.test"]);
  });

  test("is given up after two days", async () => {
    await fire(1);
    getDb().run("UPDATE webhook_deliveries SET created_at = datetime('now', '-49 hours')");
    dueNow();
    await runScheduledTasks();
    await Bun.sleep(20);
    expect(calls).toHaveLength(1);
    expect(rows()).toMatchObject([
      { status: "failed", wait: null, error_message: "not delivered in time" },
    ]);
  });

  test("can be sent again by hand, without losing its place", async () => {
    await fire(1);
    const [{ id }] = rows();
    expect(await retryDelivery(id)).toMatchObject({ id, status: "pending", attempt_count: 2 });
    expect(rows()[0].wait).toBe(300);
    getDb().run("UPDATE webhook_deliveries SET status = 'failed', next_attempt_at = NULL");
    expect(await retryDelivery(id)).toMatchObject({ status: "failed", attempt_count: 3 });
    answers = {};
    expect(await retryDelivery(id)).toMatchObject({ status: "delivered", attempt_count: 4 });
    expect(new Set(calls.map((c) => c.body)).size).toBe(1);
  });
});

test("a webhook that is off gets what waits once it is on again, and nothing new", async () => {
  answers["one.test"] = no;
  await fire(1);
  answers = {};
  expect((await call("PUT", "/outgoing-webhooks/one", { is_active: false })).status).toBe(200);
  await fire(2);
  dueNow();
  await runScheduledTasks();
  await Bun.sleep(20);
  expect(calls).toHaveLength(1);

  expect((await call("PUT", "/outgoing-webhooks/one", { is_active: true })).status).toBe(200);
  await until(() => calls.length === 2);
  expect(sentNumbers()).toEqual([1, 1]);
});

test("a deployment with many databases says where a delivery is, or that nothing may be sent", async () => {
  let allowed = false;
  setWebhookDatabaseAccess((_, work) => (allowed ? work() : null));
  try {
    await fire(1);
    expect(calls).toHaveLength(0);
    expect(rows()).toMatchObject([{ status: "pending", attempt_count: 0 }]);
    allowed = true;
    await fire(2);
    expect(sentNumbers()).toEqual([1, 2]);
  } finally {
    setWebhookDatabaseAccess(null);
  }
});

test("the secret is shown when it is made and never again", async () => {
  const created = await call("POST", "/outgoing-webhooks", {
    name: "Books",
    url: "https://books.test/hook",
    events: ["payment.received"],
  });
  expect(created.status).toBe(201);
  const { id, secret } = created.data;
  expect(secret).toMatch(/^[0-9a-f]{64}$/);
  const changed = await call("PUT", `/outgoing-webhooks/${id}`, { name: "Ledger" });
  const list = await call("GET", "/outgoing-webhooks");
  expect(changed.data.name).toBe("Ledger");
  expect(JSON.stringify([changed.data, list.data])).not.toContain("secret");

  const renewed = await call("POST", `/outgoing-webhooks/${id}/secret`);
  expect(renewed.data.secret).toMatch(/^[0-9a-f]{64}$/);
  expect(renewed.data.secret).not.toBe(secret);
  await call("POST", `/outgoing-webhooks/${id}/test`);
  expect(calls[0].headers.get("X-Inkvoice-Signature")).toBe(
    `sha256=${crypto.createHmac("sha256", renewed.data.secret).update(calls[0].body).digest("hex")}`,
  );
  expect((await call("POST", "/outgoing-webhooks/none/secret")).status).toBe(404);
});

test("an event says the custom fields of the invoice, or of the new customer", async () => {
  getDb().run(`UPDATE outgoing_webhooks SET events = '["customer.created","invoice.created"]'`);
  await call("POST", "/custom-fields", { place: "customer", label: "Region", type: "text" });
  await call("POST", "/custom-fields", { place: "document", label: "Project", type: "text" });
  const { id } = (
    await call("POST", "/customers", { name: "Ada Ltd", custom_fields: { region: "North" } })
  ).data;
  await call("POST", "/invoices", {
    customer_id: id,
    issue_date: "2026-12-01",
    custom_fields: { project: "Bridge" },
    items: [{ description: "Work", quantity: 1, unit_price: 100 }],
  });
  await until(() => calls.length === 2);
  expect(calls.map((c) => [c.event, c.data.custom_fields])).toEqual([
    ["customer.created", { region: "North" }],
    ["invoice.created", { project: "Bridge" }],
  ]);
});

test("a new customer and each payment are events, a customer's used credit is not", async () => {
  getDb().run(`UPDATE outgoing_webhooks
    SET events = '["customer.created","payment.received","invoice.paid"]'`);
  const customer = (await call("POST", "/customers", { name: "Ada Ltd" })).data;
  await until(() => calls.length === 1);
  expect(calls[0]).toMatchObject({
    event: "customer.created",
    data: { customer_id: customer.id, customer_name: "Ada Ltd" },
  });
  const invoice = (
    await call("POST", "/invoices", {
      customer_id: customer.id,
      issue_date: "2026-12-01",
      currency: "EUR",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    })
  ).data;
  await call("POST", `/invoices/${invoice.id}/mark-sent`);
  const { invoice_number } = (await call("GET", `/invoices/${invoice.id}`)).data;
  const pay = (amount: number) =>
    call("POST", `/invoices/${invoice.id}/payments`, { amount, payment_date: "2026-12-05" });

  calls = [];
  await pay(40);
  await pay(60);
  await backgroundDone();
  expect(calls.map((c) => c.event)).toEqual([
    "payment.received",
    "payment.received",
    "invoice.paid",
  ]);
  expect(calls[0].data).toEqual({
    payment_id: expect.any(String),
    invoice_id: invoice.id,
    invoice_number,
    amount: 40,
    currency: "EUR",
    method: expect.any(String),
    payment_date: "2026-12-05",
    payment_group_id: null,
    surcharge_amount: 0,
    customer_name: "Ada Ltd",
    action: "payment.received",
  });

  const { paymentMade } = await import("../services/payment-follow-up.service");
  const { data } = await call("GET", `/invoices/${invoice.id}/payments`);
  calls = [];
  const payment = { ...data[0], method: "credit" };
  paymentMade({ invoiceId: invoice.id, payment, settled: false }, {});
  await backgroundDone();
  expect(calls).toEqual([]);
});

test("a payment for several invoices is one event per invoice, each with its share", async () => {
  getDb().run(`UPDATE outgoing_webhooks SET events = '["payment.received","invoice.paid"]'`);
  const customer = (await call("POST", "/customers", { name: "Ada Ltd" })).data;
  const invoices: string[] = [];
  for (const unit_price of [100, 60]) {
    const { id } = (
      await call("POST", "/invoices", {
        customer_id: customer.id,
        issue_date: "2026-12-01",
        items: [{ description: "Work", quantity: 1, unit_price }],
      })
    ).data;
    await call("POST", `/invoices/${id}/mark-sent`);
    invoices.push(id);
  }
  calls = [];
  const [full, part] = invoices;
  const made = await call("POST", "/invoices/group-payments", {
    payment_date: "2026-12-05",
    allocations: [
      { invoice_id: full, amount: 100 },
      { invoice_id: part, amount: 45 },
    ],
  });
  expect(made.status).toBe(201);
  await backgroundDone();
  const { payment_group_id } = made.data;
  expect(payment_group_id).toMatch(/^[0-9a-f]{32}$/);
  const events = calls.map(({ event, data }) => [
    event,
    data.invoice_id ?? data.id,
    data.amount,
    data.payment_group_id,
  ]);
  expect(events.filter(([event]) => event === "payment.received")).toEqual([
    ["payment.received", full, 100, payment_group_id],
    ["payment.received", part, 45, payment_group_id],
  ]);
  expect(events.filter(([event]) => event === "invoice.paid").map(([, id]) => id)).toEqual([full]);
});
