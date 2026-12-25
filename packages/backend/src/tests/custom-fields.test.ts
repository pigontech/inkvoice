// Custom fields: how they are set up, which values they take, that a copy of a
// document has the same, and that what is out stays as it went out.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { BUILTIN_TEMPLATES } from "../services/builtin-templates";
import {
  createCustomField,
  listCustomFields,
  updateCustomField,
} from "../services/custom-fields.service";
import { createCustomer, updateCustomer } from "../services/customer.service";
import {
  createConsolidated,
  createCreditNote,
  createInvoice,
  duplicateInvoice,
  getInvoice,
  markSent,
  updateInvoice,
} from "../services/invoice.service";
import {
  createWebhook,
  deleteWebhook,
  dispatchEvent,
  listDeliveries,
} from "../services/outgoing-webhooks.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  createQuoteFromInvoice,
  duplicateQuote,
  getQuote,
  publishQuote,
  updateQuote,
} from "../services/quote.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { search } from "../services/search.service";
import { updateSettings } from "../services/settings.service";
import { createTemplate } from "../services/template.service";
import type { CustomField } from "../types/custom-field";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-custom-fields.db";
let app: Hono;
let token: string;
let customerId: string;
let base: { customer_id: string; issue_date: string };
const line = { description: "Work", quantity: 1, unit_price: 100 };

async function api(method: string, path: string, body?: unknown, bearer = token) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function login(username: string, password: string): Promise<string> {
  const res = await api("POST", "/auth/login", { username, password }, "");
  return res.body.data.token;
}

const fields: Record<string, CustomField> = {};

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "customfieldspass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = await login("admin", "customfieldspass");
  const made: Record<string, Parameters<typeof createCustomField>[0]> = {
    po: { place: "document", label: "PO number", type: "text" },
    hours: { place: "document", label: "Hours", type: "number" },
    start: { place: "document", label: "Start", type: "date" },
    urgent: { place: "document", label: "Urgent", type: "checkbox" },
    team: { place: "document", label: "Team", type: "select", options: ["North", "South"] },
    site: { place: "document", label: "Site", type: "url" },
    serial: { place: "line_item", label: "Serial number", type: "text" },
    customerPo: { place: "customer", label: "PO number", type: "text" },
    segment: { place: "customer", label: "Segment", type: "text" },
  };
  for (const [name, field] of Object.entries(made)) fields[name] = createCustomField(field);
  customerId = createCustomer({ name: "Field Customer" }).id;
  base = { customer_id: customerId, issue_date: todayIso() };
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

const all = {
  po_number: "PO-1",
  hours: 12.5,
  start: "2026-11-02",
  urgent: true,
  team: "South",
  site: "https://a.example/x",
};

const invoice = (more: Partial<Parameters<typeof createInvoice>[0]> = {}) =>
  createInvoice({
    customer_id: customerId,
    issue_date: todayIso(),
    custom_fields: all,
    items: [{ ...line, custom_fields: { serial_number: "SN-7" } }, line],
    ...more,
  });

const quote = (more: Partial<Parameters<typeof createQuote>[0]> = {}) =>
  createQuote({
    customer_id: customerId,
    issue_date: todayIso(),
    custom_fields: all,
    items: [{ ...line, custom_fields: { serial_number: "SN-7" } }, line],
    ...more,
  });

const hasAll = (doc: ReturnType<typeof getInvoice> | ReturnType<typeof getQuote>) => {
  expect(doc!.custom_fields).toEqual(all);
  expect(doc!.items.map((item) => item.custom_fields)).toEqual([{ serial_number: "SN-7" }, {}]);
};

