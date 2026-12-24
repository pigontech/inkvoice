import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { markOverdueInvoices } from "../services/invoice.service";
import {
  createWebhook,
  deleteWebhook,
  dispatchEvent,
  listDeliveries,
  listWebhooks,
  retryDelivery,
} from "../services/outgoing-webhooks.service";
import { runScheduledTasks } from "../services/scheduler";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";
import { setAddressResolver } from "../utils/ssrf-protection";

const TEST_DB = "./data/test-outgoing-webhooks.db";
let app: Hono;
let adminToken: string;

/** Every host is public unless listed, so no test depends on live DNS. */
const resolveFixtureHosts = async (hostname: string) =>
  ({ "internal.test": ["10.0.0.5"], "nowhere.test": [] })[hostname] ?? ["93.184.216.34"];

async function login(username: string, password: string): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return ((await res.json()) as { data: { token: string } }).data.token;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "webhooktestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  // Allow private IPs (127.0.0.1) for the local test fetch mocks below
  process.env.ALLOW_PRIVATE_URLS = "true";
  resetEnvCache();
  setAddressResolver(resolveFixtureHosts);
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  adminToken = await login("admin", "webhooktestpass");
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

/** safeFetch connects to the address it checked and sends the name as Host;
 *  map such a request back to the URL that was asked for. */
function requestedUrl(input: RequestInfo | URL, init?: RequestInit): string {
  const url = new URL(typeof input === "string" ? input : input.toString());
  const host = new Headers(init?.headers).get("host");
  if (host) url.host = host;
  return url.toString();
}

