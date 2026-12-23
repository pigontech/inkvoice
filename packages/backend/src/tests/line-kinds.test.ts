// Headings, text lines and subtotals between the items of an invoice or quote:
// they order the document, and no amount, report or export knows about them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getInvoiceExportRows } from "../services/accounting-export.service";
import { createToken } from "../services/api-token.service";
import { createCustomer } from "../services/customer.service";
import { buildDatevFile } from "../services/datev-export.service";
import {
  createConsolidated,
  createCreditNote,
  createInvoice,
  duplicateInvoice,
  getInvoice,
  markPaid,
  markSent,
  updateInvoice,
} from "../services/invoice.service";
import { renderInvoiceHtml, renderQuoteHtml } from "../services/pdf.service";
import {
  convertQuoteToInvoices,
  convertToInvoice,
  createQuote,
  createQuoteFromInvoice,
  duplicateQuote,
  getQuote,
  updateQuote,
} from "../services/quote.service";
import { createRecurring, generateInvoice } from "../services/recurring.service";
import { getRevenueByProduct } from "../services/report.service";
import { updateSettings } from "../services/settings.service";
import { createTemplate } from "../services/template.service";
import { todayIso } from "../utils/date";
import { resetEnvCache } from "../utils/env";
import { subtotalAmounts } from "../utils/line-kinds";
import { buildXmlInvoiceData } from "../xml/build-data";

const TEST_DB = "./data/test-line-kinds.db";
let app: Hono;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  customerId = createCustomer({ name: "Structured Co" }).id;
});

