import { type Context, Hono } from "hono";
import { APP_VERSION } from "../utils/version";

// An MCP server (Model Context Protocol, Streamable HTTP transport, stateless)
// so an AI assistant can work with invoices and customers. It speaks JSON-RPC
// on POST /api/v1/mcp and only accepts API tokens.
//
// Each tool is a call to the REST API made with the caller's own headers, so
// the route's permission guard, the token's scopes and anything an overlay
// adds (tenant resolution, plan limits) apply exactly as they do to a direct
// REST call. The tools hold no business logic of their own.

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Json = Record<string, unknown>;
type Dispatch = (req: Request, env: unknown) => Response | Promise<Response>;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  readOnly: boolean;
  request: (args: Json) => { method: string; path: string; body?: Json };
}

const str = (description: string): Json => ({ type: "string", description });
const num = (description: string): Json => ({ type: "number", description });
const id = (what: string): Json => str(`The ${what} id`);
const page = { page: num("Page number, from 1"), limit: num("Results per page, 1 to 100") };

function query(args: Json, keys: string[]): string {
  const q = new URLSearchParams();
  for (const k of keys) {
    const v = args[k];
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

const seg = (v: unknown) => encodeURIComponent(String(v ?? ""));
const today = () => new Date().toISOString().slice(0, 10);

const lineItem = {
  type: "object",
  properties: {
    description: str("What was sold"),
    quantity: num("Quantity"),
    unit_price: num("Price per unit, before tax unless the invoice says prices include tax"),
    tax_rate: num("Tax rate in percent, for example 20"),
    product_id: str("Optional product id from list_products"),
    unit: str("Optional unit, for example hours"),
  },
  required: ["description", "quantity", "unit_price"],
};

export const MCP_TOOLS: Tool[] = [
  {
    name: "list_invoices",
    title: "List invoices",
    description:
      "List invoices, newest first. Filter by status (draft, sent, partially_paid, overdue, paid, void), customer, date range (issue date, YYYY-MM-DD) or a search on number and customer name.",
    inputSchema: {
      type: "object",
      properties: {
        status: str("Invoice status"),
        customer_id: id("customer"),
        from: str("Issued on or after, YYYY-MM-DD"),
        to: str("Issued on or before, YYYY-MM-DD"),
        search: str("Text to search for"),
        ...page,
      },
    },
    readOnly: true,
    request: (a) => ({
      method: "GET",
      path: `/invoices${query(a, ["status", "customer_id", "from", "to", "search", "page", "limit"])}`,
    }),
  },
  {
    name: "get_invoice",
    title: "Get an invoice",
    description:
      "One invoice with its customer, line items, totals, payments and when the client first opened it (first_viewed_at).",
    inputSchema: { type: "object", properties: { id: id("invoice") }, required: ["id"] },
    readOnly: true,
    request: (a) => ({ method: "GET", path: `/invoices/${seg(a.id)}` }),
  },
  {
    name: "create_invoice",
    title: "Create an invoice",
    description:
      "Create a draft invoice for a customer. Find the customer with list_customers first. The issue date defaults to today; the due date follows the workspace defaults when left out, the currency is then the customer's or else the workspace's. Nothing is sent until send_invoice.",
    inputSchema: {
      type: "object",
      properties: {
        customer_id: id("customer"),
        items: { type: "array", items: lineItem, minItems: 1 },
        issue_date: str("YYYY-MM-DD, defaults to today"),
        due_date: str("YYYY-MM-DD"),
        currency: str("ISO 4217 code, for example EUR"),
        notes: str("Notes printed on the invoice"),
        payment_terms: str("Payment terms printed on the invoice"),
      },
      required: ["customer_id", "items"],
    },
    readOnly: false,
    request: (a) => ({
      method: "POST",
      path: "/invoices",
      body: { ...a, issue_date: a.issue_date || today() },
    }),
  },
  {
    name: "send_invoice",
    title: "Email an invoice",
    description:
      "Email an invoice to its customer, with a link to view and pay it. A draft is finalised (numbered) first. Use it again on an unpaid or overdue invoice to chase it; put the reminder in message.",
    inputSchema: {
      type: "object",
      properties: {
        id: id("invoice"),
        message: str("Optional note added to the email"),
        to: str("Recipient, defaults to the customer's email"),
        subject: str("Optional subject line"),
      },
      required: ["id"],
    },
    readOnly: false,
    request: (a) => ({
      method: "POST",
      path: `/invoices/${seg(a.id)}/send`,
      body: { to: a.to, subject: a.subject, message: a.message },
    }),
  },
  {
    name: "mark_invoice_sent",
    title: "Mark an invoice sent",
    description:
      "Finalise a draft invoice (it gets its real number) without emailing it, for an invoice delivered another way. Payments can only be recorded on a sent invoice.",
    inputSchema: { type: "object", properties: { id: id("invoice") }, required: ["id"] },
    readOnly: false,
    request: (a) => ({ method: "POST", path: `/invoices/${seg(a.id)}/mark-sent` }),
  },
  {
    name: "record_payment",
    title: "Record a payment",
    description: "Record a payment received against an invoice. A full payment marks it paid.",
    inputSchema: {
      type: "object",
      properties: {
        invoice_id: id("invoice"),
        amount: num("Amount received, in the invoice currency"),
        payment_date: str("YYYY-MM-DD, defaults to today"),
        method: {
          type: "string",
          enum: ["bank_transfer", "cash", "card", "check", "credit", "other"],
        },
        reference: str("Optional bank or payment reference"),
      },
      required: ["invoice_id", "amount"],
    },
    readOnly: false,
    request: ({ invoice_id, ...a }) => ({
      method: "POST",
      path: `/invoices/${seg(invoice_id)}/payments`,
      body: { ...a, payment_date: a.payment_date || today() },
    }),
  },
  {
    name: "list_customers",
    title: "List customers",
    description: "List customers. Search matches name and email.",
    inputSchema: {
      type: "object",
      properties: { search: str("Text to search for"), ...page },
    },
    readOnly: true,
    request: (a) => ({
      method: "GET",
      path: `/customers${query(a, ["search", "page", "limit"])}`,
    }),
  },
  {
    name: "get_customer",
    title: "Get a customer",
    description: "One customer with contact, address and tax details.",
    inputSchema: { type: "object", properties: { id: id("customer") }, required: ["id"] },
    readOnly: true,
    request: (a) => ({ method: "GET", path: `/customers/${seg(a.id)}` }),
  },
  {
    name: "create_customer",
    title: "Create a customer",
    description: "Add a customer. Only the name is required.",
    inputSchema: {
      type: "object",
      properties: {
        name: str("Company or person name"),
        email: str("Billing email"),
        phone: str("Phone"),
        address_line1: str("Street address"),
        address_line2: str("Address line 2"),
        city: str("City"),
        postal_code: str("Postal code"),
        country: str("Two-letter country code, for example DE"),
        tax_id: str("VAT or tax id"),
        currency: str("Default currency, ISO 4217"),
      },
      required: ["name"],
    },
    readOnly: false,
    request: (a) => ({ method: "POST", path: "/customers", body: a }),
  },
  {
    name: "list_products",
    title: "List products",
    description: "List products and services with their prices, for use as invoice line items.",
    inputSchema: {
      type: "object",
      properties: { search: str("Text to search for"), ...page },
    },
    readOnly: true,
    request: (a) => ({
      method: "GET",
      path: `/products${query(a, ["search", "page", "limit"])}`,
    }),
  },
];

const TOOL_BY_NAME = new Map(MCP_TOOLS.map((t) => [t.name, t]));

function rpcResult(rpcId: unknown, result: unknown) {
  return { jsonrpc: "2.0", id: rpcId, result };
}

function rpcError(rpcId: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: rpcId ?? null, error: { code, message } };
}

function toolText(text: string, isError: boolean) {
  return { content: [{ type: "text", text }], isError };
}

async function callTool(c: Context, dispatch: Dispatch, tool: Tool, args: Json) {
  const { method, path, body } = tool.request(args);
  const headers = new Headers(c.req.raw.headers);
  headers.delete("content-length");
  if (body) headers.set("content-type", "application/json");
  else headers.delete("content-type");
  const url = new URL(`/api/v1${path}`, c.req.url);
  const res = await dispatch(
    new Request(url, { method, headers, body: body ? JSON.stringify(body) : undefined }),
    c.env,
  );
  const payload = (await res.json().catch(() => null)) as {
    success?: boolean;
    data?: unknown;
    error?: string;
    errors?: unknown;
  } | null;
  if (!res.ok || !payload?.success) {
    const detail = payload?.errors ? ` ${JSON.stringify(payload.errors)}` : "";
    return toolText(`Error ${res.status}: ${payload?.error ?? "Request failed"}${detail}`, true);
  }
  return toolText(JSON.stringify(payload.data), false);
}

async function handle(c: Context, dispatch: Dispatch, msg: Json) {
  const rpcId = msg.id;
  const params = (msg.params ?? {}) as Json;
  switch (msg.method) {
    case "initialize": {
      const asked = String(params.protocolVersion ?? "");
      return rpcResult(rpcId, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "inkvoice", title: "Inkvoice", version: APP_VERSION },
        instructions:
          "Inkvoice invoicing. Look up customers before creating invoices; amounts are in the invoice currency and dates are YYYY-MM-DD. create_invoice makes a draft, send_invoice emails it.",
      });
    }
    case "ping":
      return rpcResult(rpcId, {});
    case "tools/list":
      return rpcResult(rpcId, {
        tools: MCP_TOOLS.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: t.readOnly, destructiveHint: false },
        })),
      });
    case "tools/call": {
      const tool = TOOL_BY_NAME.get(String(params.name));
      if (!tool) return rpcError(rpcId, -32602, `Unknown tool: ${String(params.name)}`);
      const args = (params.arguments ?? {}) as Json;
      if (typeof args !== "object" || Array.isArray(args)) {
        return rpcError(rpcId, -32602, "Tool arguments must be an object");
      }
      return rpcResult(rpcId, await callTool(c, dispatch, tool, args));
    }
    default:
      return rpcError(rpcId, -32601, `Method not found: ${String(msg.method)}`);
  }
}

/** The MCP endpoint. `dispatch` is the app's own fetch, which the tools call. */
export function createMcpRoutes(dispatch: Dispatch): Hono {
  const mcp = new Hono();

  mcp.post("/", async (c) => {
    // Bearer API tokens only: a browser session cookie must not drive this
    // endpoint from another site, and device sessions belong to the apps.
    if (!c.get("apiToken")) {
      return c.json(
        rpcError(null, -32001, "Use an API token (Settings, API) as a Bearer token"),
        401,
      );
    }
    const msg = (await c.req.json().catch(() => null)) as Json | null;
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0") {
      return c.json(rpcError(null, -32600, "Expected one JSON-RPC 2.0 message"), 400);
    }
    // Notifications and responses get no reply.
    if (msg.id === undefined || msg.method === undefined) return c.body(null, 202);
    return c.json(await handle(c, dispatch, msg));
  });

  // No server-initiated stream and no sessions in this stateless server.
  mcp.on(["GET", "DELETE"], "/", (c) => c.body(null, 405, { Allow: "POST" }));

  return mcp;
}