describe("setting up", () => {
  test("the key comes from the first label and stays", async () => {
    const keys: Record<string, string> = {
      "Bestell-Nr.": "bestell_nr",
      "Müşteri İşi": "musteri_isi",
      "Größe (mm)": "grosse_mm",
      "2nd line": "field_2nd_line",
      "№ / 番号": "no",
      番号: "field",
      constructor: "constructor_2",
    };
    for (const [label, key] of Object.entries(keys)) {
      const { status, body } = await api("POST", "/custom-fields", {
        place: "line_item",
        label,
        type: "text",
      });
      expect([status, body.data.key]).toEqual([201, key]);
      const renamed = await api("PUT", `/custom-fields/${body.data.id}`, { label: "Other" });
      expect([renamed.body.data.key, renamed.body.data.label]).toEqual([key, "Other"]);
      expect((await api("DELETE", `/custom-fields/${body.data.id}`)).status).toBe(200);
    }
  });

  test("a second field with the same label gets a key of its own", () => {
    const again = createCustomField({ place: "line_item", label: "Serial number", type: "text" });
    expect(again.key).toBe("serial_number_2");
    updateCustomField(again.id, { archived: true });
  });

  test("fields print on documents, those of customers only when asked to", () => {
    expect(fields.po.show_on_documents).toBe(true);
    expect(fields.serial.show_on_documents).toBe(true);
    expect(fields.segment.show_on_documents).toBe(false);
  });

  test("what is refused", async () => {
    const make = (field: object) =>
      api("POST", "/custom-fields", { place: "document", label: "X", type: "text", ...field });
    expect((await make({ label: "  " })).body.error).toBe("Enter a label");
    expect((await make({ label: "x".repeat(61) })).status).toBe(400);
    expect((await make({ type: "money" })).status).toBe(400);
    expect((await make({ place: "product" })).status).toBe(400);
    expect((await make({ type: "select" })).body.error).toBe("Add at least one choice");
    expect((await make({ type: "select", options: ["", " "] })).status).toBe(400);
  });

  test("20 fields for each place, archived ones not counted", async () => {
    const ids: string[] = [];
    const open = () => listCustomFields("line_item").filter((f) => !f.archived_at).length;
    while (open() < 20) {
      ids.push(createCustomField({ place: "line_item", label: "More", type: "text" }).id);
    }
    const one = { place: "line_item", label: "One too many", type: "text" };
    const refused = await api("POST", "/custom-fields", one);
    expect([refused.status, refused.body.code]).toEqual([409, "TOO_MANY_FIELDS"]);
    updateCustomField(ids[0], { archived: true });
    const { body } = await api("POST", "/custom-fields", one);
    ids.push(body.data.id);
    const back = await api("PUT", `/custom-fields/${ids[0]}`, { archived: false });
    expect(back.body.code).toBe("TOO_MANY_FIELDS");
    for (const id of ids) await api("DELETE", `/custom-fields/${id}`);
    expect(open()).toBe(1);
  });

  test("only who may change the settings changes fields, everybody reads them", async () => {
    await api("POST", "/users", {
      username: "clerk",
      password: "Clerkpass123word",
      role: "Accountant",
    });
    const clerk = await login("clerk", "Clerkpass123word");
    expect(
      (await api("GET", "/custom-fields?place=document", undefined, clerk)).body.data[0].key,
    ).toBe("po_number");
    for (const [method, path, body] of [
      ["POST", "/custom-fields", { place: "document", label: "X", type: "text" }],
      ["PUT", `/custom-fields/${fields.po.id}`, { label: "X" }],
      ["PUT", "/custom-fields/order", { place: "document", ids: [] }],
      ["DELETE", `/custom-fields/${fields.po.id}`, undefined],
    ] as const) {
      expect((await api(method, path, body, clerk)).status).toBe(403);
    }
    expect((await app.request("/api/v1/custom-fields")).status).toBe(401);
  });
});

