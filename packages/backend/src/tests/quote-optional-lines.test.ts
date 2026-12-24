// Optional lines of a quote: the customer takes those they want when accepting.
// Until then the total leaves them out, and an invoice gets the chosen ones only.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { listActivity } from "../services/activity.service";
import { createCustomer } from "../services/customer.service";
import { getInvoice } from "../services/invoice.service";
import { buildQuoteContext, renderQuoteHtml } from "../services/pdf.service";
import {
  acceptQuote,
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  duplicateQuote,
  getQuote,
  publishQuote,
  rejectQuote,
  updateQuote,
} from "../services/quote.service";
import { chosenOptions, quoteOptions, quoteVersion, withOptions } from "../services/quote-options";
import { updateSettings } from "../services/settings.service";
import { createTaxDefinition } from "../services/tax.service";
import { backgroundDone } from "../utils/background";
import { round2 } from "../utils/currency";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-quote-optional-lines.db";
let app: Hono;
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  customerId = createCustomer({ name: "Ada" }).id;
  const login = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

type NewQuote = Parameters<typeof createQuote>[0];
type NewLine = NewQuote["items"][number];

const line = (description: string, unit_price: number, extra: Partial<NewLine> = {}): NewLine => ({
  description,
  quantity: 1,
  unit_price,
  tax_rate: 20,
  ...extra,
});
const option = (description: string, unit_price: number, extra: Partial<NewLine> = {}) =>
  line(description, unit_price, { is_optional: true, ...extra });

const newQuote = (items: NewLine[], extra: Partial<NewQuote> = {}) =>
  createQuote({
    customer_id: customerId,
    issue_date: "2026-12-01",
    currency: "EUR",
    items,
    ...extra,
  });

/** A website for 1,000 with two options, 200 and 50. */
const website = (extra: Partial<NewQuote> = {}) =>
  newQuote([line("Website", 1000), option("Hosting", 200), option("Training", 50)], extra);

const idOf = (quote: { items: { id: string; description: string }[] }, description: string) =>
  quote.items.find((item) => item.description === description)!.id;

async function call(method: string, path: string, body?: unknown, signedIn = false) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(signedIn ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  await backgroundDone();
  const json = text.startsWith("{") ? JSON.parse(text) : null;
  return { status: res.status, text, json };
}

/** A published quote and where the customer finds it. */
function published(quote: { id: string }) {
  const { share_token } = publishQuote(quote.id)!;
  return `/public/quotes/${share_token}`;
}

