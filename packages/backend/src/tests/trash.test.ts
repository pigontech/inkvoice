// An invoice or a quote in the trash can be read, restored and deleted for good,
// nothing else. The first test takes the routes from the app itself, so a new one
// is tried as well; the second one fails until somebody says what a new route
// outside of /invoices/:id and /quotes/:id does with a document in the trash.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import "../plugins"; // registers the bank import
import { runPluginMigrations } from "../plugins/runner";
import { setPluginEnabled } from "../plugins/settings";
import { MCP_TOOLS } from "../routes/mcp";
import { createCustomer } from "../services/customer.service";
import {
  createInvoice,
  deleteInvoice,
  getInvoice,
  markSent,
  publishInvoice,
} from "../services/invoice.service";
import { recordPayment } from "../services/payment.service";
import { createQuote, deleteQuote, getQuote, publishQuote } from "../services/quote.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-trash.db";
let app: Hono;
let token: string;
let customerId: string;

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "trashtestpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-characters";
  process.env.RATE_LIMIT_ENABLED = "false";
  process.env.STRIPE_SECRET_KEY = "sk_test";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  resetEnvCache();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  token = (await call("POST", "/auth/login", { username: "admin", password: "trashtestpass123" }))
    .data.token;
  customerId = createCustomer({ name: "Trash customer", email: "a@client.example" }).id;
});