describe("values", () => {
  const send = (custom_fields: unknown, items: object[] = [line]) =>
    api("POST", "/invoices", {
      customer_id: customerId,
      issue_date: todayIso(),
      custom_fields,
      items,
    });

  test("every type goes in and comes out", async () => {
    const { status, body } = await send(all, [{ ...line, custom_fields: { serial_number: "A" } }]);
    expect(status).toBe(201);
    expect(body.data.custom_fields).toEqual(all);
    expect(body.data.custom_field_labels.po_number).toBe("PO number");
    expect(body.data.items[0].custom_fields).toEqual({ serial_number: "A" });
    // What GET returns can go back in a PUT.
    const { data } = (await api("GET", `/invoices/${body.data.id}`)).body;
    const put = await api("PUT", `/invoices/${body.data.id}`, data);
    expect([put.status, put.body.data.custom_fields]).toEqual([200, all]);
    // Neither of the columns behind them is in an answer.
    for (const path of [
      `/invoices/${data.id}`,
      "/invoices",
      `/customers/${customerId}`,
      "/customers",
    ]) {
      const text = JSON.stringify((await api("GET", path)).body);
      expect(text).not.toContain("custom_values");
      expect(text).not.toContain("customer_fields");
    }
  });

  for (const [name, value, message] of [
    ["unknown", "x", 'There is no field "unknown"'],
    ["__proto__x", "x", 'There is no field "__proto__x"'],
    ["po_number", 5, '"PO number" must be a text'],
    ["po_number", "x".repeat(501), '"PO number" can have up to 500 characters'],
    ["hours", "12", '"Hours" must be a number'],
    ["start", "24.12.2026", '"Start" must be a date such as 2026-12-31'],
    ["start", "2026-02-30", '"Start" must be a date such as 2026-12-31'],
    ["urgent", "yes", '"Urgent" must be true or false'],
    ["team", "West", '"Team" has no choice "West"'],
    ["site", "javascript:alert(1)", '"Site" must be a link that starts with http:// or https://'],
    ["site", "a.example", '"Site" must be a link that starts with http:// or https://'],
  ] as const) {
    test(`refuses ${name}: ${String(value).slice(0, 20)}`, async () => {
      const { status, body } = await send({ [name]: value });
      expect(status).toBe(400);
      expect(body.errors[`custom_fields.${name}`]).toEqual([message]);
    });
  }

  test("names the line a wrong value is on", async () => {
    const { body } = await send({}, [line, { ...line, custom_fields: { nope: 1 } }]);
    expect(Object.keys(body.errors)).toEqual(["items.1.custom_fields.nope"]);
  });

  test("nothing, an empty text and a box without a tick are no value", async () => {
    const { body } = await send({
      po_number: " ",
      hours: null,
      urgent: false,
      start: "",
      team: "",
    });
    expect(body.data.custom_fields).toEqual({});
    expect((await send({ hours: 0 })).body.data.custom_fields).toEqual({ hours: 0 });
  });

  test("a body without fields keeps them, one with fields replaces them", async () => {
    const { id } = invoice();
    const old = await api("PUT", `/invoices/${id}`, { ...base, items: [line, line] });
    hasAll(old.body.data);
    // Another order of the lines, and one more: each keeps its own by its text.
    const other = { ...line, description: "Other" };
    const moved = await api("PUT", `/invoices/${id}`, { ...base, items: [other, line, line] });
    expect(moved.body.data.items.map((item: any) => item.custom_fields)).toEqual([
      {},
      { serial_number: "SN-7" },
      {},
    ]);
    const one = await api("PUT", `/invoices/${id}`, {
      ...base,
      custom_fields: { hours: 3 },
      items: [{ ...line, custom_fields: null }],
    });
    expect(one.body.data.custom_fields).toEqual({ hours: 3 });
    expect(one.body.data.items[0].custom_fields).toEqual({});
    const none = await api("PUT", `/invoices/${id}`, {
      ...base,
      custom_fields: null,
      items: [line],
    });
    expect(none.body.data.custom_fields).toEqual({});
  });

  test("customers and quotes take them too", async () => {
    const customer = await api("POST", "/customers", {
      name: "Second",
      custom_fields: { segment: "B2B" },
    });
    expect(customer.body.data.custom_fields).toEqual({ segment: "B2B" });
    const { id } = customer.body.data;
    expect(
      (await api("PUT", `/customers/${id}`, { name: "Third" })).body.data.custom_fields,
    ).toEqual({
      segment: "B2B",
    });
    expect(
      (await api("PUT", `/customers/${id}`, { name: "Third", custom_fields: {} })).body.data
        .custom_fields,
    ).toEqual({});
    expect(
      (await api("POST", "/customers", { name: "X", custom_fields: { hours: 1 } })).status,
    ).toBe(400);
    const made = await api("POST", "/quotes", {
      customer_id: customerId,
      issue_date: todayIso(),
      custom_fields: all,
      items: [{ ...line, custom_fields: { serial_number: "SN-7" } }, line],
    });
    hasAll(made.body.data);
  });

  test("a heading has none", () => {
    const { items } = invoice({
      items: [{ ...line, kind: "heading", custom_fields: { serial_number: "X" } }, line],
    });
    expect(items[0].custom_fields).toEqual({});
  });

  test("required asks in the web forms only", async () => {
    updateCustomField(fields.po.id, { required: true });
    expect((await send({})).status).toBe(201);
    updateCustomField(fields.po.id, { required: false });
  });

  test("what a document goes out without is named before it is sent", async () => {
    const names = async (path: string, method = "POST") =>
      (await api(method, path)).body.data.missing_fields;
    const required = [fields.po, fields.serial, fields.segment];
    for (const { id } of required) updateCustomField(id, { required: true });
    const { id } = invoice({
      custom_fields: {},
      items: [
        { ...line, kind: "heading", description: "Head" },
        { ...line, custom_fields: { serial_number: "SN-7" } },
        line,
      ],
    });
    const missing = ["PO number", "Serial number", "Segment"];
    expect(await names(`/invoices/${id}/email-draft`)).toEqual(missing);
    expect(await names(`/invoices/${id}`, "GET")).toEqual(missing);
    expect(await names(`/quotes/${quote().id}/email-draft`)).toEqual(["Serial number", "Segment"]);
    // One that is not used any more is not asked for.
    updateCustomField(fields.segment.id, { archived: true });
    expect(await names(`/quotes/${quote().id}/email-draft`)).toEqual(["Serial number"]);
    markSent(id);
    expect(await names(`/invoices/${id}`, "GET")).toBeUndefined();
    updateCustomField(fields.segment.id, { archived: false });
    for (const field of required) updateCustomField(field.id, { required: false });
  });
});

