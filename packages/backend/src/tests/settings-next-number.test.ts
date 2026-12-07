// "Next number": continuing a numbering sequence from another tool.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { setStripeConfiguredChecker } from "../services/stripe.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-settings-next-number.db";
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

async function preview(query: string) {
  const res = await app.request(`/api/v1/settings/number-preview?${query}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: (await res.json()) as { data: Record<string, unknown> } };
}

describe("next number", () => {
  const yyyy = String(new Date().getFullYear());

  test("settings report where each sequence stands", async () => {
    const data = await storedSettings();
    expect(data.invoice_number_next).toBe("1");
    expect(data.invoice_number_next_min).toBe("1");
    expect(data.quote_number_next).toBe("1");
    expect(data.credit_note_number_next).toBe("1");
  });

  test("setting it makes the next number continue from there", async () => {
    const res = await saveSettings({ invoice_number_next: "457" });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: Record<string, string> }).data;
    expect(data.invoice_number_next).toBe("457");
    expect(data.invoice_number_start).toBe(`INV-${yyyy}-0457`);
    const next = await app.request("/api/v1/invoices/next-number", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(((await next.json()) as { data: { number: string } }).data.number).toBe(
      `INV-${yyyy}-0457`,
    );
  });

  test("an unchanged value sent back with the rest changes nothing", async () => {
    const data = await storedSettings();
    expect((await saveSettings(data)).status).toBe(200);
    expect((await storedSettings()).invoice_number_next).toBe("457");
  });

  test("goes with the pattern saved in the same request", async () => {
    const res = await saveSettings({ quote_number_pattern: "AN-{SEQ}", quote_number_next: "20" });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: Record<string, string> }).data;
    expect(data.quote_number_start).toBe("AN-20");
    expect(data.quote_number_next).toBe("20");
  });

  test("rejects what isn't a sequence number", async () => {
    for (const value of ["0", "-3", "4.5", "abc", "1234567890"]) {
      const res = await saveSettings({ credit_note_number_next: value });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain("credit_note_number_next");
    }
  });

  test("rejects a pattern without {SEQ}", async () => {
    const res = await saveSettings({
      invoice_number_pattern: "R-{RAND4}",
      invoice_number_next: "5",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("no {SEQ} token");
  });

  test("previews a pattern as it is typed", async () => {
    const pattern = encodeURIComponent("RE-{YYYY}-{SEQ5}");
    const at = await preview(`kind=invoice&pattern=${pattern}&next=12`);
    expect(at.status).toBe(200);
    expect(at.body.data).toEqual({ number: `RE-${yyyy}-00012`, next: 12, min: 1 });
    // Without next: the stored "Next number" counts while the prefix matches.
    expect((await preview("kind=invoice")).body.data.number).toBe(`INV-${yyyy}-0457`);
    expect((await preview("kind=receipt")).status).toBe(400);
    expect((await preview("kind=invoice&next=0")).status).toBe(400);
  });
});

describe("payment keys", () => {
  // Other test files set gateway keys in the same process, so this test sets
  // its own and puts the old values back.
  const KEYS = [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "PAYPAL_CLIENT_ID",
    "PAYPAL_SECRET",
    "PAYPAL_WEBHOOK_ID",
  ] as const;

  test("settings say whether each gateway has its keys", async () => {
    const saved = KEYS.map((key) => [key, process.env[key]] as const);
    setStripeConfiguredChecker(null);
    try {
      for (const key of KEYS) delete process.env[key];
      resetEnvCache();
      const without = await storedSettings();
      expect(without.stripe_configured).toBe("false");
      expect(without.paypal_configured).toBe("false");

      for (const key of KEYS) process.env[key] = `test-${key.toLowerCase()}`;
      resetEnvCache();
      const withKeys = await storedSettings();
      expect(withKeys.stripe_configured).toBe("true");
      expect(withKeys.paypal_configured).toBe("true");
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetEnvCache();
    }
  });
});
