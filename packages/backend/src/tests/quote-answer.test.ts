// The business hears when a quote is accepted or rejected: in the bell, by
// webhook, and by email when the customer answered on the public page.

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { listActivity } from "../services/activity.service";
import { createCustomer, enableCustomerPortal } from "../services/customer.service";
import {
  type OutgoingEmail,
  type SendEmailResult,
  setFallbackMailSender,
} from "../services/email.service";
import { createWebhook, listDeliveries } from "../services/outgoing-webhooks.service";
import {
  createQuote,
  getQuote,
  publishQuote,
  recordQuoteSent,
  sendQuote,
} from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { backgroundDone } from "../utils/background";
import { resetEnvCache } from "../utils/env";
import { setAddressResolver } from "../utils/ssrf-protection";

const TEST_DB = "./data/test-quote-answer.db";
const previousEnv = {
  SMTP_HOST: process.env.SMTP_HOST,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL,
};
let app: Hono;
let token: string;
let sent: OutgoingEmail[] = [];
let answer: SendEmailResult = { success: true };
const fetchSpy = spyOn(globalThis, "fetch");

async function call(path: string, headers: Record<string, string> = {}, body?: string) {
  const res = await app.request(`/api/v1${path}`, { method: "POST", headers, body });
  const json = (await res.json()) as any;
  await backgroundDone();
  return { status: res.status, json };
}
const toBusiness = () => sent.filter((mail) => mail.to === "owner@business.example");
const toCustomer = () => sent.filter((mail) => mail.to !== "owner@business.example");
const signedIn = () => ({ Authorization: `Bearer ${token}` });

/** An open quote of 1,200 EUR and its public address. */
function openQuote(customerName = "Ada") {
  const { id } = createQuote({
    customer_id: createCustomer({ name: customerName, email: "ada@client.example" }).id,
    issue_date: "2026-12-01",
    currency: "EUR",
    items: [{ description: "Work", quantity: 12, unit_price: 100 }],
  });
  sendQuote(id);
  const { share_token, quote_number } = publishQuote(id)!;
  return { id, number: quote_number, link: `/public/quotes/${share_token}` };
}

const entries = (id: string) =>
  listActivity({ resource_type: "quote", page: 1, limit: 100 }).items.filter(
    (entry) => entry.resource_id === id,
  );

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.PUBLIC_BASE_URL = "https://billing.business.example";
  delete process.env.SMTP_HOST;
  resetEnvCache();
  setAddressResolver(async () => ["93.184.216.34"]);
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  setFallbackMailSender({
    isAvailable: async () => true,
    send: async (message) => {
      sent.push(message);
      return answer;
    },
  });
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

beforeEach(() => {
  sent = [];
  answer = { success: true };
  fetchSpy.mockReset();
  fetchSpy.mockImplementation((async () => new Response("ok")) as unknown as typeof fetch);
  getDb().run("DELETE FROM outgoing_webhooks");
  updateSettings({
    company_name: "Business",
    company_email: "owner@business.example",
    locale: "en-US",
    number_format: "",
    notify_on_quote_answer: "",
  });
});

afterAll(() => {
  fetchSpy.mockRestore();
  setAddressResolver(null);
  setFallbackMailSender(null);
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
});

const EVENTS = ["quote.accepted", "quote.rejected"];
const webhook = (preset: "generic" | "slack" = "generic") =>
  createWebhook({ name: preset, url: "https://example.test/hook", events: EVENTS, preset }).id;

