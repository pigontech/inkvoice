import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { createToken, hashToken, listTokens, revokeToken } from "../services/api-token.service";
import { createCustomer, listCustomers } from "../services/customer.service";
import { resetEnvCache } from "../utils/env";
import { signToken } from "../utils/jwt";

const TEST_DB = "./data/test-api-tokens.db";
let app: Hono;
let sessionToken: string;
let adminId: string;

async function withBearer(path: string, bearer: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = {
    ...((opts.headers as Record<string, string>) || {}),
    Authorization: `Bearer ${bearer}`,
  };
  if (!(opts.body instanceof FormData) && opts.method && opts.method !== "GET") {
    headers["Content-Type"] = "application/json";
  }
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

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

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  sessionToken = ((await res.json()) as any).data.token;

  adminId = (
    getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    }
  ).id;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("api-token service", () => {
  test("createToken returns an ink_-prefixed plaintext and stores only its hash", () => {
    const { token, record } = createToken(adminId, "svc", ["invoices:read"]);
    expect(token.startsWith("ink_")).toBe(true);
    expect(record.token_prefix).toBe(token.slice(0, 12));
    expect(record.scopes).toEqual(["invoices:read"]);

    const stored = getDb()
      .query("SELECT token_hash FROM api_tokens WHERE id = ?")
      .get(record.id) as { token_hash: string };
    expect(stored.token_hash).toBe(hashToken(token));
    // The plaintext is never persisted.
    expect(stored.token_hash).not.toContain(token);
  });

  test("listTokens hides the hash and revokeToken hides the token", () => {
    const { record } = createToken(adminId, "to-revoke", []);
    expect(listTokens(adminId).some((t) => t.id === record.id)).toBe(true);
    expect(
      (listTokens(adminId)[0] as unknown as Record<string, unknown>).token_hash,
    ).toBeUndefined();

    expect(revokeToken(record.id, adminId)).toBe(true);
    expect(listTokens(adminId).some((t) => t.id === record.id)).toBe(false);
    // Revoking twice is a no-op.
    expect(revokeToken(record.id, adminId)).toBe(false);
  });
});