describe("the totals", () => {
  test("leave the options out, and say what it is with all of them", () => {
    const quote = website();
    expect(quote).toMatchObject({ subtotal: 1000, tax_total: 200, total: 1200 });
    expect(quote.total_with_options).toBe(1500);
    expect(quote.tax_summary.map((row) => row.amount)).toEqual([200]);
    // An option keeps its own amounts, so everybody sees what it costs.
    expect(quote.items[1]).toMatchObject({
      is_optional: 1,
      is_selected: 0,
      line_total: 200,
      tax_amount: 40,
    });
  });

  test("a quote without options has no second total", () => {
    const quote = newQuote([line("Website", 1000)]);
    expect(quote).toMatchObject({ total: 1200, total_with_options: null });
    expect(quote.items[0]).toMatchObject({ is_optional: 0, is_selected: 0 });
  });

  test("nothing can be preselected", async () => {
    const items = [line("Website", 1000), { ...option("Hosting", 200), is_selected: 1 }];
    const body = { customer_id: customerId, issue_date: "2026-12-01", items };
    const quote = (await call("POST", "/quotes", body, true)).json.data;
    expect(quote.items[1].is_selected).toBe(0);
    expect(quote.total).toBe(1200);
  });

  test("a discount in percent and one in money apply to what is taken", () => {
    const percent = website({ discount_type: "percentage", discount_value: 10 });
    expect(percent).toMatchObject({ discount_amount: 100, total: 1080, total_with_options: 1350 });
    const amount = website({ discount_type: "amount", discount_value: 100 });
    expect(amount).toMatchObject({ total: 1080, total_with_options: 1380 });
    // An option on its own is without the discount of the document.
    expect(percent.items[1]).toMatchObject({ line_total: 200, tax_amount: 40 });
  });

  test("with prices that include tax, the total is what was entered", () => {
    const quote = newQuote(
      [line("Website", 119, { tax_rate: 19 }), option("Hosting", 9.99, { tax_rate: 19 })],
      { prices_include_tax: true },
    );
    expect(quote).toMatchObject({ total: 119, total_with_options: 128.99 });
    const accepted = acceptQuote(quote.id, { option_ids: [quote.items[1].id] })!;
    expect(accepted.total).toBe(128.99);
    expect(round2(accepted.subtotal + accepted.tax_total)).toBe(128.99);
  });

  test("a combined tax is worked out for what is taken", () => {
    const gst = createTaxDefinition({ name: "GST", rate: 5 }).id;
    const qst = createTaxDefinition({ name: "QST", rate: 9.975 }).id;
    const tax_id = createTaxDefinition({ name: "GST + QST", component_ids: [gst, qst] }).id;
    const quote = newQuote([
      line("Website", 1000, { tax_rate: undefined, tax_id }),
      option("Hosting", 200, { tax_rate: undefined, tax_id }),
    ]);
    expect(quote.tax_summary.map((row) => row.amount)).toEqual([50, 99.75]);
    const accepted = acceptQuote(quote.id, { option_ids: [quote.items[1].id] })!;
    expect(accepted.tax_summary.map((row) => row.amount)).toEqual([60, 119.7]);
    expect(accepted.total).toBe(1379.7);
    expect(accepted.items[1].taxes.map((tax) => tax.tax_amount)).toEqual([10, 19.95]);
  });

  test("the choice is priced with the rates of the quote, not with those of today", () => {
    const tax = createTaxDefinition({ name: "VAT now", rate: 19 }).id;
    const quote = newQuote([
      line("Website", 100, { tax_id: tax, tax_rate: undefined }),
      option("Hosting", 100, { tax_id: tax, tax_rate: undefined }),
    ]);
    getDb().run("UPDATE tax_definitions SET rate = 25 WHERE id = ?", [tax]);
    expect(acceptQuote(quote.id, { option_ids: [quote.items[1].id] })!.total).toBe(238);
  });

  test("a subtotal counts what the total counts", () => {
    const quote = newQuote([
      { kind: "heading", description: "Build" } as NewLine,
      line("Website", 1000),
      option("Hosting", 200),
      { kind: "subtotal", description: "" } as NewLine,
    ]);
    const printed = (ids?: string[]) =>
      buildQuoteContext(quote.id, ids)!.lines[3].formatted_line_total;
    expect(printed()).toContain("1,000.00");
    expect(printed([quote.items[2].id])).toContain("1,200.00");
  });

  test("choosing none gives the stored amounts, whatever the prices", () => {
    for (const prices_include_tax of [false, true]) {
      for (const [a, b, c] of [
        [33.33, 0.07, 19.99],
        [0.1, 12.345, 7.77],
        [999.99, 1.005, 0.01],
      ]) {
        const quote = newQuote(
          [line("A", a, { quantity: 3, tax_rate: 7 }), line("B", b), option("C", c)],
          { prices_include_tax, discount_type: "percentage", discount_value: 7.5 },
        );
        const { subtotal, discount_amount, tax_total, total, items } = withOptions(quote, []);
        expect({ subtotal, discount_amount, tax_total, total, items }).toEqual({
          subtotal: quote.subtotal,
          discount_amount: quote.discount_amount,
          tax_total: quote.tax_total,
          total: quote.total,
          items: quote.items,
        });
      }
    }
  });
});