describe("copies", () => {
  test("a duplicate, a credit note, a quote and back, a recurring run", async () => {
    const { id } = invoice();
    hasAll(duplicateInvoice(id));
    const again = createQuoteFromInvoice(id);
    if (!again.success) throw new Error(again.error);
    hasAll(again.data);
    hasAll(duplicateQuote(again.data.id));
    const converted = convertToInvoice(again.data.id);
    if (!converted.success) throw new Error(converted.error);
    hasAll(getInvoice(converted.data.invoice_id));

    const recurring = createRecurring({
      customer_id: customerId,
      template_invoice_id: id,
      frequency: "monthly",
      interval_value: 1,
      next_run_date: todayIso(),
    } as Parameters<typeof createRecurring>[0]);
    hasAll(getInvoice((await generateInvoice(recurring.id))!));

    markSent(id);
    const note = createCreditNote(id);
    if (!note.success) throw new Error(note.error);
    hasAll(note.data);
  });

  test("every instalment of a quote", () => {
    const parts = convertQuoteToInvoices(quote().id, [
      { value: 50, unit: "percent", due_offset_days: 0 },
      { value: 50, unit: "percent", due_offset_days: 30 },
    ]);
    if (!parts.success) throw new Error(parts.error);
    for (const { id } of parts.data.invoices) hasAll(getInvoice(id));
  });

  test("a merged draft keeps what its drafts agree on", () => {
    const first = invoice();
    const second = invoice({ custom_fields: { ...all, po_number: "PO-2" } });
    const merged = createConsolidated({
      customer_id: customerId,
      invoice_ids: [first.id, second.id],
    });
    const { po_number: _, ...same } = all;
    expect(merged.custom_fields).toEqual(same);
    expect(merged.items.map((item) => item.custom_fields)).toEqual([
      { serial_number: "SN-7" },
      {},
      { serial_number: "SN-7" },
      {},
    ]);
  });

  test("a new document takes over what its customer has under the same key", () => {
    const { id } = createCustomer({
      name: "With PO",
      custom_fields: { po_number: "FRAME-9", segment: "B2B" },
    });
    expect(invoice({ customer_id: id, custom_fields: undefined }).custom_fields).toEqual({
      po_number: "FRAME-9",
    });
    expect(quote({ customer_id: id, custom_fields: undefined }).custom_fields).toEqual({
      po_number: "FRAME-9",
    });
    expect(invoice({ customer_id: id, custom_fields: {} }).custom_fields).toEqual({});
  });
});