afterAll(() => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  resetEnvCache();
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

async function call(method: string, path: string, body?: unknown, bearer = token) {
  const res = await app.request(`/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, ...((await res.json().catch(() => ({}))) as any) };
}

const items = [{ description: "Work", quantity: 1, unit_price: 100 }];
const base = { issue_date: "2026-11-01", currency: "USD", items };

/** A paid, published invoice in the trash. */
function trashedInvoice() {
  const { id } = createInvoice({ customer_id: customerId, ...base });
  markSent(id);
  const shareToken = publishInvoice(id)!.share_token;
  const payment = recordPayment(id, {
    amount: 40,
    payment_date: "2026-11-02",
    method: "bank_transfer",
  });
  if (!payment.success) throw new Error(payment.error);
  deleteInvoice(id);
  return { id, shareToken, paymentId: payment.data.id };
}

function trashedQuote() {
  const { id } = createQuote({ customer_id: customerId, ...base });
  const shareToken = publishQuote(id)!.share_token;
  deleteQuote(id);
  return { id, shareToken };
}

const changing = () => [
  ...new Set(
    app.routes
      .filter((r) => ["POST", "PUT", "PATCH", "DELETE"].includes(r.method))
      .map((r) => `${r.method} ${r.path.replace("/api/v1", "")}`),
  ),
];
const UNDER_ID = /^\w+ \/(invoices|quotes)\/:id(\/|$)/;

test("every change of a document in the trash is refused, and it can be read", async () => {
  const invoice = trashedInvoice();
  const quote = trashedQuote();
  const before = [getInvoice(invoice.id), getQuote(quote.id)];
  const answers = new Map<string, unknown>();
  for (const route of changing().filter((r) => UNDER_ID.test(r))) {
    const [method, path] = route.split(" ");
    const { id } = path.startsWith("/invoices") ? invoice : quote;
    if (/\/(restore|permanent)$/.test(path)) continue;
    const url = path
      .replace(":id", id)
      .replace(":paymentId", invoice.paymentId)
      .replace(/:\w+/, "x");
    const { status, code } = await call(method, url, { customer_id: customerId, ...base });
    answers.set(route, code ?? status);
  }
  // It is there already.
  for (const route of ["DELETE /invoices/:id", "DELETE /quotes/:id"]) {
    expect(answers.get(route)).toBe(400);
    answers.delete(route);
  }
  expect(answers.size).toBeGreaterThan(30);
  expect([...answers].filter(([, answer]) => answer !== "IN_TRASH")).toEqual([]);
  expect([getInvoice(invoice.id), getQuote(quote.id)]).toEqual(before);

  for (const part of ["", "/payments", "/preview", "/comments", "/attachments", "/einvoices"]) {
    expect([part, (await call("GET", `/invoices/${invoice.id}${part}`)).status]).toEqual([
      part,
      200,
    ]);
  }
  expect((await call("GET", `/quotes/${quote.id}`)).status).toBe(200);
  expect((await call("POST", `/invoices/${invoice.id}/restore`)).status).toBe(200);
  expect((await call("POST", `/invoices/${invoice.id}/publish`)).status).toBe(200);
});

test("no other route changes one either", async () => {
  const invoice = trashedInvoice();
  const quote = trashedQuote();
  const before = [getInvoice(invoice.id), getQuote(quote.id)];
  const { data: portal } = await call("POST", `/customers/${customerId}/portal`, {});
  updateSettings({ stripe_enabled: "true" });
  getDb().run(
    `INSERT INTO einvoice_documents (id, invoice_id, format, xml_content, hash)
     VALUES ('doc', ?, 'peppol', '<x/>', 'hash')`,
    [invoice.id],
  );
  getDb().run(
    `INSERT INTO einvoice_transmissions
       (id, invoice_id, einvoice_document_id, transport_id, document_type, sender_scheme,
        sender_id, receiver_scheme, receiver_id, status)
     VALUES ('sent', ?, 'doc', 'peppol', 'invoice', '0204', '1', '0204', '2', 'failed')`,
    [invoice.id],
  );
  const refused: Record<string, () => Promise<unknown>> = {
    "POST /invoices/batch": async () => {
      const reasons = new Set<string>();
      for (const action of ["delete", "mark-paid", "mark-sent", "void", "write-off"]) {
        const { data } = await call("POST", "/invoices/batch", { action, ids: [invoice.id] });
        for (const error of data.errors) reasons.add(error.reason);
        if (data.succeeded) reasons.add(`${action} succeeded`);
      }
      return [...reasons];
    },
    "POST /invoices/consolidate": async () => {
      const { id } = createInvoice({ customer_id: customerId, ...base });
      const body = { customer_id: customerId, invoice_ids: [invoice.id, id] };
      return (await call("POST", "/invoices/consolidate", body)).status;
    },
    "POST /invoices/group-payments": async () => {
      const { id } = createInvoice({ customer_id: customerId, ...base });
      markSent(id);
      const body = {
        payment_date: "2026-11-03",
        allocations: [invoice.id, id].map((invoice_id) => ({ invoice_id, amount: 1 })),
      };
      return (await call("POST", "/invoices/group-payments", body)).code;
    },
    "PUT /invoices/exchange-rate": async () => {
      getDb().run("UPDATE invoices SET currency = 'NOK' WHERE id = ?", [invoice.id]);
      const body = { currency: "NOK", exchange_rate: 0.1 };
      const { data } = await call("PUT", "/invoices/exchange-rate", body);
      getDb().run("UPDATE invoices SET currency = 'USD' WHERE id = ?", [invoice.id]);
      return data.updated;
    },
    "POST /einvoices/:invoiceId/transmit": async () =>
      (await call("POST", `/einvoices/${invoice.id}/transmit`)).code,
    "POST /einvoices/transmissions/:id/retry": async () =>
      (await call("POST", "/einvoices/transmissions/sent/retry")).code,
    "POST /public/invoices/:shareToken/pay": async () =>
      (await call("POST", `/public/invoices/${invoice.shareToken}/pay`, {})).status,
    "POST /public/invoices/:shareToken/checkout/finish": async () => {
      const path = `/public/invoices/${invoice.shareToken}/checkout/finish`;
      return (await call("POST", path, { session_id: "cs_1" })).status;
    },
    ...Object.fromEntries(
      ["prepare", "confirm", "finish"].map((step) => [
        `POST /public/invoices/:shareToken/card/${step}`,
        async () => {
          const body = { payment_method: "pm_1", payment_intent: "pi_1" };
          return (await call("POST", `/public/invoices/${invoice.shareToken}/card/${step}`, body))
            .status;
        },
      ]),
    ),
    "POST /public/quotes/:shareToken/accept": async () =>
      (await call("POST", `/public/quotes/${quote.shareToken}/accept`, {})).status,
    "POST /public/quotes/:shareToken/reject": async () =>
      (await call("POST", `/public/quotes/${quote.shareToken}/reject`, {})).status,
    "POST /public/portal/:token/invoices/:invoiceId/comments": async () => {
      const link = String(portal.portal_token ?? portal.token ?? portal.url)
        .split("/")
        .at(-1);
      const path = `/public/portal/${link}/invoices/${invoice.id}/comments`;
      return (await call("POST", path, { body: "Hello", author_name: "Ann" })).status;
    },
    "POST /recurring-invoices": async () => {
      const body = {
        customer_id: customerId,
        template_invoice_id: invoice.id,
        frequency: "monthly",
        next_run_date: "2030-01-01",
      };
      return (await call("POST", "/recurring-invoices", body)).status;
    },
    "POST /plugins/camt-import/import": async () => {
      setPluginEnabled("camt-import", true);
      const number = getInvoice(invoice.id)!.invoice_number;
      const form = new FormData();
      form.set(
        "file",
        new File(
          [
            `<Document><BkToCstmrStmt><Stmt><Ntry><CdtDbtInd>CRDT</CdtDbtInd><Amt Ccy="USD">60.00</Amt>
             <ValDt><Dt>2026-11-03</Dt></ValDt><NtryDtls><TxDtls><EndToEndId>${number}</EndToEndId>
             </TxDtls></NtryDtls></Ntry></Stmt></BkToCstmrStmt></Document>`,
          ],
          "statement.xml",
        ),
      );
      const res = await app.request("/api/v1/plugins/camt-import/import", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      return ((await res.json()) as any).data.rows.map((row: any) => row.status);
    },
    "POST /plugins/camt-import/transactions/:id/book": async () => {
      const { data } = await call("GET", "/plugins/camt-import/transactions");
      return (
        await call("POST", `/plugins/camt-import/transactions/${data.items[0].id}/book`, {
          allocations: [{ invoice_id: invoice.id, amount: 60 }],
        })
      ).code;
    },
  };
  const answers: Record<string, unknown> = {};
  for (const [route, ask] of Object.entries(refused)) answers[route] = await ask();
  expect(answers).toEqual({
    "POST /invoices/batch": ["This invoice is in the trash. Restore it first."],
    "POST /invoices/consolidate": 404,
    "POST /invoices/group-payments": "IN_TRASH",
    "PUT /invoices/exchange-rate": 0,
    "POST /einvoices/:invoiceId/transmit": "IN_TRASH",
    "POST /einvoices/transmissions/:id/retry": "IN_TRASH",
    "POST /public/invoices/:shareToken/pay": 404,
    "POST /public/invoices/:shareToken/checkout/finish": 404,
    "POST /public/invoices/:shareToken/card/prepare": 404,
    "POST /public/invoices/:shareToken/card/confirm": 404,
    "POST /public/invoices/:shareToken/card/finish": 404,
    "POST /public/quotes/:shareToken/accept": 404,
    "POST /public/quotes/:shareToken/reject": 404,
    "POST /public/portal/:token/invoices/:invoiceId/comments": 404,
    "POST /recurring-invoices": 400,
    "POST /plugins/camt-import/import": ["no_invoice"],
    "POST /plugins/camt-import/transactions/:id/book": "IN_TRASH",
  });
  expect([getInvoice(invoice.id), getQuote(quote.id)]).toEqual(before);

  // Routes that have to do with invoices or quotes, but change none that exists,
  // or only one that is picked from those outside of the trash.
  const others = [
    "POST /invoices",
    "POST /invoices/import",
    "POST /invoices/import/backup",
    "POST /invoices/import/backup/preview",
    "POST /invoices/import/preview",
    "POST /invoices/trash/batch",
    "POST /quotes",
    "PUT /recurring-invoices/:id",
    "DELETE /recurring-invoices/:id",
    "POST /recurring-invoices/:id/pause",
    "POST /recurring-invoices/:id/resume",
    "POST /recurring-invoices/:id/generate-now",
    // Takes an e-invoice out of the queue.
    "POST /einvoices/transmissions/:id/cancel",
    // Received e-invoices and the PEPPOL registration.
    "POST /einvoices/inbox/import",
    "POST /einvoices/inbox/:id/link",
    "POST /einvoices/inbox/:id/status",
    "DELETE /einvoices/inbox/:id",
    "POST /einvoices/peppol/participant",
    "POST /einvoices/peppol/participant/refresh",
    "DELETE /einvoices/peppol/participant",
    "POST /einvoices/peppol/lookup",
    "POST /einvoices/france/lookup",
    // New drafts from an expense and from tracked time.
    "POST /expenses/:id/rebill",
    "POST /expenses/rebill",
    "POST /plugins/time-tracker/invoice",
    // Lines of a bank file, which are no invoices.
    "POST /plugins/camt-import/preview",
    "POST /plugins/camt-import/transactions/:id/link",
    "POST /plugins/camt-import/transactions/:id/ignore",
    "POST /plugins/camt-import/transactions/:id/reopen",
    "DELETE /plugins/camt-import/files/:id",
  ];
  const about = changing().filter((r) => /invoice|quote|rebill|camt/.test(r) && !UNDER_ID.test(r));
  expect(about.sort()).toEqual([...Object.keys(refused), ...others].sort());
});

test("nor does a tool of the MCP server", async () => {
  const { id } = trashedInvoice();
  const { data } = await call("POST", "/api-tokens", { name: "Assistant" });
  const asked: string[] = [];
  for (const tool of MCP_TOOLS) {
    const properties = tool.inputSchema.properties as Record<string, unknown>;
    if (tool.readOnly || !("id" in properties || "invoice_id" in properties)) continue;
    const res = await call(
      "POST",
      "/mcp",
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool.name, arguments: { id, invoice_id: id, amount: 10 } },
      },
      data.token,
    );
    expect(res.result).toMatchObject({ isError: true });
    expect(JSON.stringify(res.result)).toContain("in the trash");
    asked.push(tool.name);
  }
  expect(asked).toEqual(["send_invoice", "mark_invoice_sent", "record_payment"]);
});