afterAll(() => {
  delete process.env.RATE_LIMIT_ENABLED;
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

type Lines = Parameters<typeof createInvoice>[0]["items"];
const other = (kind: "text" | "heading" | "subtotal", description = "") => ({
  kind,
  description,
  quantity: 0,
  unit_price: 0,
});
const design = { description: "Design", quantity: 3, unit_price: 33.33, tax_rate: 19 };
const print = { description: "Print", quantity: 7, unit_price: 9.99, tax_rate: 7 };
const free = { description: "Sample", quantity: 1, unit_price: 12.5, tax_rate: 0 };

const LINES: Lines = [
  other("heading", "Phase 1"),
  design,
  other("text", "Two rounds of changes"),
  print,
  other("subtotal"),
  other("heading", "Phase 2"),
  free,
  other("subtotal", "Total of phase 2"),
];
const KINDS = ["heading", "item", "text", "item", "subtotal", "heading", "item", "subtotal"];
const ITEMS = LINES.filter((line) => !line.kind);

const ordered = (lines: Lines) => lines.map((line, i) => ({ ...line, sort_order: i }));
const invoiceWith = (
  items: Lines,
  extra: Partial<Parameters<typeof createInvoice>[0]> = {},
  customer = customerId,
) =>
  createInvoice({
    customer_id: customer,
    issue_date: todayIso(),
    items: ordered(items),
    ...extra,
  });
const quoteWith = (items: Lines, extra: Partial<Parameters<typeof createQuote>[0]> = {}) =>
  createQuote({ customer_id: customerId, issue_date: todayIso(), items: ordered(items), ...extra });

const kindsOf = (document: { items: { kind: string }[] }) => document.items.map((i) => i.kind);
const textsOf = (document: { items: { description: string }[] }) =>
  document.items.map((i) => i.description);
const amountsOf = ({
  subtotal,
  discount_amount,
  tax_total,
  total,
  tax_summary,
}: Pick<
  NonNullable<ReturnType<typeof getInvoice>>,
  "subtotal" | "discount_amount" | "tax_total" | "total" | "tax_summary"
>) => ({ subtotal, discount_amount, tax_total, total, tax_summary });

describe("amounts", () => {
  for (const prices_include_tax of [false, true]) {
    for (const [discount_type, discount_value] of [
      [null, 0],
      ["percentage", 7.5],
      ["amount", 33.33],
    ] as const) {
      const name = `prices ${prices_include_tax ? "with" : "without"} tax, discount ${discount_type}`;
      test(`stay the same: ${name}`, () => {
        const options = { prices_include_tax, discount_type, discount_value };
        const plain = invoiceWith(ITEMS, options);
        const structured = invoiceWith(LINES, options);
        expect(amountsOf(structured)).toEqual(amountsOf(plain));
        const money = (i: (typeof plain.items)[number]) => [i.line_total, i.tax_amount];
        expect(structured.items.filter((i) => i.kind === "item").map(money)).toEqual(
          plain.items.map(money),
        );
        expect(amountsOf(quoteWith(LINES, options) as never)).toEqual(
          amountsOf(quoteWith(ITEMS, options) as never),
        );
      });
    }
  }

  test("a line that is no item keeps its text only", () => {
    const { items } = invoiceWith([
      { ...design, kind: "heading", product_id: "nothing", tax_id: "nothing" },
      design,
    ]);
    expect(items[0]).toMatchObject({
      kind: "heading",
      description: "Design",
      product_id: null,
      tax_id: null,
      quantity: 0,
      unit_price: 0,
      unit: "",
      tax_rate: 0,
      tax_amount: 0,
      line_total: 0,
    });
    expect(items[1]).toMatchObject({ kind: "item", unit: "piece" });
  });

  test("a subtotal adds the items since the last heading or subtotal", () => {
    const line = (kind: string, line_total = 0) => ({ kind, line_total }) as never;
    const amounts = subtotalAmounts(
      [
        line("item", 0.1),
        line("item", 0.2),
        line("subtotal"),
        line("item", 5),
        line("text"),
        line("item", -1),
        line("subtotal"),
        line("item", 7),
        line("heading"),
        line("item", 8),
        line("subtotal"),
        line("subtotal"),
      ],
      (l: { line_total: number }) => l.line_total,
    );
    expect(amounts.filter((a) => a !== null)).toEqual([0.3, 4, 8, 0]);
  });
});

test("a subtotal without a text is called Subtotal, in the language of the document", () => {
  expect(invoiceWith(LINES).items[4].description).toBe("Subtotal");
  expect(invoiceWith(LINES, { locale: "de" }).items[4].description).toBe("Zwischensumme");
  expect(quoteWith(LINES, { locale: "fr" }).items[4].description).toBe("Sous-total");
});

describe("a copy keeps the lines and their order:", () => {
  const same = (copy: Parameters<typeof kindsOf>[0] & Parameters<typeof textsOf>[0]) => {
    expect(kindsOf(copy)).toEqual(KINDS);
    expect(textsOf(copy)).toEqual(textsOf(invoiceWith(LINES)));
  };

  test("a duplicate of an invoice", () => same(duplicateInvoice(invoiceWith(LINES).id)!));

  test("a recurring invoice", async () => {
    const template = invoiceWith(LINES);
    const schedule = createRecurring({
      customer_id: customerId,
      template_invoice_id: template.id,
      frequency: "monthly",
      next_run_date: todayIso(),
    });
    same(getInvoice((await generateInvoice(schedule.id))!)!);
  });

  test("a duplicate of a quote", () => same(duplicateQuote(quoteWith(LINES).id)!));

  test("a quote made from an invoice", () => {
    const result = createQuoteFromInvoice(invoiceWith(LINES).id);
    if (!result.success) throw new Error(result.error);
    same(result.data);
  });

  test("a quote turned into an invoice", () => {
    const result = convertToInvoice(quoteWith(LINES).id);
    if (!result.success) throw new Error(result.error);
    same(getInvoice(result.data.invoice_id)!);
  });

  test("the instalments of a quote, which still add up to it", () => {
    const quote = quoteWith(LINES, { discount_type: "amount", discount_value: 10 });
    const third = { value: 33.33, unit: "percent" as const, due_offset_days: 0 };
    const result = convertQuoteToInvoices(quote.id, [third, third, { ...third, value: 33.34 }]);
    if (!result.success) throw new Error(result.error);
    const invoices = result.data.invoices.map((i) => getInvoice(i.id)!);
    for (const invoice of invoices) same(invoice);
    const sum = invoices.reduce((total, invoice) => total + invoice.total, 0);
    expect(sum).toBeCloseTo(quote.total, 8);
  });

  test("a merged invoice", () => {
    const customer = createCustomer({ name: "Merging Co" }).id;
    const drafts = [LINES, LINES].map((lines) => invoiceWith(lines, {}, customer));
    const merged = createConsolidated({
      customer_id: customer,
      invoice_ids: drafts.map((d) => d.id),
    });
    expect(kindsOf(merged)).toEqual([...KINDS, ...KINDS]);
    expect(merged.subtotal).toBeCloseTo(2 * drafts[0].subtotal, 8);
  });
});

describe("credit notes", () => {
  const issued = () => markSent(invoiceWith(LINES, { prices_include_tax: true }).id)!;

  test("for the whole invoice keep its lines and take off its total", () => {
    const invoice = issued();
    const result = createCreditNote(invoice.id);
    if (!result.success) throw new Error(result.error);
    expect(kindsOf(result.data)).toEqual(KINDS);
    expect(result.data.total).toBe(-invoice.total);
  });

  test("for some items have only those, and a heading can't be credited", () => {
    const invoice = issued();
    const line = (at: number, quantity = 1) => ({ item_id: invoice.items[at].id, quantity });
    const result = createCreditNote(invoice.id, { items: [line(1), line(6)] });
    if (!result.success) throw new Error(result.error);
    expect(textsOf(result.data)).toEqual(["Design", "Sample"]);
    expect(createCreditNote(invoice.id, { items: [line(0)] }).success).toBe(false);
  });
});

describe("on paper", () => {
  /** The cells of every row, and what kind of row it is. */
  const rows = (html: string | null) => {
    const table = html?.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] ?? "";
    return [...table.matchAll(/<tr(?: class="([^"]*)")?>([\s\S]*?)<\/tr>/g)]
      .filter(([, kind]) => kind !== "empty-row")
      .map(([, kind, row]) => ({
        kind,
        cells: [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) =>
          cell
            .replace(/<[^>]*>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        ),
      }));
  };
  const firstAndLast = (row: { cells: string[] }) => [row.cells[0], row.cells.at(-1)];
  const templates = () =>
    getDb().query("SELECT id, name FROM templates WHERE type = 'builtin'").all() as {
      id: string;
      name: string;
    }[];

  test("every built-in template shows the kinds, on an invoice and on a quote", () => {
    expect(templates()).toHaveLength(5);
    for (const { id: template_id } of templates()) {
      const options = { template_id, locale: "en-US", currency: "USD" };
      for (const html of [
        renderInvoiceHtml(invoiceWith(LINES, options).id),
        renderQuoteHtml(quoteWith(LINES, options).id),
      ]) {
        const printed = rows(html);
        expect(printed.map((row) => row.kind ?? "line")).toEqual([
          "group-header",
          "line",
          "line-text",
          "line",
          "group-subtotal",
          "group-header",
          "line",
          "group-subtotal",
        ]);
        expect([0, 2, 5].map((i) => printed[i].cells)).toEqual([
          ["Phase 1"],
          ["Two rounds of changes"],
          ["Phase 2"],
        ]);
        expect([4, 7].map((i) => firstAndLast(printed[i]))).toEqual([
          ["Subtotal", "$169.92"],
          ["Total of phase 2", "$12.50"],
        ]);
      }
    }
  });

  test("a subtotal prints in the language of the document, whichever it was saved in", () => {
    const { id } = invoiceWith(LINES, { locale: "de" });
    getDb().run("UPDATE invoices SET locale = 'es' WHERE id = ?", [id]);
    expect(rows(renderInvoiceHtml(id))[4].cells[0]).toBe("Subtotal");
    getDb().run("UPDATE invoices SET locale = 'fr' WHERE id = ?", [id]);
    expect(rows(renderInvoiceHtml(id))[4].cells[0]).toBe("Sous-total");
    expect(getInvoice(id)!.items[4].description).toBe("Zwischensumme");
  });

  test("a template from before the kinds prints their text and no zeros", () => {
    const ours = createTemplate({
      name: "Ours",
      html_content: `<table><tbody>{{#items}}<tr><td>{{description}}</td><td>{{quantity}} {{unit}}</td>
        <td>{{formatted_unit_price}}</td><td>{{tax_rate}}%</td><td>{{tax_label}}</td>
        <td>{{line_total}}</td><td>{{formatted_line_total}}</td></tr>{{/items}}</tbody></table>`,
    });
    const options = { template_id: ours.id, locale: "en-US", currency: "USD" };
    const printed = rows(renderInvoiceHtml(invoiceWith(LINES, options).id)).map((r) => r.cells);
    expect(printed[0]).toEqual(["Phase 1", "", "", "", "", "", ""]);
    expect(printed[2]).toEqual(["Two rounds of changes", "", "", "", "", "", ""]);
    expect(printed[4]).toEqual(["Subtotal", "", "", "", "", "", "$169.92"]);
    expect(printed[6]).toEqual(["Sample", "1 piece", "$12.50", "0%", "0%", "12.5", "$12.50"]);
  });

  test("a merged invoice prints the lines of its drafts under their headings", () => {
    const customer = createCustomer({ name: "Headed Co" }).id;
    const drafts = ["2026-10-05", "2026-11-05"].map((issue_date) =>
      invoiceWith([design, other("subtotal", "So far"), print], { issue_date }, customer),
    );
    const merged = createConsolidated({
      customer_id: customer,
      invoice_ids: drafts.map((d) => d.id),
    });
    for (const { id } of templates()) {
      getDb().run("UPDATE invoices SET template_id = ? WHERE id = ?", [id, merged.id]);
      const printed = rows(renderInvoiceHtml(merged.id));
      expect(printed.map((row) => row.kind ?? "line")).toEqual(
        Array(2).fill(["group-header", "line", "group-subtotal", "line", "group-subtotal"]).flat(),
      );
      expect(printed[7].cells.at(-1)).toContain("99.99");
      expect(printed[9].cells.at(-1)).toContain("169.92");
    }
  });
});

describe("in an e-invoice", () => {
  test("only the items are lines, the rest is what stands between them", () => {
    const { id } = invoiceWith(LINES, { discount_type: "percentage", discount_value: 10 });
    const plain = invoiceWith(ITEMS, { discount_type: "percentage", discount_value: 10 });
    const data = buildXmlInvoiceData(id);
    const without = buildXmlInvoiceData(plain.id);
    const lines = (d: typeof data) => d.items.map(({ id: _, ...line }) => line);
    expect(lines(data)).toEqual(lines(without));
    expect(data.tax_breakdown).toEqual(without.tax_breakdown);
    expect(without).not.toHaveProperty("between");
    expect(data.between).toEqual([
      { kind: "heading", text: "Phase 1", after: 0 },
      { kind: "text", text: "Two rounds of changes", after: 1 },
      { kind: "subtotal", text: "Subtotal", after: 2, amount: 169.92 },
      { kind: "heading", text: "Phase 2", after: 2 },
      { kind: "subtotal", text: "Total of phase 2", after: 3, amount: 12.5 },
    ]);
  });
});

describe("the API", () => {
  let token: string;
  beforeAll(() => {
    const { id } = getDb().query("SELECT id FROM users LIMIT 1").get() as { id: string };
    token = createToken(id, "lines", []).token;
  });
  const send = async (method: string, path: string, body?: unknown) => {
    const response = await app.request(`/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  const document = (items: unknown[]) => ({
    customer_id: customerId,
    issue_date: todayIso(),
    items,
  });

  for (const path of ["/invoices", "/quotes"]) {
    test(`${path} takes a heading without quantity and price`, async () => {
      const { status, body } = await send(
        "POST",
        path,
        document([
          { kind: "heading", description: "Phase 1", sort_order: 0 },
          { description: "Design", quantity: 1, unit_price: 5, sort_order: 1 },
          { kind: "subtotal", sort_order: 2 },
        ]),
      );
      expect(status).toBe(201);
      expect(kindsOf(body.data)).toEqual(["heading", "item", "subtotal"]);
      expect(textsOf(body.data)).toEqual(["Phase 1", "Design", "Subtotal"]);
    });

    test(`${path} wants an item, a text in every line and a kind it knows`, async () => {
      const item = { description: "Design", quantity: 1, unit_price: 5 };
      const refused = [
        [{ kind: "heading", description: "Phase 1" }],
        [item, { kind: "heading" }],
        [item, { kind: "text", description: "  " }],
        [item, { kind: "chapter", description: "Phase 1" }],
        [{ ...item, quantity: undefined }],
        [{ ...item, description: "" }],
      ];
      for (const items of refused) {
        const { status, body } = await send("POST", path, document(items));
        expect([status, Object.keys(body.errors ?? {}).length > 0]).toEqual([400, true]);
      }
    });
  }
});

describe("an update from a client that knows no kinds", () => {
  /** What the app sends: the fields of a line without its id and its kind. */
  const known = ({ items }: { items: NonNullable<ReturnType<typeof getInvoice>>["items"] }) =>
    items.map(({ description, quantity, unit_price, unit, tax_rate }, sort_order) => ({
      description,
      quantity,
      unit_price,
      unit: unit || "piece",
      tax_rate,
      sort_order,
    }));

  test("keeps the headings, texts and subtotals of an invoice", () => {
    const invoice = invoiceWith(LINES);
    const lines = known(invoice);
    lines[1].quantity = 4;
    const saved = updateInvoice(invoice.id, {
      customer_id: customerId,
      issue_date: invoice.issue_date,
      items: lines,
    })!;
    expect(kindsOf(saved)).toEqual(KINDS);
    expect(saved.items[0].unit).toBe("");
    expect(saved.items[1]).toMatchObject({ quantity: 4, line_total: 133.32 });
  });

  test("keeps those of a quote, also when some are gone or have moved", () => {
    const quote = quoteWith(LINES);
    const lines = known(quote as never).filter((_, i) => i !== 0 && i !== 2);
    lines.reverse().forEach((line, i) => {
      line.sort_order = i;
    });
    updateQuote(quote.id, { customer_id: customerId, issue_date: quote.issue_date, items: lines });
    expect(kindsOf(getQuote(quote.id)!)).toEqual([
      "subtotal",
      "item",
      "heading",
      "subtotal",
      "item",
      "item",
    ]);
  });

  test("an item for nothing stays an item", () => {
    const zero = { ...free, quantity: 0 };
    const invoice = invoiceWith([other("heading", "Extras"), zero, design]);
    const saved = updateInvoice(invoice.id, {
      customer_id: customerId,
      issue_date: invoice.issue_date,
      items: [...known(invoice), { ...zero, description: "Extras", unit: "", sort_order: 9 }],
    })!;
    expect(kindsOf(saved)).toEqual(["heading", "item", "item", "item"]);
  });
});

describe("reports and exports", () => {
  test("have the items only", () => {
    const invoice = markSent(
      invoiceWith([other("heading", "Only a heading"), design, other("subtotal", "Sum")]).id,
    )!;
    markPaid(invoice.id);
    const rows = getInvoiceExportRows({}).filter(
      (row) => row.invoice_number === invoice.invoice_number,
    );
    expect(rows.map((row) => row.item_description)).toEqual(["Design"]);
    const products = getRevenueByProduct({}).rows.map((product) => product.product_name);
    expect(products).toContain("Design");
    expect(products).not.toContain("Only a heading");
    expect(products).not.toContain("Sum");
  });

  test("DATEV books no line without a tax rate for them", () => {
    updateSettings({ base_currency: "EUR", currency: "EUR" });
    const lines = [other("heading", "Phase 1"), design, print, other("subtotal")];
    markSent(invoiceWith(lines, { issue_date: "2025-02-10" }).id);
    const { bookings } = buildDatevFile("invoices", {
      from: "2025-02-01",
      to: "2025-02-28",
      chart: "03",
      consultantNumber: 1001,
      clientNumber: 1,
      accountLength: 4,
      debtorAccount: 10000,
      bankAccount: 1200,
    });
    expect(bookings).toBe(2);
  });
});