describe("api-token HTTP auth", () => {
  test("POST /api/v1/api-tokens (session) issues a usable bearer token", async () => {
    const res = await withBearer("/api/v1/api-tokens", sessionToken, {
      method: "POST",
      body: JSON.stringify({ name: "full-access" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.data.token.startsWith("ink_")).toBe(true);

    // The full-access token authenticates as the owner across resources.
    const inv = await withBearer("/api/v1/invoices", body.data.token);
    expect(inv.status).toBe(200);
    const cust = await withBearer("/api/v1/customers", body.data.token);
    expect(cust.status).toBe(200);
  });

  test("an unknown/garbage ink_ token is rejected", async () => {
    const res = await withBearer("/api/v1/invoices", "ink_not_a_real_token");
    expect(res.status).toBe(401);
  });

  test("a revoked token stops working", async () => {
    const create = await withBearer("/api/v1/api-tokens", sessionToken, {
      method: "POST",
      body: JSON.stringify({ name: "ephemeral" }),
    });
    const { token, id } = ((await create.json()) as any).data;
    expect((await withBearer("/api/v1/invoices", token)).status).toBe(200);

    const del = await withBearer(`/api/v1/api-tokens/${id}`, sessionToken, { method: "DELETE" });
    expect(del.status).toBe(200);
    expect((await withBearer("/api/v1/invoices", token)).status).toBe(401);
  });
});

describe("api-token scope enforcement", () => {
  let readOnly: string;

  test("setup: create an invoices:read scoped token", async () => {
    const res = await withBearer("/api/v1/api-tokens", sessionToken, {
      method: "POST",
      body: JSON.stringify({ name: "zapier", scopes: ["invoices:read"] }),
    });
    readOnly = ((await res.json()) as any).data.token;
  });

  test("granted resource+action is allowed", async () => {
    expect((await withBearer("/api/v1/invoices", readOnly)).status).toBe(200);
  });

  test("write on a read-only scope is forbidden", async () => {
    const res = await withBearer("/api/v1/invoices", readOnly, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
  });

  test("an ungranted resource is forbidden", async () => {
    expect((await withBearer("/api/v1/customers", readOnly)).status).toBe(403);
  });

  test("the schedules of expenses go with the expenses", async () => {
    expect((await withBearer("/api/v1/recurring-expenses", readOnly)).status).toBe(403);
    const res = await withBearer("/api/v1/api-tokens", sessionToken, {
      method: "POST",
      body: JSON.stringify({ name: "costs", scopes: ["expenses:read"] }),
    });
    const { token } = ((await res.json()) as any).data;
    expect((await withBearer("/api/v1/recurring-expenses", token)).status).toBe(200);
    const write = await withBearer("/api/v1/recurring-expenses", token, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(write.status).toBe(403);
  });

  test("a non-integration resource is forbidden for scoped tokens", async () => {
    expect((await withBearer("/api/v1/settings", readOnly)).status).toBe(403);
  });

  test("invalid scope strings are rejected at creation", async () => {
    const res = await withBearer("/api/v1/api-tokens", sessionToken, {
      method: "POST",
      body: JSON.stringify({ name: "bad", scopes: ["settings:read"] }),
    });
    expect(res.status).toBe(400);
  });
});

describe("requests that reach a second resource need its scope too", () => {
  /** How many rows a refused request could have added, changed or removed. */
  const rows = () =>
    ["customers", "products", "quotes", "invoices", "expenses", "quote_instalments"].map((table) =>
      getDb().query(`SELECT * FROM ${table} ORDER BY id`).all(),
    );

  const send = (bearer: string, method: string, path: string, body?: unknown) =>
    withBearer(`/api/v1${path}`, bearer, {
      method,
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body),
    });

  const created = async (path: string, body: unknown): Promise<string> => {
    const res = await send(sessionToken, "POST", path, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as any).data.id;
  };

  let customerId = "";
  const lines = [{ description: "Work", quantity: 1, unit_price: 100 }];
  const newQuote = async () => {
    const id = await created("/quotes", {
      customer_id: customerId,
      issue_date: "2026-11-03",
      items: lines,
    });
    expect((await send(sessionToken, "POST", `/quotes/${id}/publish`)).status).toBe(200);
    expect((await send(sessionToken, "POST", `/quotes/${id}/accept`)).status).toBe(200);
    return id;
  };
  const newInvoice = () =>
    created("/invoices", { customer_id: customerId, issue_date: "2026-11-03", items: lines });
  const newExpense = () =>
    created("/expenses", {
      amount: 20,
      expense_date: "2026-11-03",
      customer_id: customerId,
      is_billable: 1,
    });
  const backup = () => {
    const form = new FormData();
    form.set("backup", new File(["not a zip"], "backup.zip"));
    return form;
  };
  let csvRow = 0;

  beforeAll(async () => {
    customerId = await created("/customers", { name: "Second Resource Co" });
  });

  // What the token has for the path, what it lacks, and what the answer is with both.
  const cases: {
    name: string;
    scope: string;
    missing: string[];
    request: () => Promise<[method: string, path: string, body?: unknown]>;
    ok: number;
  }[] = [
    {
      name: "a quote becomes an invoice",
      scope: "quotes:write",
      missing: ["invoices:write"],
      request: async () => ["POST", `/quotes/${await newQuote()}/convert`],
      ok: 201,
    },
    {
      name: "a quote becomes several invoices",
      scope: "quotes:write",
      missing: ["invoices:write"],
      request: async () => [
        "POST",
        `/quotes/${await newQuote()}/convert-invoices`,
        [
          { value: 40, unit: "percent", due_offset_days: 0 },
          { value: 60, unit: "percent", due_offset_days: 30 },
        ],
      ],
      ok: 201,
    },
    {
      name: "the invoices made of a quote",
      scope: "quotes:write",
      missing: ["invoices:read"],
      request: async () => ["GET", `/quotes/${await newQuote()}/instalments`],
      ok: 200,
    },
    {
      name: "an expense goes on an invoice",
      scope: "expenses:write",
      missing: ["invoices:write"],
      request: async () => ["POST", `/expenses/${await newExpense()}/rebill`],
      ok: 200,
    },
    {
      name: "several expenses go on one invoice",
      scope: "expenses:write",
      missing: ["invoices:write"],
      request: async () => [
        "POST",
        "/expenses/rebill",
        { ids: [await newExpense(), await newExpense()] },
      ],
      ok: 200,
    },
    {
      name: "a customer's statement",
      scope: "customers:write",
      missing: ["invoices:read"],
      request: async () => ["GET", `/customers/${customerId}/statement`],
      ok: 200,
    },
    {
      name: "a customer's statement as a PDF, here without a renderer",
      scope: "customers:write",
      missing: ["invoices:read"],
      request: async () => ["GET", `/customers/${customerId}/statement/pdf`],
      ok: 501,
    },
    {
      name: "emailing a statement, here without a mail server",
      scope: "customers:write",
      missing: ["invoices:read"],
      request: async () => ["POST", `/customers/${customerId}/statement/send`, {}],
      ok: 400,
    },
    {
      name: "a quote made of an invoice",
      scope: "invoices:write",
      missing: ["quotes:write"],
      request: async () => ["POST", `/invoices/${await newInvoice()}/duplicate-as-quote`],
      ok: 201,
    },
    {
      name: "importing invoices, which adds their customers",
      scope: "invoices:write",
      missing: ["customers:write"],
      request: async () => {
        csvRow += 1;
        return [
          "POST",
          "/invoices/import",
          {
            csv: `Number,Customer,Date,Total\nIMP-${csvRow},Imported ${csvRow},2026-11-03,100`,
            mapping: { 0: "invoice_number", 1: "customer_name", 2: "issue_date", 3: "total" },
          },
        ];
      },
      ok: 200,
    },
    // The file is no backup, which only somebody who gets in is told.
    ...["/invoices/import/backup/preview", "/invoices/import/backup"].map((path) => ({
      name: `a backup of another app: ${path}`,
      scope: "invoices:write",
      missing: ["customers:write", "products:write", "expenses:write", "quotes:write"],
      request: async (): Promise<[string, string, unknown]> => ["POST", path, backup()],
      ok: 400,
    })),
  ];

  for (const { name, scope, missing, request, ok } of cases) {
    test(name, async () => {
      const token = (scopes: string[]) => createToken(adminId, "second", scopes).token;
      for (const lacking of missing) {
        const args = await request();
        const before = rows();
        const others = missing.filter((other) => other !== lacking);
        const res = await send(token([scope, ...others]), ...args);
        expect(res.status).toBe(403);
        expect(((await res.json()) as any).error).toBe(
          `API token is missing the '${lacking}' scope`,
        );
        expect(rows()).toEqual(before);
      }
      // With every scope, with a token that has no scopes to lack, and signed in.
      for (const bearer of [token([scope, ...missing]), token([]), sessionToken]) {
        expect((await send(bearer, ...(await request()))).status).toBe(ok);
      }
    });
  }

  test("reading a quote or a customer alone stays with their own scope", async () => {
    const { token } = createToken(adminId, "own", ["quotes:read", "customers:read"]);
    expect((await send(token, "GET", `/quotes/${await newQuote()}`)).status).toBe(200);
    expect((await send(token, "GET", `/customers/${customerId}`)).status).toBe(200);
    expect((await send(token, "GET", `/customers/${customerId}/statements`)).status).toBe(200);
  });

  test("a person needs to be allowed to read invoices for a statement", async () => {
    const db = getDb();
    db.run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active) VALUES ('contacts', 'contacts', 'x', 0, 1)",
    );
    db.run("UPDATE users SET role = NULL WHERE id = 'contacts'");
    const grant = (resource: string, action: string) =>
      db.run("INSERT INTO user_permissions (id, user_id, resource, action) VALUES (?, ?, ?, ?)", [
        `${resource}-${action}`,
        "contacts",
        resource,
        action,
      ]);
    grant("customers", "read");
    grant("customers", "publish");
    const bearer = await signToken({ sub: "contacts", username: "contacts", is_admin: false });
    const statuses = async () => [
      (await send(bearer, "GET", `/customers/${customerId}`)).status,
      (await send(bearer, "GET", `/customers/${customerId}/statement`)).status,
      (await send(bearer, "GET", `/customers/${customerId}/statement/pdf`)).status,
      (await send(bearer, "POST", `/customers/${customerId}/statement/send`, {})).status,
    ];
    expect(await statuses()).toEqual([200, 403, 403, 403]);
    grant("invoices", "read");
    expect(await statuses()).toEqual([200, 200, 501, 400]);
  });
});

describe("updated_since polling filter", () => {
  test("filters customers by updated_at", () => {
    const c = createCustomer({ name: "Polling Co", email: "p@example.com" });
    expect(c.id).toBeDefined();

    const future = listCustomers({ updated_since: "2999-01-01T00:00:00Z", page: 1, limit: 50 });
    expect(future.items.some((x) => x.id === c.id)).toBe(false);

    const past = listCustomers({ updated_since: "2000-01-01T00:00:00Z", page: 1, limit: 50 });
    expect(past.items.some((x) => x.id === c.id)).toBe(true);
  });
});
