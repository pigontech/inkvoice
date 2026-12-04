import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { runPluginMigrations } from "../plugins/runner";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-api-token-plugin-scopes.db";
const TT = "/api/v1/plugins/time-tracker";
let app: Hono;
let sessionToken: string;

function withBearer(path: string, bearer: string, opts: RequestInit = {}) {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  if (opts.method && opts.method !== "GET") headers["Content-Type"] = "application/json";
  return app.request(new Request(`http://localhost${path}`, { ...opts, headers }));
}

async function createScoped(scopes: string[]) {
  const res = await withBearer("/api/v1/api-tokens", sessionToken, {
    method: "POST",
    body: JSON.stringify({ name: scopes.join(" "), scopes }),
  });
  return { status: res.status, token: ((await res.json()) as any).data?.token as string };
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
  runPluginMigrations();
  await seed();
  app = createApp();

  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "testpass123" }),
  });
  sessionToken = ((await res.json()) as any).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("api-token plugin scopes", () => {
  let readOnly: string;
  let writer: string;

  test("the scope vocabulary lists the enabled plugins", async () => {
    const res = await withBearer("/api/v1/api-tokens/scopes", sessionToken);
    const body = (await res.json()) as any;
    expect(body.data.plugins).toContain("time-tracker");
  });

  test("a plugin scope is accepted at creation, an unknown plugin is not", async () => {
    const read = await createScoped(["plugins:time-tracker:read"]);
    expect(read.status).toBe(201);
    readOnly = read.token;

    const write = await createScoped(["plugins:time-tracker:write"]);
    expect(write.status).toBe(201);
    writer = write.token;

    for (const bad of [
      "plugins:nope:read",
      "plugins:catalog:read",
      "plugins::read",
      "plugins:read",
      "plugins:time-tracker:admin",
      "time-tracker:read",
    ]) {
      expect((await createScoped([bad])).status).toBe(400);
    }
  });

  test("a read grant reads the plugin's routes and nothing else", async () => {
    expect((await withBearer(`${TT}/projects`, readOnly)).status).toBe(200);
    expect((await withBearer(`${TT}/entries`, readOnly)).status).toBe(200);

    const write = await withBearer(`${TT}/projects`, readOnly, {
      method: "POST",
      body: JSON.stringify({ name: "Nope" }),
    });
    expect(write.status).toBe(403);
    expect(((await write.json()) as any).error).toContain("plugins:time-tracker:write");

    expect((await withBearer("/api/v1/invoices", readOnly)).status).toBe(403);
  });

  test("a write grant writes, and implies read", async () => {
    const created = await withBearer(`${TT}/projects`, writer, {
      method: "POST",
      body: JSON.stringify({ name: "From a scoped token" }),
    });
    expect(created.status).toBe(201);
    expect((await withBearer(`${TT}/projects`, writer)).status).toBe(200);
  });

  test("the plugin management routes stay closed to a plugin scope", async () => {
    expect((await withBearer("/api/v1/plugins", writer)).status).toBe(403);
    expect((await withBearer("/api/v1/plugins/catalog", writer)).status).toBe(403);
    for (const path of ["/api/v1/plugins/time-tracker", "/api/v1/plugins/time-tracker/"]) {
      const toggle = await withBearer(path, writer, {
        method: "PUT",
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggle.status).toBe(403);
    }
    // Still enabled, so the token keeps working.
    expect((await withBearer(`${TT}/projects`, writer)).status).toBe(200);
  });

  test("billing time into an invoice also needs invoices:write", async () => {
    const body = JSON.stringify({ customer_id: "0000" });

    const pluginOnly = await withBearer(`${TT}/invoice`, writer, { method: "POST", body });
    expect(pluginOnly.status).toBe(403);
    expect(((await pluginOnly.json()) as any).error).toContain("invoices:write");

    const both = (await createScoped(["plugins:time-tracker:write", "invoices:write"])).token;
    // Past both scope checks: the customer has no unbilled time.
    expect((await withBearer(`${TT}/invoice`, both, { method: "POST", body })).status).toBe(400);
  });

  test("a core scope does not open plugin routes", async () => {
    const invoices = (await createScoped(["invoices:write"])).token;
    expect((await withBearer(`${TT}/projects`, invoices)).status).toBe(403);
  });
});