describe("editing", () => {
  test("only an item can be optional", () => {
    const quote = newQuote([
      { kind: "heading", description: "Extras", is_optional: true } as NewLine,
      option("Hosting", 200),
      { kind: "subtotal", description: "Sum", is_optional: true } as NewLine,
      line("Website", 1000),
    ]);
    expect(quote.items.map((item) => item.is_optional)).toEqual([0, 1, 0, 0]);
  });

  test("a client that doesn't know options keeps them, one that does can turn them off", () => {
    const quote = website();
    const { customer_id, issue_date, currency } = quote;
    const update = (items: NewLine[]) =>
      updateQuote(quote.id, { customer_id, issue_date, currency: currency!, items })!;

    const old = update([line("Website", 900), line("Hosting", 210), line("Training", 50)]);
    expect(old.items.map((item) => item.is_optional)).toEqual([0, 1, 1]);
    expect(old.total).toBe(1080);

    const now = update([
      line("Website", 900),
      line("Hosting", 210, { is_optional: false }),
      line("Training", 50, { is_optional: true }),
    ]);
    expect(now.items.map((item) => item.is_optional)).toEqual([0, 0, 1]);
    expect(now.total).toBe(1332);
  });

  test("the API takes the flag, gives it back and says no to anything else", async () => {
    const body = {
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [line("Website", 1000), option("Hosting", 200)],
    };
    const created = await call("POST", "/quotes", body, true);
    expect(created.status).toBe(201);
    expect(created.json.data.items[1].is_optional).toBe(1);
    const wrong = { ...body, items: [{ ...line("Website", 1000), is_optional: "perhaps" }] };
    expect((await call("POST", "/quotes", wrong, true)).status).toBe(400);
    // What GET gives can be sent back as it is.
    const again = await call(
      "PUT",
      `/quotes/${created.json.data.id}`,
      { ...body, items: created.json.data.items },
      true,
    );
    expect(again.json.data.items.map((item: any) => item.is_optional)).toEqual([0, 1]);
  });

  test("a duplicate keeps the options and starts without a choice", () => {
    const quote = website();
    acceptQuote(quote.id, { option_ids: [quote.items[1].id] });
    const copy = duplicateQuote(quote.id)!;
    expect(copy.items.map((item) => item.is_optional)).toEqual([0, 1, 1]);
    expect(copy.items.map((item) => item.is_selected)).toEqual([0, 0, 0]);
    expect(copy).toMatchObject({ total: 1200, total_with_options: 1500 });
  });
});