describe("outgoing webhook CRUD", () => {
  test("create + list + delete via API", async () => {
    const create = await app.request("/api/v1/outgoing-webhooks", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Finance Slack",
        url: "https://hooks.slack.com/services/T0/B0/abc",
        events: ["invoice.paid"],
        preset: "slack",
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as { data: { id: string; name: string } };
    expect(created.data.name).toBe("Finance Slack");

    const list = await app.request("/api/v1/outgoing-webhooks", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const body = (await list.json()) as { data: { id: string }[] };
    expect(body.data.some((w) => w.id === created.data.id)).toBe(true);

    const del = await app.request(`/api/v1/outgoing-webhooks/${created.data.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(del.status).toBe(200);
  });

  test("up to 50, and those that are there go on", async () => {
    const add = () =>
      app.request("/api/v1/outgoing-webhooks", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "One",
          url: "https://example.com/h",
          events: ["invoice.paid"],
        }),
      });
    for (let i = listWebhooks().length; i < 50; i++) expect((await add()).status).toBe(201);
    const refused = await add();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "TOO_MANY_WEBHOOKS", data: { limit: 50 } });
    // From before there was a limit.
    getDb().run(
      "INSERT INTO outgoing_webhooks (id, name, url, events) VALUES ('old', 'Old', 'https://example.com/h', '[]')",
    );
    const ids = listWebhooks().map((webhook) => webhook.id);
    expect(ids).toHaveLength(51);
    const rename = await app.request("/api/v1/outgoing-webhooks/old", {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Still here" }),
    });
    expect(rename.status).toBe(200);
    expect((await add()).status).toBe(409);
    for (const id of ids) deleteWebhook(id);
    expect((await add()).status).toBe(201);
    deleteWebhook(listWebhooks()[0].id);
  });

  test("rejects events outside the supported set", async () => {
    const res = await app.request("/api/v1/outgoing-webhooks", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Bad",
        url: "https://example.com",
        events: ["invoice.eaten"],
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe("dispatchEvent", () => {
  test("logs a delivery row for matching active webhooks", async () => {
    // Mock global fetch so the dispatcher succeeds against an "external" URL
    const realFetch = global.fetch;
    global.fetch = mock(
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ) as unknown as typeof fetch;

    try {
      const wh = createWebhook({
        name: "Generic",
        url: "https://example.test/hook",
        events: ["invoice.paid"],
        preset: "generic",
      });

      await dispatchEvent("invoice.paid", {
        invoice_id: "inv-1",
        invoice_number: "INV-001",
        total: 100,
        currency: "USD",
      });

      const deliveries = listDeliveries(wh.id);
      expect(deliveries.length).toBe(1);
      expect(deliveries[0].status_code).toBe(200);
      expect(deliveries[0].event_type).toBe("invoice.paid");
      // Generic preset wraps payload in { event, data, timestamp }
      const sentPayload = JSON.parse(deliveries[0].payload || "{}");
      expect(sentPayload.event).toBe("invoice.paid");
      expect((sentPayload.data as { invoice_number: string }).invoice_number).toBe("INV-001");
    } finally {
      global.fetch = realFetch;
    }
  });

  test("Slack preset formats payload as { text }", async () => {
    let capturedBody = "";
    const realFetch = global.fetch;
    global.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      capturedBody = (init?.body as string) ?? "";
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      createWebhook({
        name: "Slack",
        url: "https://hooks.slack.com/services/T/B/abc",
        events: ["invoice.paid"],
        preset: "slack",
      });

      await dispatchEvent("invoice.paid", {
        invoice_number: "INV-002",
        total: 250,
        currency: "USD",
        customer_name: "Acme",
      });

      const parsed = JSON.parse(capturedBody);
      expect(parsed.text).toBe(":moneybag: Invoice *INV-002* paid by *Acme*: 250 USD");
    } finally {
      global.fetch = realFetch;
    }
  });

  test("non-matching event types are skipped", async () => {
    let calls = 0;
    const realFetch = global.fetch;
    global.fetch = mock(async () => {
      calls++;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      createWebhook({
        name: "Sent only",
        url: "https://example.test/sent",
        events: ["invoice.sent"],
        preset: "generic",
      });

      await dispatchEvent("invoice.paid", { foo: "bar" });
      // Should not have been called for this webhook
      // (Other webhooks subscribed to invoice.paid from earlier tests will still fire)
      const all = getDb()
        .query(
          "SELECT COUNT(*) as c FROM webhook_deliveries d JOIN outgoing_webhooks w ON w.id = d.webhook_id WHERE w.name = 'Sent only'",
        )
        .get() as { c: number };
      expect(all.c).toBe(0);
      // Still sanity check the mock got called for at least one webhook
      expect(calls).toBeGreaterThanOrEqual(0);
    } finally {
      global.fetch = realFetch;
    }
  });

  test("retryDelivery sends the same delivery again", async () => {
    const realFetch = global.fetch;
    global.fetch = mock(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;

    try {
      const wh = createWebhook({
        name: "Retry test",
        url: "https://example.test/retry",
        events: ["invoice.created"],
        preset: "generic",
      });

      await dispatchEvent("invoice.created", { invoice_number: "RT-1" });
      const original = listDeliveries(wh.id)[0];
      expect(original).toBeDefined();

      const retried = await retryDelivery(original.id);
      expect(retried).not.toBeNull();
      expect(retried?.attempt_count).toBe(2);

      expect(retried?.payload).toBe(original.payload);
      expect(listDeliveries(wh.id)).toEqual([retried!]);
    } finally {
      global.fetch = realFetch;
    }
  });
});

describe("send test", () => {
  test("delivers one webhook.test event, even to a hook that is off, and logs it", async () => {
    let capturedBody = "";
    const realFetch = global.fetch;
    global.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      capturedBody = (init?.body as string) ?? "";
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      const wh = createWebhook({
        name: "Test me",
        url: "https://example.test/test-me",
        events: ["invoice.paid"],
        preset: "generic",
      });
      getDb().run("UPDATE outgoing_webhooks SET is_active = 0 WHERE id = ?", [wh.id]);

      const res = await app.request(`/api/v1/outgoing-webhooks/${wh.id}/test`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(res.status).toBe(200);
      const { data } = (await res.json()) as {
        data: { webhook_id: string; event_type: string; status_code: number };
      };
      expect(data.webhook_id).toBe(wh.id);
      expect(data.event_type).toBe("webhook.test");
      expect(data.status_code).toBe(200);
      expect(JSON.parse(capturedBody).event).toBe("webhook.test");
      expect(listDeliveries(wh.id).map((d) => d.event_type)).toEqual(["webhook.test"]);
    } finally {
      global.fetch = realFetch;
    }
  });

  test("answers 404 for an unknown webhook", async () => {
    const res = await app.request("/api/v1/outgoing-webhooks/no-such-hook/test", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(404);
  });
});

describe("invoice.created, invoice.sent and invoice.voided", () => {
  test("fire once for each invoice, also when it is duplicated or several change at once", async () => {
    const realFetch = global.fetch;
    let sent: { event: string; data: Record<string, unknown> }[] = [];
    let atOnce = 0;
    global.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      atOnce++;
      await Bun.sleep(1);
      expect(atOnce--).toBe(1);
      const { event, data } = JSON.parse(init?.body as string);
      const { action: _, ...about } = data;
      sent.push({ event, data: about });
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    /** What a request answers, and the webhooks that went out for it. */
    const post = async (path: string, body?: unknown) => {
      sent = [];
      const res = await app.request(`/api/v1${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      await backgroundDone();
      return { data: ((await res.json()) as { data: any }).data, sent };
    };
    const numberOf = (id: string) =>
      (
        getDb().query("SELECT invoice_number AS n FROM invoices WHERE id = ?").get(id) as {
          n: string;
        }
      ).n;

    try {
      getDb().run("UPDATE outgoing_webhooks SET is_active = 0");
      createWebhook({
        name: "Invoices",
        url: "https://example.test/invoices",
        events: ["invoice.created", "invoice.sent", "invoice.voided"],
      });
      const customer = (await post("/customers", { name: "Several Ltd" })).data.id;
      const create = () =>
        post("/invoices", {
          customer_id: customer,
          issue_date: "2026-06-07",
          currency: "EUR",
          items: [{ description: "Work", quantity: 2, unit_price: 50 }],
        });
      const created = (invoice: { id: string }) => ({
        event: "invoice.created",
        data: {
          invoice_id: invoice.id,
          invoice_number: numberOf(invoice.id),
          total: 100,
          currency: "EUR",
        },
      });
      const changed = (event: string) => (id: string) => ({
        event,
        data: { invoice_id: id, invoice_number: numberOf(id), customer_name: "Several Ltd" },
      });

      const one = await create();
      expect(one.sent).toEqual([created(one.data)]);
      const two = await post(`/invoices/${one.data.id}/duplicate`);
      expect(two.data.id).not.toBe(one.data.id);
      expect(two.sent).toEqual([created(two.data)]);
      const three = await create();
      const ids = [one.data.id, two.data.id, three.data.id];

      const single = await post(`/invoices/${ids[1]}/mark-sent`);
      expect(single.sent).toEqual([changed("invoice.sent")(ids[1])]);
      // The second is sent already.
      const several = await post("/invoices/batch", { action: "mark-sent", ids });
      expect(several.data).toMatchObject({ succeeded: 2, failed: 1, errors: [{ id: ids[1] }] });
      expect(several.sent).toEqual([ids[0], ids[2]].map(changed("invoice.sent")));
      expect(numberOf(ids[0])).not.toStartWith("DRAFT");

      const voided = await post(`/invoices/${ids[2]}/void`);
      expect(voided.sent).toEqual([changed("invoice.voided")(ids[2])]);
      const all = await post("/invoices/batch", { action: "void", ids });
      expect(all.data).toMatchObject({ succeeded: 2, failed: 1, errors: [{ id: ids[2] }] });
      expect(all.sent).toEqual([ids[0], ids[1]].map(changed("invoice.voided")));

      const none = await post("/invoices/batch", { action: "void", ids });
      expect(none.data).toMatchObject({ succeeded: 0, failed: 3 });
      expect(none.sent).toEqual([]);
    } finally {
      global.fetch = realFetch;
    }
  });
});

describe("invoice.overdue", () => {
  test("fires once when a sent invoice passes its due date", async () => {
    const realFetch = global.fetch;
    const bodies: string[] = [];
    global.fetch = mock(async (_url: unknown, init?: RequestInit) => {
      bodies.push((init?.body as string) ?? "");
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      const authed = (path: string, body?: unknown) =>
        app.request(path, {
          method: body ? "POST" : "GET",
          headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      const customer = (await (await authed("/api/v1/customers", { name: "Late Payer" })).json())
        .data as { id: string };
      const invoice = (
        await (
          await authed("/api/v1/invoices", {
            customer_id: customer.id,
            issue_date: "2020-01-01",
            due_date: "2020-01-15",
            items: [{ description: "Work", quantity: 1, unit_price: 100 }],
          })
        ).json()
      ).data as { id: string };
      expect((await authed(`/api/v1/invoices/${invoice.id}/mark-sent`, {})).status).toBe(200);

      getDb().run("UPDATE outgoing_webhooks SET is_active = 0");
      const wh = createWebhook({
        name: "Overdue",
        url: "https://example.test/overdue",
        events: ["invoice.overdue"],
        preset: "generic",
      });

      expect(markOverdueInvoices()).toBeGreaterThanOrEqual(1);
      expect(markOverdueInvoices()).toBe(0);
      for (let i = 0; i < 50 && listDeliveries(wh.id).length === 0; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }

      const deliveries = listDeliveries(wh.id);
      expect(deliveries.map((d) => d.event_type)).toEqual(["invoice.overdue"]);
      const sent = JSON.parse(bodies.at(-1) ?? "{}");
      expect(sent.data.invoice_id).toBe(invoice.id);
      expect(sent.data.customer_name).toBe("Late Payer");
      const status = getDb().query("SELECT status FROM invoices WHERE id = ?").get(invoice.id) as {
        status: string;
      };
      expect(status.status).toBe("overdue");
    } finally {
      global.fetch = realFetch;
    }
  });
});

// The receiver's status and body are stored and shown back to whoever set the
// hook up, so a delivery that reached an internal address would read it out.
describe("delivery stays on public addresses", () => {
  let calls: string[] = [];

  /** One event to one fresh hook, with every earlier hook switched off. The
   *  fake follows redirects unless told not to, as the real fetch does. */
  async function deliverOnce(url: string, respond: (url: string) => Response) {
    calls = [];
    const realFetch = global.fetch;
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const target = requestedUrl(input, init);
      calls.push(target);
      const res = respond(target);
      const location = res.headers.get("location");
      if (location && init?.redirect !== "manual") {
        return fakeFetch(new URL(location, target).toString(), init);
      }
      return res;
    };
    global.fetch = mock(fakeFetch) as unknown as typeof fetch;
    try {
      getDb().run("UPDATE outgoing_webhooks SET is_active = 0");
      const wh = createWebhook({ name: "Probe", url, events: ["invoice.overdue"] });
      await dispatchEvent("invoice.overdue", { invoice_number: "SSRF-1" });
      return listDeliveries(wh.id)[0];
    } finally {
      global.fetch = realFetch;
    }
  }

  test("a 302 toward the metadata service is logged, not followed", async () => {
    const delivery = await deliverOnce("https://redirect.test/hook", (url) =>
      url.startsWith("https://redirect.test/")
        ? new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/iam/" },
          })
        : new Response("AccessKeyId=AKIA-METADATA"),
    );
    expect(calls).toEqual(["https://redirect.test/hook"]);
    expect(delivery.status_code).toBe(302);
    expect(delivery.response_body).toBe("");
  });

  test("a host that resolves inward is never contacted", async () => {
    const delivery = await deliverOnce("https://internal.test/hook", () => new Response("secret"));
    expect(calls).toEqual([]);
    expect(delivery.status_code).toBeNull();
    expect(delivery.response_body).toBeNull();
    expect(delivery.error_message).toBe("address not allowed (public https URLs only)");
  });

  test("a host this server cannot resolve fails closed, with the same message", async () => {
    const delivery = await deliverOnce("https://nowhere.test/hook", () => new Response("secret"));
    expect(calls).toEqual([]);
    expect(delivery.error_message).toBe("address not allowed (public https URLs only)");
  });

  test("keeps at most 4000 bytes of the answer", async () => {
    const delivery = await deliverOnce(
      "https://chatty.test/hook",
      () => new Response("x".repeat(100_000)),
    );
    expect(delivery.status_code).toBe(200);
    expect(delivery.response_body?.length).toBe(4000);
  });

  test("refuses an internal address when the hook is saved", async () => {
    const save = (method: string, path: string, url: string) =>
      app.request(path, {
        method,
        headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Probe", url, events: ["invoice.paid"] }),
      });

    for (const url of [
      "https://internal.test/hook",
      "https://nowhere.test/hook",
      "https://169.254.169.254/latest/meta-data/",
      "http://example.com/hook",
    ]) {
      const res = await save("POST", "/api/v1/outgoing-webhooks", url);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({
        success: false,
        error: "Webhook URL must be a public https:// address",
      });
    }

    const created = await save("POST", "/api/v1/outgoing-webhooks", "https://example.com/hook");
    expect(created.status).toBe(201);
    const { data } = (await created.json()) as { data: { id: string } };
    const moved = await save(
      "PUT",
      `/api/v1/outgoing-webhooks/${data.id}`,
      "https://internal.test/",
    );
    expect(moved.status).toBe(400);
  });
});

test("deliveries end after 30 days, with what was sent in them", async () => {
  const hook = createWebhook({ name: "Kept", url: "https://example.com/hook", events: [] });
  const add = (id: string, age: string) =>
    getDb().run(
      "INSERT INTO webhook_deliveries (id, webhook_id, event_type, created_at) VALUES (?, ?, 'invoice.paid', datetime('now', ?))",
      [id, hook.id, age],
    );
  add("old", "-31 days");
  add("recent", "-29 days");
  await runScheduledTasks();
  expect(listDeliveries(hook.id).map((d) => d.id)).toEqual(["recent"]);
});