describe("changing a field", () => {
  test("a new label reaches drafts and leaves what is out alone", () => {
    const draft = invoice();
    const sent = invoice();
    markSent(sent.id);
    const open = quote();
    const out = quote();
    publishQuote(out.id);
    updateCustomField(fields.po.id, { label: "Order no." });
    const label = (doc: { custom_field_labels: Record<string, string> } | null) =>
      doc!.custom_field_labels.po_number;
    expect(label(getInvoice(draft.id))).toBe("Order no.");
    expect(label(getInvoice(sent.id))).toBe("PO number");
    expect(label(getQuote(open.id))).toBe("Order no.");
    expect(label(getQuote(out.id))).toBe("PO number");
    // A quote that is out can still be edited, and goes out again with it.
    updateQuote(out.id, { ...base, custom_fields: all, items: [line] });
    expect(label(getQuote(out.id))).toBe("Order no.");
    updateCustomField(fields.po.id, { label: "PO number" });
  });

  test("a choice that was taken out stays where it is picked", async () => {
    const { id } = invoice();
    updateCustomField(fields.team.id, { options: ["North", "West"] });
    expect(getInvoice(id)!.custom_fields.team).toBe("South");
    const { data } = (await api("GET", `/invoices/${id}`)).body;
    expect((await api("PUT", `/invoices/${id}`, data)).body.data.custom_fields.team).toBe("South");
    expect(listCustomFields("document").find((f) => f.key === "team")!.options).toEqual([
      "North",
      "West",
    ]);
    updateCustomField(fields.team.id, { options: ["North", "South"] });
  });

  test("the order of the fields is the order of the values", async () => {
    const draft = invoice();
    const ids = [fields.site.id, fields.po.id];
    const { body } = await api("PUT", "/custom-fields/order", { place: "document", ids });
    expect(body.data.map((f: CustomField) => f.key)).toEqual([
      "site",
      "po_number",
      "hours",
      "start",
      "urgent",
      "team",
    ]);
    expect(Object.keys(getInvoice(draft.id)!.custom_fields).slice(0, 2)).toEqual([
      "site",
      "po_number",
    ]);
  });

  test("a field in use is archived, not deleted, and its values stay", async () => {
    const { id } = invoice();
    const refused = await api("DELETE", `/custom-fields/${fields.hours.id}`);
    expect([refused.status, refused.body.code]).toEqual([409, "CUSTOM_FIELD_IN_USE"]);
    await api("PUT", `/custom-fields/${fields.hours.id}`, { archived: true });
    hasAll(getInvoice(id));
    hasAll(duplicateInvoice(id));
    const { data } = (await api("GET", `/invoices/${id}`)).body;
    expect((await api("PUT", `/invoices/${id}`, data)).status).toBe(200);
    await api("PUT", `/custom-fields/${fields.hours.id}`, { archived: false });
  });
});

describe("the fields of the customer on a document", () => {
  const printed = (table: string, id: string) =>
    (
      getDb().query(`SELECT customer_fields FROM ${table} WHERE id = ?`).get(id) as {
        customer_fields: string | null;
      }
    ).customer_fields;

  test("are those of the day it went out", () => {
    const { id } = createCustomer({ name: "Segmented", custom_fields: { segment: "Old" } });
    const draft = invoice({ customer_id: id });
    const sent = invoice({ customer_id: id });
    markSent(sent.id);
    const out = quote({ customer_id: id });
    publishQuote(out.id);
    updateCustomer(id, { name: "Segmented", custom_fields: { segment: "New" } });
    expect(printed("invoices", draft.id)).toBeNull();
    expect(printed("invoices", sent.id)).toContain('"Old"');
    expect(printed("quotes", out.id)).toContain('"Old"');
    updateQuote(out.id, { ...base, customer_id: id, items: [line] });
    expect(printed("quotes", out.id)).toContain('"New"');
    updateInvoice(draft.id, { ...base, customer_id: id, items: [line] });
    expect(printed("invoices", draft.id)).toBeNull();
  });
});