describe("the customer's page", () => {
  test("gives the options with what each adds, and the total of a choice", async () => {
    const quote = website({ discount_type: "percentage", discount_value: 10 });
    const link = published(quote);
    const first = (await call("GET", link)).json.data;
    expect(first.quote.total).toBe(1080);
    expect(first.quote.total_with_options).toBe(1350);
    expect(first.options.map((o: any) => [o.description, o.adds])).toEqual([
      ["Hosting", 216],
      ["Training", 54],
    ]);
    const chosen = (
      await call("GET", `${link}?options=${quote.items[2].id}&version=${first.version}`)
    ).json.data;
    expect(chosen.quote.total).toBe(1134);
    expect(chosen.version).toBe(first.version);
    // Looking stores nothing.
    expect(getQuote(quote.id)!.total).toBe(1080);
  });

  test("a quote without options has none to choose", async () => {
    const link = published(newQuote([line("Website", 1000)]));
    expect((await call("GET", link)).json.data.options).toEqual([]);
  });

  test("the document follows the choice", async () => {
    const quote = website();
    const link = published(quote);
    const plain = (await call("GET", `${link}/preview`)).text;
    expect(plain).toContain("With all options: €1,500.00");
    expect(plain).not.toContain("Optional, chosen");
    const chosen = (await call("GET", `${link}/preview?options=${quote.items[1].id}`)).text;
    expect(chosen).toContain("Optional, chosen");
    expect(chosen).toContain("€1,440.00");
  });

  test("accepting takes the ticked options, for good", async () => {
    const quote = website();
    const link = published(quote);
    const { version } = (await call("GET", link)).json.data;
    const res = await call("POST", `${link}/accept`, { option_ids: [quote.items[1].id], version });
    expect(res.status).toBe(200);
    const accepted = getQuote(quote.id)!;
    expect(accepted).toMatchObject({ status: "accepted", total: 1440, total_with_options: null });
    expect(accepted.items.map((item) => item.is_selected)).toEqual([0, 1, 0]);

    // A second answer, and a look with other options, change nothing.
    await call("POST", `${link}/accept`, { option_ids: [], version });
    const look = (await call("GET", `${link}?options=${quote.items[2].id}`)).json.data;
    expect(look.quote.total).toBe(1440);
    expect(getQuote(quote.id)!.total).toBe(1440);
  });

  test("a page from before the update sends nothing and takes no option", async () => {
    const quote = website();
    const res = await call("POST", `${published(quote)}/accept`);
    expect(res.status).toBe(200);
    expect(getQuote(quote.id)).toMatchObject({ status: "accepted", total: 1200 });
  });

  test("who comes second hears when the quote was accepted with other options", async () => {
    const quote = website();
    const link = published(quote);
    const version = quoteVersion(quote);
    const [hosting, training] = [idOf(quote, "Hosting"), idOf(quote, "Training")];
    const accept = (option_ids: string[], seen = version) =>
      call("POST", `${link}/accept`, { option_ids, version: seen });
    expect((await accept([hosting])).status).toBe(200);
    expect((await accept([hosting])).status).toBe(200);
    for (const other of [
      await accept([]),
      await accept([training]),
      await accept([hosting, training]),
      await accept([hosting], "of-another-day"),
    ]) {
      expect(other).toMatchObject({ status: 400, json: { code: "QUOTE_CLOSED" } });
    }
    expect(chosenOptions(getQuote(quote.id)!)).toEqual(["Hosting"]);
  });

  test("ids of another quote or of a line that is no option are refused", async () => {
    const other = website();
    const quote = website();
    const link = published(quote);
    for (const id of [other.items[1].id, quote.items[0].id, "nonsense"]) {
      const res = await call("POST", `${link}/accept`, { option_ids: [quote.items[1].id, id] });
      expect(res.status).toBe(400);
      expect(res.json.code).toBe("QUOTE_OPTION_UNKNOWN");
      expect((await call("GET", `${link}?options=${id}`)).status).toBe(400);
      expect((await call("GET", `${link}/preview?options=${id}`)).status).toBe(400);
    }
    expect((await call("POST", `${link}/accept`, { option_ids: "all" })).status).toBe(400);
    expect(getQuote(quote.id)).toMatchObject({ status: "draft", total: 1200 });
  });

  test("a quote that has changed since is not accepted", async () => {
    const quote = website();
    const link = published(quote);
    const { version } = (await call("GET", link)).json.data;
    updateQuote(quote.id, {
      customer_id: customerId,
      issue_date: "2026-12-01",
      items: [line("Website", 2000), option("Hosting", 400)],
    });
    const res = await call("POST", `${link}/accept`, { option_ids: [], version });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("QUOTE_CHANGED");
    expect(
      (await call("GET", `${link}?options=${quote.items[1].id}&version=${version}`)).status,
    ).toBe(409);
    expect(getQuote(quote.id)!.status).toBe("draft");
    const now = getQuote(quote.id)!;
    const again = { option_ids: [idOf(now, "Hosting")], version: quoteVersion(now) };
    expect((await call("POST", `${link}/accept`, again)).status).toBe(200);
    expect(getQuote(quote.id)!.total).toBe(2880);
  });

  test("a quote of options only needs one of them", async () => {
    const quote = newQuote([option("Small", 100), option("Large", 300)]);
    expect(quote).toMatchObject({ total: 0, total_with_options: 480 });
    const link = published(quote);
    const none = await call("POST", `${link}/accept`, { option_ids: [] });
    expect(none.status).toBe(400);
    expect(none.json.code).toBe("QUOTE_OPTION_REQUIRED");
    expect(convertToInvoice(quote.id).success).toBe(false);
    expect((await call("POST", `${link}/accept`, { option_ids: [quote.items[1].id] })).status).toBe(
      200,
    );
    expect(getQuote(quote.id)!.total).toBe(360);
  });

  test("an expired and a declined quote stay as they are", async () => {
    const expired = website({ valid_until: "2026-01-01" });
    const link = published(expired);
    const ids = { option_ids: [expired.items[1].id] };
    getDb().run("UPDATE quotes SET status = 'expired' WHERE id = ?", [expired.id]);
    expect((await call("POST", `${link}/accept`, ids)).status).toBe(400);
    const declined = website();
    rejectQuote(declined.id);
    expect(acceptQuote(declined.id, { option_ids: [declined.items[1].id] })).toBeNull();
    expect(getQuote(declined.id)!.total).toBe(1200);
  });
});

