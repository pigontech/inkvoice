import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import crypto from "node:crypto";
import { unlinkSync } from "node:fs";
import bcrypt from "bcryptjs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import "../plugins"; // registers time-tracker so its migrations run
import { runPluginMigrations } from "../plugins/runner";
import {
  type Actor,
  createEntry,
  createInvoiceFromUnbilled,
  createProject,
  deleteEntry,
  deleteProject,
  getSummary,
  listEntries,
  listProjects,
  setTimeEntryEditGuard,
  startTimer,
  stopTimer,
  updateEntry,
  updateProject,
} from "../plugins/time-tracker/service";
import {
  deleteInvoice,
  permanentlyDeleteInvoice,
  restoreInvoice,
} from "../services/invoice.service";
import { getAllSettings, updateSettings } from "../services/settings.service";
import {
  createTaxDefinition,
  getDefaultTaxDefinition,
  setDefaultTaxDefinition,
} from "../services/tax.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-time-tracker.db";
let app: Hono;
let adminToken: string;

const admin: Actor = { userId: "admin-user-1", isAdmin: true };
const alice: Actor = { userId: "alice-user-2", isAdmin: false };
const bob: Actor = { userId: "bob-user-3", isAdmin: false };

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "tttestadminpass";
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
    body: JSON.stringify({ username: "admin", password: "tttestadminpass" }),
  });
  adminToken = ((await res.json()) as any).data.token as string;
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

function secondsAgo(s: number): string {
  return new Date(Date.now() - s * 1000).toISOString();
}

describe("time-tracker projects", () => {
  test("create, list, update, archive", () => {
    const p = createProject({ name: "Website", default_rate: 100, billable: true });
    expect(p.name).toBe("Website");
    expect(listProjects(false).some((x) => x.id === p.id)).toBe(true);
    const updated = updateProject(p.id, { name: "Website v2", is_archived: true });
    expect(updated?.name).toBe("Website v2");
    expect(updated?.is_archived).toBe(1);
    expect(listProjects(false).some((x) => x.id === p.id)).toBe(false);
    expect(listProjects(true).some((x) => x.id === p.id)).toBe(true);
    expect(deleteProject(p.id)).toBe(true);
  });
});