describe("on paper", () => {
  beforeAll(() => updateSettings({ date_format: "DD.MM.YYYY" }));
  const templateId = (name: string) =>
    (getDb().query("SELECT id FROM templates WHERE name = ?").get(name) as { id: string }).id;
  const text = (html: string | null) =>
    html!
      .replace(/<style[\s\S]*?<\/style>/g, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
  const german = () =>
    createCustomer({
      name: "Papier GmbH",
      language: "de-DE",
      custom_fields: { segment: "B2B-Kunde", po_number: "RAHMEN-1" },
    }).id;

  for (const { name } of BUILTIN_TEMPLATES) {
    test(`${name} prints them on an invoice and a quote`, () => {
      const data = { customer_id: german(), template_id: templateId(name) };
      for (const html of [renderInvoiceHtml(invoice(data).id), renderQuoteHtml(quote(data).id)]) {
        const page = text(html);
        for (const part of ["PO number", "PO-1", "12,5", "02.11.2026", "Ja", "South", "SN-7"]) {
          expect(page).toContain(part);
        }
        expect(html).toContain('<a href="https:&#x2F;&#x2F;a.example&#x2F;x">');
        // Fields of customers print when they are asked to, which these are not.
        expect(page).not.toContain("B2B-Kunde");
        expect(page.split("SN-7")).toHaveLength(2);
      }
    });
  }

  test("those of the customer once they are asked for, on drafts from then on", () => {
    const data = { customer_id: german(), template_id: templateId("Swiss") };
    const sent = invoice(data);
    markSent(sent.id);
    const draft = invoice(data);
    updateCustomField(fields.segment.id, { show_on_documents: true });
    expect(text(renderInvoiceHtml(draft.id))).toContain("Segment: B2B-Kunde");
    expect(text(renderInvoiceHtml(sent.id))).not.toContain("B2B-Kunde");
    updateCustomField(fields.segment.id, { show_on_documents: false });
  });

  test("a template can print one by its key, and a line never that of its document", () => {
    const own = createTemplate({
      name: "Keys",
      html_content:
        "[{{custom.po_number}}|{{custom.nothing}}|{{customer.custom.segment}}]{{#lines}}({{description}}:{{custom.serial_number}}:{{#custom_fields}}{{key}}{{/custom_fields}}){{/lines}}",
    });
    const { id } = invoice({
      customer_id: german(),
      template_id: own.id,
      items: [
        { ...line, kind: "heading", description: "Head" },
        { ...line, custom_fields: { serial_number: "SN-7" } },
        line,
      ],
    });
    expect(renderInvoiceHtml(id)).toContain(
      "[PO-1||B2B-Kunde](Head::)(Work:SN-7:serial_number)(Work::)",
    );
  });

  test("the editor shows your fields with a sample of each", async () => {
    const html = "{{#custom_fields}}{{label}}={{value}};{{/custom_fields}}";
    const res = await app.request("/api/v1/templates/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ html_content: html }),
    });
    const page = await res.text();
    for (const part of ["PO number=ABC-123;", "Urgent=Yes;", "Team=North;"]) {
      expect(page).toContain(part);
    }
  });
});

describe("around it", () => {
  test("the public pages keep them to themselves", async () => {
    const { id } = invoice();
    markSent(id);
    const { body } = await api("POST", `/invoices/${id}/publish`);
    const open = await api("GET", `/public/invoices/${body.data.share_token}`, undefined, "");
    expect(open.status).toBe(200);
    expect(JSON.stringify(open.body)).not.toContain("custom_field");
    const shared = publishQuote(quote().id)!;
    const page = await api("GET", `/public/quotes/${shared.share_token}`, undefined, "");
    expect(page.status).toBe(200);
    expect(JSON.stringify(page.body)).not.toContain("custom_field");
  });

  test("lists and the search find a value", async () => {
    const { id } = invoice({
      custom_fields: { po_number: "FIND-ME-1" },
      items: [{ ...line, custom_fields: { serial_number: "SERIAL-99" } }],
    });
    createCustomer({ name: "Hidden", custom_fields: { segment: "Aerospace" } });
    const found = async (path: string) =>
      (await api("GET", path)).body.data.items.map((row: any) => row.id ?? row.name);
    expect(await found("/invoices?search=find-me")).toEqual([id]);
    expect(await found("/invoices?search=serial-99")).toEqual([id]);
    expect(await found("/invoices?search=serial_number")).toEqual([]);
    expect(await found("/quotes?search=PO-1")).not.toEqual([]);
    expect(await found("/customers?search=aerosp")).toHaveLength(1);
    expect(search("SERIAL-99").map((hit) => [hit.kind, hit.id])).toEqual([["invoice", id]]);
    expect(search("find-me")).toHaveLength(1);
    expect(search("Aerospace").map((hit) => hit.title)).toEqual(["Hidden"]);
  });
});

