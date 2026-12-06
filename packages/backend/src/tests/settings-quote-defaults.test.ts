// Quote defaults: how long a new quote is valid and the note it starts with.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-settings-quote-defaults.db";
let app: Hono;
let token: string;

function saveSettings(body: Record<string, unknown>) {
  return app.request(
    new Request("http://localhost/api/v1/settings", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

async function storedSettings(): Promise<Record<string, string>> {
  const res = await app.request("/api/v1/settings", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Record<string, string> }).data;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123456";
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
    body: JSON.stringify({ username: "admin", password: "testpass123456" }),
  });
  token = ((await res.json()) as { data: { token: string } }).data.token;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(`${TEST_DB}${suffix}`);
    } catch {}
  }
});

describe("quote defaults", () => {
  test("stores the validity and the note", async () => {
    const res = await saveSettings({
      default_quote_validity_days: "30",
      default_quote_notes: "Prices are fixed for 30 days.",
    });
    expect(res.status).toBe(200);
    const data = await storedSettings();
    expect(data.default_quote_validity_days).toBe("30");
    expect(data.default_quote_notes).toBe("Prices are fixed for 30 days.");
  });

  test("an empty validity means no end date", async () => {
    expect((await saveSettings({ default_quote_validity_days: "" })).status).toBe(200);
    expect((await storedSettings()).default_quote_validity_days).toBe("");
  });

  test("rejects a validity that is not 1 to 365 whole days", async () => {
    for (const value of ["0", "366", "-5", "14.5", "two weeks", " 30"]) {
      const res = await saveSettings({ default_quote_validity_days: value });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain("default_quote_validity_days");
    }
  });
});

describe("email templates", () => {
  test("stores a quote template", async () => {
    const res = await saveSettings({
      quote_email_subject: "Quote {{quote_number}}",
      quote_email_body: "Hi {{customer_name}}, valid until {{valid_until}}.",
    });
    expect(res.status).toBe(200);
    const stored = await storedSettings();
    expect(stored.quote_email_subject).toBe("Quote {{quote_number}}");
    expect(stored.quote_email_body).toBe("Hi {{customer_name}}, valid until {{valid_until}}.");
    await saveSettings({ quote_email_subject: "", quote_email_body: "" });
  });

  test("rejects a template that does not parse", async () => {
    for (const key of ["invoice_email_body", "quote_email_subject"]) {
      const res = await saveSettings({ [key]: "Hi {{#customer_name}} there" });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string };
      expect(body.error).toContain(`"${key}" is not a valid template`);
    }
  });
});