describe("time-tracker entries and timer", () => {
  let projectId: string;

  beforeAll(() => {
    projectId = createProject({ name: "Entries Test", default_rate: 50 }).id;
  });

  test("manual entry normalizes duration from ended_at", () => {
    const e = createEntry(alice.userId, {
      project_id: projectId,
      started_at: secondsAgo(3600),
      ended_at: secondsAgo(1800),
    });
    expect(e.duration_seconds).toBe(1800);
    expect(e.user_id).toBe(alice.userId);
  });

  test("moving or resizing an entry keeps its end in step", () => {
    const e = createEntry(alice.userId, {
      project_id: projectId,
      started_at: "2026-01-05T09:00:00.000Z",
      duration_seconds: 3600,
    });
    expect(e.ended_at).toBe("2026-01-05T10:00:00.000Z");
    // A new length moves the end.
    expect(updateEntry(alice, e.id, { duration_seconds: 5400 })?.ended_at).toBe(
      "2026-01-05T10:30:00.000Z",
    );
    // A moved start keeps the length.
    const moved = updateEntry(alice, e.id, { started_at: "2026-01-05T13:00:00.000Z" });
    expect(moved?.duration_seconds).toBe(5400);
    expect(moved?.ended_at).toBe("2026-01-05T14:30:00.000Z");
    // Both at once, as the entry dialog sends them.
    const both = updateEntry(alice, e.id, {
      started_at: "2026-01-04T22:30:00.000Z",
      duration_seconds: 2700,
    });
    expect(both?.ended_at).toBe("2026-01-04T23:15:00.000Z");
    // A given end sets the length.
    expect(
      updateEntry(alice, e.id, { ended_at: "2026-01-05T00:30:00.000Z" })?.duration_seconds,
    ).toBe(7200);
    // Saving what is there changes nothing.
    const same = updateEntry(alice, e.id, {
      started_at: "2026-01-04T22:30:00.000Z",
      duration_seconds: 7200,
    });
    expect(same?.ended_at).toBe("2026-01-05T00:30:00.000Z");
    deleteEntry(alice, e.id);
  });

  test("an entry for a day has no start time of its own", () => {
    const e = createEntry(alice.userId, {
      project_id: projectId,
      entry_day: "2026-03-29",
      duration_seconds: 5400,
    });
    expect(e.entry_day).toBe("2026-03-29");
    expect(e.started_at).toBe("2026-03-29T12:00:00.000Z");
    expect(e.ended_at).toBe("2026-03-29T13:30:00.000Z");
    // Without a length it would be a running timer.
    expect(() =>
      createEntry(alice.userId, { project_id: projectId, entry_day: "2026-03-29" }),
    ).toThrow("needs a duration");
    expect(() => createEntry(alice.userId, { project_id: projectId })).toThrow("start or a day");

    // A client that doesn't know the column sends the stored start back.
    const longer = updateEntry(alice, e.id, {
      started_at: "2026-03-29T12:00:00.000Z",
      duration_seconds: 7200,
    });
    expect(longer?.entry_day).toBe("2026-03-29");
    expect(longer?.ended_at).toBe("2026-03-29T14:00:00.000Z");
    const moved = updateEntry(alice, e.id, { entry_day: "2026-03-30" });
    expect(moved?.started_at).toBe("2026-03-30T12:00:00.000Z");
    expect(moved?.duration_seconds).toBe(7200);
    // With a start time it is an entry like any other.
    const timed = updateEntry(alice, e.id, { started_at: "2026-03-30T08:15:00.000Z" });
    expect(timed?.entry_day).toBeNull();
    expect(timed?.ended_at).toBe("2026-03-30T10:15:00.000Z");
    deleteEntry(alice, e.id);
  });

  test("timer start/stop rounds are per user", () => {
    const t = startTimer(alice.userId, { project_id: projectId });
    expect(t.ended_at).toBeNull();
    expect(startTimer(bob.userId, { project_id: projectId })).toBeTruthy();
    const stopped = stopTimer(alice.userId);
    expect(stopped?.duration_seconds).toBeGreaterThanOrEqual(0);
    expect(stopTimer(bob.userId)?.ended_at).not.toBeNull();
  });

  test("non-admin lists and edits only own entries", () => {
    const mine = createEntry(alice.userId, {
      project_id: projectId,
      started_at: secondsAgo(600),
      duration_seconds: 600,
      description: "alice work",
    });
    const bobEntry = createEntry(bob.userId, {
      project_id: projectId,
      started_at: secondsAgo(300),
      description: "bob work",
    });

    const aliceList = listEntries(alice);
    expect(aliceList.some((e) => e.id === mine.id)).toBe(true);
    expect(aliceList.some((e) => e.id === bobEntry.id)).toBe(false);

    expect(updateEntry(bob, mine.id, { description: "hacked" })).toBeNull();
    expect(deleteEntry(bob, mine.id)).toBe(false);

    const adminList = listEntries(admin);
    expect(adminList.some((e) => e.id === mine.id)).toBe(true);
    expect(adminList.some((e) => e.id === bobEntry.id)).toBe(true);

    expect(updateEntry(admin, mine.id, { description: "admin edit" })?.description).toBe(
      "admin edit",
    );
    expect(deleteEntry(admin, mine.id)).toBe(true);
    deleteEntry(admin, bobEntry.id);
  });
});

describe("time-tracker edit guard", () => {
  test("setTimeEntryEditGuard blocks update and delete", () => {
    const projectId = createProject({ name: "Guard Test" }).id;
    const entry = createEntry(alice.userId, {
      project_id: projectId,
      started_at: secondsAgo(600),
      duration_seconds: 60,
    });

    setTimeEntryEditGuard(() => "locked");
    try {
      expect(() => updateEntry(alice, entry.id, { description: "x" })).toThrow("locked");
      expect(() => deleteEntry(alice, entry.id)).toThrow("locked");
    } finally {
      setTimeEntryEditGuard(null);
    }
    expect(updateEntry(alice, entry.id, { description: "ok" })?.description).toBe("ok");
    expect(deleteEntry(alice, entry.id)).toBe(true);
  });
});

describe("time-tracker summary scoping", () => {
  test("getSummary scopes seconds to the actor unless admin", () => {
    const projectId = createProject({ name: "Summary Test" }).id;
    createEntry(alice.userId, {
      project_id: projectId,
      started_at: secondsAgo(3600),
      duration_seconds: 1800,
    });
    createEntry(bob.userId, {
      project_id: projectId,
      started_at: secondsAgo(1800),
      duration_seconds: 900,
    });

    const aliceRows = getSummary(alice).filter((r) => r.project_id === projectId);
    expect(aliceRows).toHaveLength(1);
    expect(aliceRows[0].total_seconds).toBe(1800);

    const adminRows = getSummary(admin).filter((r) => r.project_id === projectId);
    expect(adminRows).toHaveLength(1);
    expect(adminRows[0].total_seconds).toBe(2700);
  });
});

