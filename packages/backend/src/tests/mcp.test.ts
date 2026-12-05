import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken } from "../services/api-token.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-mcp.db";
let app: Hono;
let sessionToken: string;
let fullToken: string;
let readToken: string;
let viewerToken: string;
let accountantToken: string;

let rpcSeq = 0;
async function rpc(bearer: string | null, method: string, params?: unknown, notify = false) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const body: Record<string, unknown> = { jsonrpc: "2.0", method };
  if (!notify) body.id = ++rpcSeq;
  if (params !== undefined) body.params = params;
  return app.request("/api/v1/mcp", { method: "POST", headers, body: JSON.stringify(body) });
}

async function callTool(bearer: string, name: string, args: unknown) {
  const res = await rpc(bearer, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const json = (await res.json()) as any;
  const result = json.result as { content: { text: string }[]; isError: boolean };
  return {
    isError: result.isError,
    text: result.content[0].text,
    data: result.isError ? null : JSON.parse(result.content[0].text),
  };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  sessionToken = ((await res.json()) as any).data.token;

  const db = getDb();
  const adminId = (
    db.query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }
  ).id;
  fullToken = createToken(adminId, "mcp-full", []).token;
  readToken = createToken(adminId, "mcp-read", ["invoices:read", "customers:read"]).token;

  db.run(
    "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES ('mcpviewer', 'viewer@mcp.test', 'x', 0, 1, 'Viewer')",
  );
  viewerToken = createToken("mcpviewer", "mcp-viewer", []).token;
  getDb().run(
    "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES ('mcpacct', 'acct@mcp.test', 'x', 0, 1, 'ExternalAccountant')",
  );
  accountantToken = createToken("mcpacct", "mcp-acct", []).token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("MCP endpoint", () => {
  test("initialize answers with the tools capability and the asked protocol version", async () => {
    const res = await rpc(fullToken, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.result.protocolVersion).toBe("2025-03-26");
    expect(json.result.capabilities).toEqual({ tools: {} });
    expect(json.result.serverInfo.name).toBe("inkvoice");
  });

  test("an unknown protocol version gets the latest one", async () => {
    const json = (await (
      await rpc(fullToken, "initialize", { protocolVersion: "1999-01-01" })
    ).json()) as any;
    expect(json.result.protocolVersion).toBe("2025-06-18");
  });

  test("a notification gets 202 and no body", async () => {
    const res = await rpc(fullToken, "notifications/initialized", undefined, true);
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  test("tools/list names every tool with a schema", async () => {
    const json = (await (await rpc(fullToken, "tools/list")).json()) as any;
    const names = json.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual([
      "list_invoices",
      "get_invoice",
      "create_invoice",
      "send_invoice",
      "mark_invoice_sent",
      "record_payment",
      "list_customers",
      "get_customer",
      "create_customer",
      "list_products",
    ]);
    for (const t of json.result.tools) expect(t.inputSchema.type).toBe("object");
  });

  test("an unknown method and an unknown tool are JSON-RPC errors", async () => {
    const a = (await (await rpc(fullToken, "resources/list")).json()) as any;
    expect(a.error.code).toBe(-32601);
    const b = (await (await rpc(fullToken, "tools/call", { name: "drop_tables" })).json()) as any;
    expect(b.error.code).toBe(-32602);
  });

  test("a malformed body is a 400", async () => {
    const res = await app.request("/api/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${fullToken}` },
      body: "[]",
    });
    expect(res.status).toBe(400);
  });

  test("GET is 405, since there is no server stream", async () => {
    const res = await app.request("/api/v1/mcp", {
      headers: { Authorization: `Bearer ${fullToken}` },
    });
    expect(res.status).toBe(405);
  });
});

describe("MCP auth", () => {
  test("no credentials is a 401", async () => {
    expect((await rpc(null, "tools/list")).status).toBe(401);
  });

  test("a browser session is refused: only API tokens drive the endpoint", async () => {
    expect((await rpc(sessionToken, "tools/list")).status).toBe(401);
  });

  test("a revoked or made-up token is a 401", async () => {
    expect((await rpc("ink_notarealtoken", "tools/list")).status).toBe(401);
  });
});

describe("MCP tools", () => {
  let customerId = "";
  let invoiceId = "";

  test("create_customer and list_customers", async () => {
    const created = await callTool(fullToken, "create_customer", {
      name: "Acme MCP Ltd",
      email: "billing@acme-mcp.test",
      country: "DE",
    });
    expect(created.isError).toBe(false);
    customerId = created.data.id;

    const listed = await callTool(fullToken, "list_customers", { search: "Acme MCP" });
    expect(listed.data.items.map((c: { id: string }) => c.id)).toContain(customerId);

    const one = await callTool(fullToken, "get_customer", { id: customerId });
    expect(one.data.email).toBe("billing@acme-mcp.test");
  });

  test("create_invoice makes a draft dated today with the given items", async () => {
    const res = await callTool(fullToken, "create_invoice", {
      customer_id: customerId,
      items: [{ description: "Consulting", quantity: 2, unit_price: 100 }],
    });
    expect(res.isError).toBe(false);
    invoiceId = res.data.id;
    expect(res.data.status).toBe("draft");
    expect(res.data.issue_date).toBe(new Date().toISOString().slice(0, 10));
    expect(res.data.subtotal).toBe(200);
  });

  test("list_invoices and get_invoice find it", async () => {
    const listed = await callTool(fullToken, "list_invoices", { customer_id: customerId });
    expect(listed.data.items.map((i: { id: string }) => i.id)).toEqual([invoiceId]);
    const one = await callTool(fullToken, "get_invoice", { id: invoiceId });
    expect(one.data.customer_id).toBe(customerId);
  });

  test("a validation failure comes back as a tool error with the field", async () => {
    const res = await callTool(fullToken, "create_invoice", { customer_id: customerId, items: [] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Error 400");
    expect(res.text).toContain("items");
  });

  test("mark_invoice_sent then record_payment marks it paid", async () => {
    const sent = await callTool(fullToken, "mark_invoice_sent", { id: invoiceId });
    expect(sent.data.status).toBe("sent");
    const res = await callTool(fullToken, "record_payment", {
      invoice_id: invoiceId,
      amount: 200,
      method: "bank_transfer",
    });
    expect(res.isError).toBe(false);
    const after = await callTool(fullToken, "get_invoice", { id: invoiceId });
    expect(after.data.status).toBe("paid");
  });

  test("send_invoice without mail set up reports the REST error", async () => {
    const res = await callTool(fullToken, "send_invoice", { id: invoiceId });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Email is not configured");
  });

  test("an id cannot reach another route through the path", async () => {
    const res = await callTool(fullToken, "get_invoice", { id: "../customers" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("404");
  });

  test("a scoped token can read through MCP but not write", async () => {
    const read = await callTool(readToken, "list_invoices", {});
    expect(read.isError).toBe(false);
    const write = await callTool(readToken, "create_customer", { name: "Nope" });
    expect(write.isError).toBe(true);
    expect(write.text).toContain("customers:write");
    const products = await callTool(readToken, "list_products", {});
    expect(products.isError).toBe(true);
    expect(products.text).toContain("403");
  });

  test("a Viewer's token keeps the Viewer's permissions", async () => {
    const read = await callTool(viewerToken, "list_customers", {});
    expect(read.isError).toBe(false);
    const write = await callTool(viewerToken, "create_customer", { name: "Nope" });
    expect(write.isError).toBe(true);
    expect(write.text).toContain("403");
  });

  test("an outside accountant reads through MCP, and its writes are still refused", async () => {
    const read = await callTool(accountantToken, "list_customers", {});
    expect(read.isError).toBe(false);
    const write = await callTool(accountantToken, "create_customer", { name: "Nope" });
    expect(write.isError).toBe(true);
    expect(write.text).toContain("403");
  });
});