describe("the customer answers on the public page", () => {
  for (const [path, action] of [
    ["accept", "accepted"],
    ["reject", "rejected"],
  ]) {
    test(`${path}: one entry in the bell, one webhook and one email, also when pressed twice`, async () => {
      const hook = webhook();
      const { id, number, link } = openQuote();
      expect((await call(`${link}/${path}`)).json.data.status).toBe(action);
      expect((await call(`${link}/${path}`)).json.data.status).toBe(action);

      const log = entries(id);
      expect(log).toMatchObject([{ action, user_id: null, user_name: "Client" }]);
      expect(JSON.parse(log[0].metadata!)).toEqual({ quote_number: number, customer_name: "Ada" });

      const deliveries = listDeliveries(hook);
      expect(deliveries).toMatchObject([{ event_type: `quote.${action}`, status_code: 200 }]);
      expect(JSON.parse(deliveries[0].payload!)).toMatchObject({
        event: `quote.${action}`,
        data: {
          quote_id: id,
          quote_number: number,
          total: 1200,
          currency: "EUR",
          customer_name: "Ada",
        },
      });

      const [mail, ...more] = toBusiness();
      expect(more).toEqual([]);
      expect(mail.subject).toBe(`Ada ${action} quote ${number}`);
      expect(mail.text).toContain(`Ada ${action} quote ${number} for €1,200.00.`);
      expect(mail.text).toContain(`Open quote: https://billing.business.example/quotes/${id}`);
      expect(mail.text).not.toContain("no confirmation");
      expect(toCustomer()).toHaveLength(action === "accepted" ? 1 : 0);
    });
  }

  test("an answer that changes nothing tells nobody", async () => {
    const { id, link } = openQuote();
    await call(`${link}/accept`);
    sent = [];
    expect((await call(`${link}/reject`)).status).toBe(400);
    const over = openQuote();
    getDb().run("UPDATE quotes SET valid_until = '2020-01-31' WHERE id = ?", [over.id]);
    expect((await call(`${over.link}/accept`)).status).toBe(400);
    expect(entries(id)).toHaveLength(1);
    expect(entries(over.id)).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("no email when it is turned off or there is no company address", async () => {
    updateSettings({ notify_on_quote_answer: "false" });
    const off = openQuote();
    await call(`${off.link}/accept`);
    updateSettings({ notify_on_quote_answer: "true", company_email: "" });
    await call(`${openQuote().link}/accept`);
    expect(toCustomer()).toEqual(sent);
    expect(entries(off.id)).toHaveLength(1);
  });

  test("a mail server that refuses or a webhook that fails does not reach the customer", async () => {
    webhook();
    answer = { success: false, error: "550 No such user" };
    fetchSpy.mockRejectedValue(new Error("down"));
    const { id, link } = openQuote();
    const res = await call(`${link}/accept`);
    expect(res).toMatchObject({ status: 200, json: { data: { status: "accepted" } } });
    expect(getQuote(id)!.status).toBe("accepted");
  });

  test("the answer does not wait for the mail server", async () => {
    let deliver = () => {};
    const slow = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    setFallbackMailSender({
      isAvailable: async () => true,
      send: async (message) => {
        await slow;
        sent.push(message);
        return { success: true };
      },
    });
    const res = await app.request(`/api/v1${openQuote().link}/accept`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(sent).toEqual([]);
    deliver();
    await backgroundDone();
    expect(sent).toHaveLength(2);
    setFallbackMailSender({
      isAvailable: async () => true,
      send: async (message) => {
        sent.push(message);
        return answer;
      },
    });
  });

  test("the email is in the workspace's language", async () => {
    const heard = async (locale: string) => {
      sent = [];
      updateSettings({ locale });
      const { number, link } = openQuote();
      await call(`${link}/accept`);
      return toBusiness()[0].subject.replace(number, "Q");
    };
    expect(await heard("tr-TR")).toBe("Ada, Q numaralı teklifi kabul etti");
    expect(await heard("de-DE")).toBe("Ada hat das Angebot Q angenommen");
    expect(await heard("es-ES")).toBe("Ada ha aceptado el presupuesto Q");
    expect(await heard("fr-FR")).toBe("Ada a accepté le devis Q");
    expect(await heard("ja-JP")).toBe("Ada accepted quote Q");
  });

  test("a customer cannot put markup, a second line or their own link in it", async () => {
    const { link } = openQuote("A <b>B</b>\r\n{total}");
    await call(`${link}/accept`, { Origin: "https://evil.example" });
    const [mail] = toBusiness();
    expect(mail.subject).toStartWith("A <b>B</b> {total} accepted quote");
    expect(mail.html).not.toContain("<b>B</b>");
    expect(mail.html).not.toContain("evil.example");
    expect(mail.text).toContain("https://billing.business.example/quotes/");
    expect(toCustomer()[0].html).not.toContain("<b>B</b>");
    expect(toCustomer()[0].html).not.toContain("evil.example");
  });
});

describe("the customer gets a confirmation of what they accepted", () => {
  /** Accepts a quote with 19% tax and the options named, and gives the mail to the customer. */
  async function confirmed(
    choose: string[] | null,
    quote: Partial<Parameters<typeof createQuote>[0]> = {},
    customer: Partial<Parameters<typeof createCustomer>[0]> = {},
  ) {
    const option = { quantity: 1, is_optional: true, tax_rate: 19 };
    const { id } = createQuote({
      customer_id: createCustomer({ name: "Ada", email: "ada@client.example", ...customer }).id,
      issue_date: "2026-12-01",
      currency: "EUR",
      items: [
        { kind: "heading", description: "Shop", quantity: 0, unit_price: 0 },
        { description: "Design & <build>", quantity: 2.5, unit_price: 100, tax_rate: 19 },
        ...(choose
          ? [
              { ...option, description: "Hosting\nA whole year", unit_price: 120 },
              { ...option, description: "Training", unit_price: 80 },
            ]
          : []),
      ],
      ...quote,
    });
    const { share_token, items, quote_number } = publishQuote(id)!;
    const option_ids = items
      .filter((i) => choose?.some((name) => i.description.startsWith(name)))
      .map((i) => i.id);
    sent = [];
    const res = await call(
      `/public/quotes/${share_token}/accept`,
      { "Content-Type": "application/json" },
      JSON.stringify({ option_ids }),
    );
    expect(res.status).toBe(200);
    return { id, number: quote_number, token: share_token, mail: toCustomer()[0] };
  }

  test("with the lines, the options they chose and the total with tax", async () => {
    const { number, token, mail } = await confirmed(["Hosting"]);
    expect(toCustomer()).toHaveLength(1);
    expect(mail).toMatchObject({
      to: "ada@client.example",
      subject: `You accepted quote ${number} from Business`,
    });
    expect(mail.text).toContain("Hi Ada,");
    expect(mail.text).toContain("This email confirms what you accepted.");
    expect(mail.text).toContain("- Design & <build>\n  2.5 piece: €250.00");
    expect(mail.text).toContain("Options you chose:\n- Hosting\n  A whole year: €120.00");
    expect(mail.text).toContain("Total: €440.30");
    expect(mail.text).toContain("€70.30");
    expect(mail.text).toContain(`https://billing.business.example/public/quote/${token}`);
    expect(mail.text).not.toContain("Training");
    expect(mail.text).not.toContain("Shop");
    expect(mail.text).not.toContain("attached");
    expect(mail.html).toContain("Design &amp; &lt;build&gt;");
    expect(mail.html).toContain("€440.30");
  });

  test("a quote without options says nothing about them, one where none was chosen does", async () => {
    expect((await confirmed(null)).mail.text).not.toMatch(/option/i);
    expect((await confirmed([])).mail.text).toContain("You chose no options.");
  });

  test("in the language of the quote, else the customer's, with its dates and amounts", async () => {
    const { number, mail } = await confirmed([], { locale: "de-DE" }, { language: "fr-FR" });
    expect(mail.subject).toBe(`Sie haben das Angebot ${number} von Business angenommen`);
    expect(mail.text).toContain("Hallo Ada,");
    expect(mail.text).toContain("Sie haben keine Option gewählt.");
    expect(mail.text).toContain("297,50\u00a0€");
    for (const [language, subject, none] of [
      ["fr-FR", "Vous avez accepté le devis Q de Business", "Vous n'avez retenu aucune option."],
      ["es-ES", "Ha aceptado el presupuesto Q de Business", "No ha elegido ninguna opción."],
      [
        "tr-TR",
        "Business firmasının Q numaralı teklifini kabul ettiniz",
        "Hiçbir seçenek seçmediniz.",
      ],
    ]) {
      const { number, mail } = await confirmed([], {}, { language });
      expect(mail.subject.replace(number, "Q")).toBe(subject);
      expect(mail.text).toContain(none);
    }
  });

  test("goes to the people the quote was sent to", async () => {
    const { id, link } = openQuote();
    recordQuoteSent(id, ["boss@client.example", "office@client.example"]);
    await call(`${link}/accept`);
    expect(toCustomer()).toMatchObject([
      { to: "boss@client.example", cc: ["office@client.example"] },
    ]);
  });

  test("no email links to a quote that is not published, its page would answer 404", async () => {
    const customer = createCustomer({ name: "Ada", email: "ada@client.example" });
    const { id } = createQuote({
      customer_id: customer.id,
      issue_date: "2026-12-01",
      items: [{ description: "Work", quantity: 1, unit_price: 100 }],
    });
    const draft = () => call(`/quotes/${id}/email-draft`, signedIn());
    // The send dialog gives it a token, then somebody marks it as sent by hand.
    expect((await draft()).json.data.body).toContain("/public/quote/");
    sendQuote(id);
    expect(getQuote(id)).toMatchObject({ is_published: 0, share_token: expect.any(String) });

    const portal = enableCustomerPortal(customer.id)!.token;
    const seen = (await (await app.request(`/api/v1/public/portal/${portal}`)).json()) as any;
    await call(`/public/quotes/${seen.data.quotes[0].share_token}/accept`);
    expect(getQuote(id)!.status).toBe("accepted");
    expect((await draft()).json.data.body).not.toContain("/public/quote/");
    await call(`/quotes/${id}/send`, signedIn());
    expect(toCustomer()).toHaveLength(2);
    for (const mail of toCustomer()) {
      expect(mail.text).not.toContain("/public/quote/");
      expect(mail.html).not.toContain("/public/quote/");
    }
  });

  test("the business hears when none went out", async () => {
    const note = "Your customer got no confirmation by email. Please send them the accepted quote.";
    const unconfirmed = (id: string) => JSON.parse(entries(id)[0].metadata!).unconfirmed;

    const nobody = await confirmed(["Training"], {}, { email: "" });
    expect(sent).toHaveLength(1);
    expect(toBusiness()[0].text).toContain(note);
    expect(toBusiness()[0].html).toContain(note);
    expect(unconfirmed(nobody.id)).toBe(true);

    answer = { success: false, error: "550 No such user" };
    const refused = await confirmed(["Training"]);
    expect(toBusiness()[0].text).toContain(note);
    expect(unconfirmed(refused.id)).toBe(true);
    expect(JSON.parse(entries(refused.id)[0].metadata!).chosen_options).toEqual(["Training"]);

    answer = { success: true };
    expect(unconfirmed((await confirmed([])).id)).toBeUndefined();
    expect(toBusiness()[0].text).not.toContain(note);
  });

  test("has the accepted quote with it when there is a PDF renderer", async () => {
    process.env.PDF_RENDERER_URL = "http://renderer.example";
    resetEnvCache();
    try {
      let printed = "";
      fetchSpy.mockImplementation((async (_url: string, init: RequestInit) => {
        printed = await new Response(init.body).text();
        return new Response("%PDF-1.7");
      }) as unknown as typeof fetch);
      const { number, mail } = await confirmed(["Hosting"]);
      expect(mail.attachments).toMatchObject([
        { filename: `${number}.pdf`, contentType: "application/pdf" },
      ]);
      expect(mail.text).toContain("The accepted quote is attached.");
      expect(printed).toContain("440.30");

      fetchSpy.mockImplementation(
        (async () => new Response("no", { status: 500 })) as unknown as typeof fetch,
      );
      const without = (await confirmed(["Hosting"])).mail;
      expect(without.attachments ?? []).toEqual([]);
      expect(without.text).not.toContain("attached");
    } finally {
      delete process.env.PDF_RENDERER_URL;
      resetEnvCache();
    }
  });
});

describe("somebody of the business notes the answer in the app", () => {
  test("the bell and the webhook name them, and no email goes out", async () => {
    const hook = webhook();
    const accepted = openQuote();
    const rejected = openQuote();
    expect((await call(`/quotes/${accepted.id}/accept`, signedIn())).status).toBe(200);
    expect((await call(`/quotes/${accepted.id}/accept`, signedIn())).status).toBe(400);
    expect((await call(`/quotes/${rejected.id}/reject`, signedIn())).status).toBe(200);
    expect(entries(accepted.id)).toMatchObject([{ action: "accepted", user_name: "admin" }]);
    expect(entries(accepted.id)[0].user_id).not.toBeNull();
    expect(entries(rejected.id)).toMatchObject([{ action: "rejected", user_name: "admin" }]);
    expect(
      listDeliveries(hook)
        .map((d) => d.event_type)
        .sort(),
    ).toEqual(EVENTS);
    expect(sent).toEqual([]);
  });
});

test("Slack gets a sentence", async () => {
  const hook = webhook("slack");
  const accepted = openQuote();
  await call(`${accepted.link}/accept`);
  const rejected = openQuote();
  await call(`${rejected.link}/reject`);
  expect(listDeliveries(hook).map((d) => JSON.parse(d.payload!).text)).toEqual(
    expect.arrayContaining([
      `:tada: Quote *${accepted.number}* accepted by *Ada*: 1200 EUR`,
      `:x: Quote *${rejected.number}* rejected by *Ada*: 1200 EUR`,
    ]),
  );
});

test("what was taken of a quote with options is in the email, the webhook and Slack", async () => {
  const [generic, slack] = [webhook("generic"), webhook("slack")];
  const text = (hook: string) => JSON.parse(listDeliveries(hook)[0].payload!);
  const answered = async (choose: string[], locale = "en-US") => {
    updateSettings({ locale });
    const { id } = createQuote({
      customer_id: createCustomer({ name: "Ada" }).id,
      issue_date: "2026-12-01",
      currency: "EUR",
      items: [
        { description: "Work", quantity: 1, unit_price: 100 },
        {
          description: "Hosting <fast>\nA whole year",
          quantity: 1,
          unit_price: 20,
          is_optional: true,
        },
        { description: "Training", quantity: 1, unit_price: 5, is_optional: true },
      ],
    });
    const { share_token, items } = publishQuote(id)!;
    const option_ids = items.filter((i) => choose.includes(i.description)).map((i) => i.id);
    sent = [];
    await call(
      `/public/quotes/${share_token}/accept`,
      { "Content-Type": "application/json" },
      JSON.stringify({ option_ids }),
    );
    return toBusiness()[0];
  };
  const both = await answered(["Hosting <fast>\nA whole year", "Training"]);
  expect(both.text).toContain("Options taken: Hosting <fast>, Training.");
  expect(both.text).toContain("€125.00");
  expect(both.html).toContain("Hosting &lt;fast&gt;, Training");
  expect(text(generic).data.chosen_options).toEqual(["Hosting <fast>", "Training"]);
  expect(text(slack).text).toEndWith("125 EUR (options: Hosting <fast>, Training)");

  expect((await answered([])).text).toContain("No option was taken.");
  expect((await answered([], "tr-TR")).text).toContain("Hiçbir seçenek seçilmedi.");
  expect((await answered(["Training"], "de-DE")).text).toContain("Gewählte Optionen: Training.");
  expect((await answered(["Training"], "es-ES")).text).toContain("Opciones elegidas: Training.");
  expect((await answered(["Training"], "fr-FR")).text).toContain("Options retenues : Training.");
});

test("the events can be picked and the switch can be saved", async () => {
  const events = await app.request("/api/v1/outgoing-webhooks/events", { headers: signedIn() });
  expect(((await events.json()) as any).data.events).toEqual(expect.arrayContaining(EVENTS));
  const saved = await app.request("/api/v1/settings", {
    method: "PUT",
    headers: { ...signedIn(), "Content-Type": "application/json" },
    body: JSON.stringify({ notify_on_quote_answer: "false" }),
  });
  expect(((await saved.json()) as any).data.notify_on_quote_answer).toBe("false");
});