describe("time-tracker invoice defaults", () => {
  test("a draft from time gets the default currency, terms, due date, notes and tax", () => {
    const db = getDb();
    const before = getAllSettings();
    const previousTax = getDefaultTaxDefinition();
    const tax = createTaxDefinition({ name: "USt", rate: 19 });
    setDefaultTaxDefinition(tax.id);
    updateSettings({ currency: "EUR", default_payment_terms: "Net 14", default_notes: "Thanks!" });
    try {
      const customerId = crypto.randomBytes(16).toString("hex");
      db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Euro Co"]);
      const project = createProject({ name: "Euro", customer_id: customerId, default_rate: 90 });
      createEntry(admin.userId, {
        project_id: project.id,
        started_at: secondsAgo(7200),
        duration_seconds: 3600,
      });

      const invoice = createInvoiceFromUnbilled(
        { customer_id: customerId, issue_date: "2026-12-01" },
        admin,
      )?.invoice;
      expect(invoice?.currency).toBe("EUR");
      expect(invoice?.payment_terms).toBe("Net 14");
      expect(invoice?.due_date).toBe("2026-12-15");
      expect(invoice?.notes).toBe("Thanks!");
      expect(invoice?.items[0].tax_id).toBe(tax.id);
      expect(invoice?.total).toBe(107.1);
    } finally {
      updateSettings({
        currency: before.currency,
        default_payment_terms: before.default_payment_terms ?? "",
        default_notes: before.default_notes ?? "",
      });
      setDefaultTaxDefinition(previousTax?.id ?? null);
    }
  });
  test("a customer's own currency wins over the default", () => {
    const db = getDb();
    const customerId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name, currency) VALUES (?, ?, ?)", [
      customerId,
      "Pound Co",
      "GBP",
    ]);
    const project = createProject({ name: "Pound", customer_id: customerId, default_rate: 80 });
    expect(project.currency).toBe("GBP");
    createEntry(admin.userId, {
      project_id: project.id,
      started_at: secondsAgo(7200),
      duration_seconds: 3600,
    });
    const open = getSummary(admin).find((row) => row.project_id === project.id);
    expect(open?.currency).toBe("GBP");
    const invoice = createInvoiceFromUnbilled({ customer_id: customerId }, admin)?.invoice;
    expect(invoice?.currency).toBe("GBP");
  });
});