test("a webhook carries those of its document", async () => {
  const hook = createWebhook({
    name: "Fields",
    url: "http://127.0.0.1:9/",
    events: ["invoice.paid"],
  });
  await dispatchEvent("invoice.paid", { invoice_id: invoice().id });
  await dispatchEvent("invoice.paid", { invoice_id: invoice({ custom_fields: {} }).id });
  const sent = listDeliveries(hook.id).map((delivery) => JSON.parse(delivery.payload ?? ""));
  expect(sent).toHaveLength(2);
  expect(
    JSON.stringify(sent.map((body) => body.data?.custom_fields ?? body.custom_fields)),
  ).toContain('"po_number":"PO-1"');
  expect(sent.filter((body) => JSON.stringify(body).includes("custom_fields"))).toHaveLength(1);
  deleteWebhook(hook.id);
});

test("an invoice CSV takes them in and gives them out", async () => {
  const csv = "Number,Client,Date,Amount,PO number,Hours\nOLD-1,CSV Buyer,2026-01-05,100,PO-55,7.5";
  const form = new FormData();
  form.set("csv", new File([csv], "invoices.csv", { type: "text/csv" }));
  const preview = await app.request("/api/v1/invoices/import/preview", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const { data } = (await preview.json()) as any;
  expect(data.custom_fields).toContainEqual({ name: "custom:po_number", label: "PO number" });
  const mapping = {
    0: "invoice_number",
    1: "customer_name",
    2: "issue_date",
    3: "total",
    4: "custom:po_number",
    5: "custom:hours",
  };
  const done = await api("POST", "/invoices/import", { csv, mapping, dry_run: false });
  expect(done.body.data).toMatchObject({ created: 1, errors: [] });
  const list = await api("GET", "/invoices?search=PO-55");
  expect(list.body.data.items[0].custom_fields).toEqual({ po_number: "PO-55", hours: 7.5 });
  const res = await app.request("/api/v1/invoices/export/csv", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const [head, ...rows] = (await res.text()).split("\n");
  expect(head).toContain("Site,PO number,Hours,Start,Urgent,Team");
  expect(rows.find((row) => row.includes("OLD-1"))).toContain("PO-55,7.5");
});

test("the amounts of an invoice CSV show how a field's number is written", async () => {
  const { planInvoiceImport } = await import("../services/invoice-import.service");
  const hours = (total: string) =>
    planInvoiceImport(
      ["Number", "Client", "Date", "Amount", "Hours"],
      [["OLD-2", "CSV Buyer", "2026-01-05", total, "1.250"]],
      {
        0: "invoice_number",
        1: "customer_name",
        2: "issue_date",
        3: "total",
        4: "custom:hours",
      },
    ).invoices[0].custom_fields;
  expect(hours("100,00")).toEqual({ hours: 1250 });
  expect(hours("100.00")).toEqual({ hours: 1.25 });
});

test("a CSV export has a column for each field, and an import reads them again", async () => {
  const { id } = createCustomer({
    name: "CSV Customer",
    custom_fields: { po_number: "FRAME-1", segment: "=SUM(A1)" },
  });
  const res = await app.request("/api/v1/customers/export/csv", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const csv = await res.text();
  expect(csv.split("\n")[0]).toContain("PO number,Segment");
  const form = new FormData();
  form.set("csv", new File([csv], "customers.csv", { type: "text/csv" }));
  const preview = await app.request("/api/v1/customers/import/preview", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const { data } = (await preview.json()) as any;
  expect(Object.values(data.suggested_mapping)).toContain("custom:po_number");
  expect(Object.values(data.suggested_mapping)).toContain("custom:segment");
  updateCustomer(id, { name: "Renamed" });
  const { planCustomerImport } = await import("../services/customer-import.service");
  const { parseCsv } = await import("../utils/csv-parser");
  const { headers, rows } = parseCsv(csv);
  const plan = planCustomerImport(headers, rows, data.suggested_mapping);
  const planned = JSON.stringify(plan);
  expect(planned).toContain('"po_number":"FRAME-1"');
  expect(planned).toContain('"segment":"=SUM(A1)"');
});
