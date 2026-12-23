// The install-wide color theme: an admin stores it as the `default_palette`
// setting, and GET /public/config hands the resolved value to pages shown
// before sign-in.

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, dbStorage, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import { getSetting, updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-settings-default-palette.db";
let app: Hono;
let token: string;

function saveSettings(body: Record<string, unknown>, auth = true) {
  return app.request(
    new Request("http://localhost/api/v1/settings", {
      method: "PUT",
      headers: {
        ...(auth ? { Authorization: `Bearer ${token}` } : {}),
        "Content-Type": "application/json",
      },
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

/** The palette a signed-out visitor is told about. */
async function publicPalette(): Promise<unknown> {
  // No Authorization header: this must answer before auth.
  const res = await app.request("/api/v1/public/config");
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Record<string, unknown> }).data.default_palette;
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

describe("default_palette setting", () => {
  test("a fresh install stores nothing and reports Classic, the blue look", async () => {
    expect(getSetting("default_palette")).toBeNull();
    expect(await publicPalette()).toBe("classic");
  });

  test("an admin can switch the install to Classic (Higher Contrast) and back", async () => {
    const res = await saveSettings({ default_palette: "classic-high-contrast" });
    expect(res.status).toBe(200);
    expect((await storedSettings()).default_palette).toBe("classic-high-contrast");
    expect(await publicPalette()).toBe("classic-high-contrast");

    expect((await saveSettings({ default_palette: "classic" })).status).toBe(200);
    expect(await publicPalette()).toBe("classic");
  });

  test("an admin can switch the install to Highlighter and back", async () => {
    const res = await saveSettings({ default_palette: "highlighter" });
    expect(res.status).toBe(200);
    const data = ((await res.json()) as { data: Record<string, string> }).data;
    expect(data.default_palette).toBe("highlighter");
    expect((await storedSettings()).default_palette).toBe("highlighter");
    expect(await publicPalette()).toBe("highlighter");

    expect((await saveSettings({ default_palette: "classic" })).status).toBe(200);
    expect(await publicPalette()).toBe("classic");
  });

  test("rejects anything that is not a known palette", async () => {
    await saveSettings({ default_palette: "highlighter" });
    // "default" was the blue palette's id for one day and only ever lived in
    // browsers, so the server does not take it either.
    for (const value of ["neon", "", "default", "Classic", " classic"]) {
      const res = await saveSettings({ default_palette: value });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { success: boolean; error: string };
      expect(body.success).toBe(false);
      expect(body.error).toContain("default_palette");
    }
    expect((await saveSettings({ default_palette: 1 })).status).toBe(400);
    expect(getSetting("default_palette")).toBe("highlighter");
    expect(await publicPalette()).toBe("highlighter");
  });

  test("a rejected palette saves nothing else from the same request", async () => {
    const before = (await storedSettings()).company_name;
    const res = await saveSettings({ company_name: "Should Not Stick", default_palette: "neon" });
    expect(res.status).toBe(400);
    expect((await storedSettings()).company_name).toBe(before);
  });

  test("needs a signed-in admin", async () => {
    await saveSettings({ default_palette: "highlighter" });
    const res = await saveSettings({ default_palette: "classic" }, false);
    expect(res.status).toBe(401);
    expect(getSetting("default_palette")).toBe("highlighter");
  });

  test("an unknown stored palette reads as Classic and does not block other saves", async () => {
    // What a downgrade leaves behind: an id a newer version knew.
    updateSettings({ default_palette: "neon" });
    expect(await publicPalette()).toBe("classic");

    // The settings page sends every key back, changed or not.
    const res = await saveSettings({ default_palette: "neon", company_name: "Palette Test Co" });
    expect(res.status).toBe(200);
    expect((await storedSettings()).company_name).toBe("Palette Test Co");

    expect((await saveSettings({ default_palette: "highlighter" })).status).toBe(200);
    expect(await publicPalette()).toBe("highlighter");
  });
});

describe("GET /api/v1/public/config default_palette", () => {
  test("keeps the rest of the payload as it was", async () => {
    const res = await app.request("/api/v1/public/config");
    const data = ((await res.json()) as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual([
      "auth",
      "default_palette",
      "demo_credentials",
      "demo_mode",
      "display_formats",
      "features",
      "limits",
      "mobile",
      "oidc_enabled",
      "oidc_provider_name",
      "server",
    ]);
  });

  test("still answers, with the built-in look, when no settings table can be read", async () => {
    // A multi-tenant deployment binds a database per request, and its shared
    // sign-in host has none with a settings table.
    const empty = new Database(":memory:");
    try {
      const res = await dbStorage.run({ db: empty }, () => app.request("/api/v1/public/config"));
      expect(res.status).toBe(200);
      const data = ((await res.json()) as { data: Record<string, unknown> }).data;
      expect(data.default_palette).toBe("classic");
      expect(data.display_formats).toEqual({ date_format: null, number_format: null });
      expect(data.server).toBeDefined();
    } finally {
      empty.close();
    }
  });
});