describe("time-tracker invoice lines", () => {
  // A customer with one project at 100 an hour and the given time entries.
  function billable(entries: Omit<Parameters<typeof createEntry>[1], "project_id">[]): string {
    const customerId = crypto.randomBytes(16).toString("hex");
    getDb().run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Lines Co"]);
    const project = createProject({ name: "Website", customer_id: customerId, default_rate: 100 });
    for (const entry of entries) createEntry(admin.userId, { ...entry, project_id: project.id });
    return customerId;
  }
  const invoiceFor = (
    customerId: string,
    options: Partial<Parameters<typeof createInvoiceFromUnbilled>[0]> = { lines: "entry" },
  ) => createInvoiceFromUnbilled({ customer_id: customerId, ...options }, admin)!.invoice;
  const at = (started_at: string, duration_seconds: number, description?: string) => ({
    started_at,
    duration_seconds,
    description,
  });

  beforeAll(() => updateSettings({ date_format: "DD.MM.YYYY" }));
  afterAll(() => updateSettings({ date_format: "" }));

  test("time is billed as one line per project unless lines per entry are asked for", () => {
    const entries = [
      at("2026-03-03T09:00:00.000Z", 5400, "Fix nav bug"),
      at("2026-03-02T09:00:00.000Z", 3600, "Draft homepage\nsecond line"),
      at("2026-03-04T09:00:00.000Z", 1800),
    ];
    const grouped = invoiceFor(billable(entries), {});
    expect(grouped.items.map((i) => [i.description, i.quantity])).toEqual([["Website", 3]]);
    expect(grouped.service_period_start).toBe("2026-03-02");
    expect(grouped.service_period_end).toBe("2026-03-04");

    const perEntry = invoiceFor(billable(entries));
    expect(perEntry.items.map((i) => [i.description, i.quantity])).toEqual([
      ["02.03.2026: Draft homepage second line", 1],
      ["03.03.2026: Fix nav bug", 1.5],
      ["04.03.2026: Website", 0.5],
    ]);
    expect(perEntry.service_period_start).toBe("2026-03-02");
    expect(perEntry.service_period_end).toBe("2026-03-04");
  });

  test("lines per entry come to the same hours as one line per project", () => {
    const tenMinutes = Array.from({ length: 6 }, (_, i) => at(`2026-03-02T1${i}:00:00.000Z`, 600));
    const invoice = invoiceFor(billable(tenMinutes));
    expect(invoice.items).toHaveLength(6);
    expect(invoice.subtotal).toBe(100);

    // A few seconds add no hundredth of an hour: no line without a quantity.
    const tiny = invoiceFor(
      billable([at("2026-03-02T09:00:00.000Z", 5), at("2026-03-02T10:00:00.000Z", 3600)]),
    );
    expect(tiny.items.map((i) => i.quantity)).toEqual([1]);
  });

  test("days follow the caller's time zone, also across a clock change", () => {
    const entries = [
      at("2026-07-01T22:30:00.000Z", 600, "Summer"),
      at("2026-12-01T22:30:00.000Z", 600, "Winter"),
    ];
    const days = (time_zone?: string) =>
      invoiceFor(billable(entries), { lines: "entry", time_zone }).items.map((i) => i.description);
    expect(days("Europe/Berlin")).toEqual(["02.07.2026: Summer", "01.12.2026: Winter"]);
    expect(days("Nowhere/Unknown")).toEqual(days());
  });

  test("time that ends at midnight stays on its day", () => {
    const invoice = invoiceFor(
      billable([{ ...at("2026-03-02T22:00:00.000Z", 7200), ended_at: "2026-03-03T00:00:00.000Z" }]),
    );
    expect(invoice.service_date).toBe("2026-03-02");
    expect(invoice.service_period_start).toBeNull();
  });

  test("long texts are cut to what a line takes, and a start that is no time has no day", () => {
    const invoice = invoiceFor(
      billable([
        { ...at("sometime", 3600, "Undated"), ended_at: "2026-03-02T08:00:00.000Z" },
        at("2026-03-02T09:00:00.000Z", 3600, "x".repeat(600)),
      ]),
    );
    expect(invoice.items[0].description).toBe("Undated");
    expect(invoice.items[1].description).toHaveLength(500);
    expect(invoice.service_date).toBe("2026-03-02");
  });
});

describe("time-tracker billing follows the invoice", () => {
  test("trashing the invoice frees its time, restoring re-bills it, purging frees it", () => {
    const db = getDb();
    const customerId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Billing Co"]);
    const project = createProject({ name: "Billed", customer_id: customerId, default_rate: 100 });
    const entry = createEntry(admin.userId, {
      project_id: project.id,
      started_at: secondsAgo(7200),
      duration_seconds: 3600,
    });

    const result = createInvoiceFromUnbilled({ customer_id: customerId }, admin);
    const invoiceId = result?.invoice.id as string;
    const billed = () =>
      db.query("SELECT is_billed, invoice_id FROM tt_time_entries WHERE id = ?").get(entry.id) as {
        is_billed: number;
        invoice_id: string | null;
      };
    expect(billed()).toEqual({ is_billed: 1, invoice_id: invoiceId });

    expect(deleteInvoice(invoiceId).success).toBe(true);
    expect(billed().is_billed).toBe(0);

    expect(restoreInvoice(invoiceId).success).toBe(true);
    expect(billed()).toEqual({ is_billed: 1, invoice_id: invoiceId });

    deleteInvoice(invoiceId);
    expect(permanentlyDeleteInvoice(invoiceId).success).toBe(true);
    expect(billed()).toEqual({ is_billed: 0, invoice_id: null });
  });

  test("time billed again is not taken back when the old invoice is restored", () => {
    const db = getDb();
    const customerId = crypto.randomBytes(16).toString("hex");
    db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [customerId, "Rebill Co"]);
    const project = createProject({ name: "Rebill", customer_id: customerId, default_rate: 50 });
    const entry = createEntry(admin.userId, {
      project_id: project.id,
      started_at: secondsAgo(7200),
      duration_seconds: 1800,
    });

    const first = createInvoiceFromUnbilled({ customer_id: customerId }, admin);
    deleteInvoice(first?.invoice.id as string);
    const second = createInvoiceFromUnbilled({ customer_id: customerId }, admin);
    expect(second?.entry_count).toBe(1);

    restoreInvoice(first?.invoice.id as string);
    const row = db
      .query("SELECT is_billed, invoice_id FROM tt_time_entries WHERE id = ?")
      .get(entry.id) as { is_billed: number; invoice_id: string };
    expect(row).toEqual({ is_billed: 1, invoice_id: second?.invoice.id as string });
  });
});