describe("the business", () => {
  test("accepts in the customer's name, and hears what was taken", async () => {
    const quote = website();
    const path = `/quotes/${quote.id}/accept`;
    expect((await call("POST", path, { option_ids: ["nonsense"] }, true)).status).toBe(400);
    const res = await call("POST", path, { option_ids: [quote.items[2].id] }, true);
    expect(res.json.data.total).toBe(1260);
    const entry = listActivity({ resource_type: "quote", page: 1, limit: 100 }).items.find(
      (item) => item.resource_id === quote.id && item.action === "accepted",
    )!;
    expect(JSON.parse(entry.metadata!).chosen_options).toEqual(["Training"]);
  });

  test("has to say which options are taken, so that an older app does not leave them out", async () => {
    const quote = website();
    const path = `/quotes/${quote.id}/accept`;
    const res = await call("POST", path, undefined, true);
    expect(res).toMatchObject({ status: 400, json: { code: "QUOTE_CHOICE_NEEDED" } });
    expect(getQuote(quote.id)!.status).toBe("draft");
    expect((await call("POST", path, { option_ids: [] }, true)).status).toBe(200);
    expect(getQuote(quote.id)).toMatchObject({ status: "accepted", total: 1200 });
  });

  test("nothing about options is said of a quote without them", async () => {
    const quote = newQuote([line("Website", 1000)]);
    await call("POST", `/quotes/${quote.id}/accept`, undefined, true);
    const entry = listActivity({ resource_type: "quote", page: 1, limit: 100 }).items.find(
      (item) => item.resource_id === quote.id && item.action === "accepted",
    )!;
    expect(JSON.parse(entry.metadata!)).not.toHaveProperty("chosen_options");
  });
});

describe("the invoice", () => {
  test("has the chosen options only", () => {
    const quote = website({ discount_type: "percentage", discount_value: 10 });
    const accepted = acceptQuote(quote.id, { option_ids: [quote.items[1].id] })!;
    const result = convertToInvoice(quote.id);
    if (!result.success) throw new Error(result.error);
    const invoice = getInvoice(result.data.invoice_id)!;
    expect(invoice.items.map((item) => item.description)).toEqual(["Website", "Hosting"]);
    expect(invoice.total).toBe(accepted.total);
  });

  test("of a quote nobody accepted has no option", () => {
    const quote = website();
    const result = convertToInvoice(quote.id);
    if (!result.success) throw new Error(result.error);
    expect(getInvoice(result.data.invoice_id)!.total).toBe(1200);
  });

  test("leaves out a section of which nothing was taken", () => {
    const heading = (description: string) => ({ kind: "heading", description }) as NewLine;
    const text = (description: string) => ({ kind: "text", description }) as NewLine;
    const subtotal = { kind: "subtotal", description: "Sum" } as NewLine;
    const quote = newQuote([
      heading("Build"),
      line("Website", 1000),
      subtotal,
      heading("Care"),
      text("Every month"),
      option("Hosting", 200),
      subtotal,
      heading("Training"),
      option("Half a day", 300),
      text("At your office"),
    ]);
    acceptQuote(quote.id, { option_ids: [idOf(quote, "Half a day")] });
    const result = convertToInvoice(quote.id);
    if (!result.success) throw new Error(result.error);
    expect(getInvoice(result.data.invoice_id)!.items.map((item) => item.description)).toEqual([
      "Build",
      "Website",
      "Sum",
      "Training",
      "Half a day",
      "At your office",
    ]);
  });

  test("instalments add up to what was accepted", () => {
    const quote = website({ discount_type: "amount", discount_value: 33.33 });
    const accepted = acceptQuote(quote.id, { option_ids: [quote.items[2].id] })!;
    const result = convertQuoteToInvoices(quote.id, [
      { value: 33.33, unit: "percent", due_offset_days: 0 },
      { value: 33.33, unit: "percent", due_offset_days: 30 },
      { value: 33.34, unit: "percent", due_offset_days: 60 },
    ]);
    if (!result.success) throw new Error(result.error);
    const total = result.data.invoices.reduce((sum, invoice) => sum + invoice.total, 0);
    expect(round2(total)).toBe(accepted.total);
    expect(getInvoice(result.data.invoices[0].id)!.items).toHaveLength(2);
  });
});