describe("time-tracker api", () => {
  let userToken: string;
  let userId: string;

  beforeAll(async () => {
    userId = crypto.randomBytes(16).toString("hex");
    const hash = await bcrypt.hash("tttestuserpass", 10);
    getDb().run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active) VALUES (?, ?, ?, 0, 1)",
      [userId, "tt_regular", hash],
    );
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "tt_regular", password: "tttestuserpass" }),
    });
    userToken = ((await res.json()) as any).data.token as string;
  });

  function authed(token: string, path: string, opts: RequestInit = {}) {
    return app.request(
      new Request(`http://localhost${path}`, {
        ...opts,
        headers: {
          "Content-Type": "application/json",
          ...((opts.headers as Record<string, string>) || {}),
          Authorization: `Bearer ${token}`,
        },
      }),
    );
  }

  test("project create is admin-only", async () => {
    const asUser = await authed(userToken, "/api/v1/plugins/time-tracker/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Nope" }),
    });
    expect(asUser.status).toBe(403);

    const asAdmin = await authed(adminToken, "/api/v1/plugins/time-tracker/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Admin Project" }),
    });
    expect(asAdmin.status).toBe(201);
  });

  test("project list is readable by non-admins", async () => {
    const res = await authed(userToken, "/api/v1/plugins/time-tracker/projects");
    expect(res.status).toBe(200);
  });

  test("entries are self-scoped for non-admins over the API", async () => {
    const projects = (await (
      await authed(adminToken, "/api/v1/plugins/time-tracker/projects")
    ).json()) as any;
    const projectId = projects.data[0].id;

    await authed(userToken, "/api/v1/plugins/time-tracker/entries", {
      method: "POST",
      body: JSON.stringify({
        project_id: projectId,
        started_at: new Date().toISOString(),
        duration_seconds: 120,
      }),
    });

    const list = (await (
      await authed(userToken, "/api/v1/plugins/time-tracker/entries")
    ).json()) as any;
    expect(list.data.length).toBeGreaterThan(0);
    for (const e of list.data) expect(e.user_id).toBe(userId);
  });

  test("invoice from time requires invoices:create", async () => {
    const res = await authed(userToken, "/api/v1/plugins/time-tracker/invoice", {
      method: "POST",
      body: JSON.stringify({ customer_id: "0000" }),
    });
    expect(res.status).toBe(403);
  });

  test("timer endpoints are per-user", async () => {
    const projects = (await (
      await authed(adminToken, "/api/v1/plugins/time-tracker/projects")
    ).json()) as any;
    const projectId = projects.data[0].id;

    const start = await authed(userToken, "/api/v1/plugins/time-tracker/timer/start", {
      method: "POST",
      body: JSON.stringify({ project_id: projectId }),
    });
    expect(start.status).toBe(201);
    const stop = await authed(userToken, "/api/v1/plugins/time-tracker/timer/stop", {
      method: "POST",
    });
    expect(stop.status).toBe(200);
  });

  test("descriptions keep their line breaks", async () => {
    type EntryRes = { data: { id: string; description: string | null } };
    const projects = (await (
      await authed(adminToken, "/api/v1/plugins/time-tracker/projects")
    ).json()) as { data: { id: string }[] };
    const projectId = projects.data[0].id;
    const text = "Sprint review\n- export changes\n- next steps";

    const created = (await (
      await authed(adminToken, "/api/v1/plugins/time-tracker/entries", {
        method: "POST",
        body: JSON.stringify({
          project_id: projectId,
          description: text,
          started_at: new Date().toISOString(),
          duration_seconds: 60,
        }),
      })
    ).json()) as EntryRes;
    expect(created.data.description).toBe(text);

    const edited = (await (
      await authed(adminToken, `/api/v1/plugins/time-tracker/entries/${created.data.id}`, {
        method: "PUT",
        body: JSON.stringify({ description: `${text}\n- edited` }),
      })
    ).json()) as EntryRes;
    expect(edited.data.description).toBe(`${text}\n- edited`);

    await authed(adminToken, "/api/v1/plugins/time-tracker/timer/start", {
      method: "POST",
      body: JSON.stringify({ project_id: projectId, description: text }),
    });
    const stopped = (await (
      await authed(adminToken, "/api/v1/plugins/time-tracker/timer/stop", { method: "POST" })
    ).json()) as EntryRes;
    expect(stopped.data.description).toBe(text);
  });
});