describe("the document", () => {
  const templates = () =>
    getDb().query("SELECT id, name FROM templates ORDER BY name").all() as {
      id: string;
      name: string;
    }[];

  test("marks an option in every built-in template, in the language of the document", () => {
    for (const { id, name } of templates()) {
      const quote = website({ template_id: id, locale: "de" });
      const open = renderQuoteHtml(quote.id)!;
      expect(open, name).toContain("Mit allen Optionen: 1.500,00");
      expect(open.match(/class="left-out"/g), name).toHaveLength(2);
      acceptQuote(quote.id, { option_ids: [quote.items[1].id] });
      const done = renderQuoteHtml(quote.id)!;
      expect(done, name).toContain("Optional, gewählt");
      expect(done, name).toContain("Optional, nicht gewählt");
      expect(done, name).not.toContain("Mit allen Optionen");
      expect(done.match(/class="left-out"/g), name).toHaveLength(1);
    }
  });

  test("says nothing of options on a quote without them", () => {
    for (const { id, name } of templates()) {
      const html = renderQuoteHtml(newQuote([line("Website", 1000)], { template_id: id }).id)!;
      expect(html, name).not.toContain('class="left-out"');
      expect(html, name).not.toMatch(/Optional|options/);
    }
  });

  test("a template from before says it with the description", () => {
    const quote = website();
    const { lines } = buildQuoteContext(quote.id)!;
    expect(lines.map((l) => l.description)).toEqual([
      "Website",
      "Hosting (Optional)",
      "Training (Optional)",
    ]);
  });

  test("an own template can ask what a line is", () => {
    const quote = website();
    acceptQuote(quote.id, { option_ids: [quote.items[1].id] });
    const flags = buildQuoteContext(quote.id)!.lines.map((l) => {
      const { is_optional, is_selected, is_left_out } = l as Record<string, unknown>;
      return [is_optional, is_selected, is_left_out];
    });
    expect(flags).toEqual([
      [false, false, false],
      [true, true, false],
      [true, false, true],
    ]);
  });

  test("tax numbers come from what is in the total", () => {
    const tax = createTaxDefinition({ name: "HST", rate: 13, vendor_tax_id: "HST-1" }).id;
    const quote = newQuote([
      line("Website", 100),
      option("Hosting", 100, { tax_id: tax, tax_rate: undefined }),
    ]);
    const context = (ids?: string[]) =>
      JSON.stringify(buildQuoteContext(quote.id, ids)!.tax_registrations);
    expect(context()).not.toContain("HST-1");
    expect(context([quote.items[1].id])).toContain("HST-1");
  });
});

test("an option that takes something off can be chosen too", () => {
  updateSettings({ locale: "en-US" });
  const quote = newQuote([line("Website", 100), option("Without source files", -10)]);
  expect(quoteOptions(quote)[0].adds).toBe(-12);
  expect(acceptQuote(quote.id, { option_ids: [quote.items[1].id] })!.total).toBe(108);
});
