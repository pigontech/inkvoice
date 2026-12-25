import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import "../plugins"; // registers time-tracker so its migrations run
import { runPluginMigrations } from "../plugins/runner";
import {
  parseHours,
  planTimeImport,
  suggestTimeImportMapping,
} from "../plugins/time-tracker/import";
import { createInvoiceFromUnbilled } from "../plugins/time-tracker/service";
import { createToken } from "../services/api-token.service";
import { createCustomer } from "../services/customer.service";
import { updateSettings } from "../services/settings.service";
import { parseCsv } from "../utils/csv-parser";
import { currencyCode } from "../utils/currency-code";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-time-import.db";
let app: Hono;
let token: string;
let adminId: string;

// The columns of Harvest's time export.
const HARVEST =
  "Date,Client,Project,Project Code,Task,Notes,Hours,Hours Rounded,Billable?,Invoiced?,Approved?,First Name,Last Name,Employee Id,Roles,Employee?,Billable Rate,Billable Amount,Cost Rate,Cost Amount,Currency,External Reference URL";
// The columns of FreshBooks' Time Entry Details.
const FRESHBOOKS =
  "Date,Client,Project,Service,Note,Team Member,Status,Hours,Seconds,Billable Rate";

const cell = (v: string) => (/[",;\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

interface HarvestRow {
  date: string;
  client?: string;
  project?: string;
  task?: string;
  notes?: string;
  hours: string;
  billable?: "Yes" | "No";
  invoiced?: "Yes" | "No";
  first?: string;
  last?: string;
  rate?: string;
  currency?: string;
}

function harvestCells(r: HarvestRow): string[] {
  return [
    r.date,
    r.client ?? "Nordwind GmbH",
    r.project ?? "Website",
    "",
    r.task ?? "Design",
    r.notes ?? "",
    r.hours,
    r.hours,
    r.billable ?? "Yes",
    r.invoiced ?? "No",
    "No",
    r.first ?? "Mara",
    r.last ?? "Lind",
    "",
    "",
    "Yes",
    r.rate ?? "100.0",
    "",
    "",
    "",
    r.currency ?? "US Dollar - USD",
    "",
  ];
}

const harvest = (...rows: HarvestRow[]) =>
  [HARVEST, ...rows.map((r) => harvestCells(r).map(cell).join(","))].join("\n");

async function send(path: string, body: unknown, bearer = token) {
  const res = await app.request(`/api/v1/plugins/time-tracker${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function run(csv: string, extra: Record<string, unknown> = {}) {
  const res = await send("/import", {
    csv,
    mapping: suggestTimeImportMapping(parseCsv(csv).headers),
    ...extra,
  });
  expect(res.body.error).toBeUndefined();
  return res.body.data;
}

const entries = () =>
  getDb()
    .query(
      `SELECT e.*, p.name AS project, p.default_rate, c.name AS client, c.currency
         FROM tt_time_entries e JOIN tt_projects p ON p.id = e.project_id
         LEFT JOIN customers c ON c.id = p.customer_id
        ORDER BY e.entry_day, e.rowid`,
    )
    .all() as Record<string, any>[];

function removeFiles() {
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "testpass123";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();
  removeFiles();
  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  const db = getDb();
  adminId = (db.query("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id;
  token = createToken(adminId, "import", []).token;
  db.run(
    `INSERT INTO users (id, username, email, display_name, password_hash, is_admin, is_active)
     VALUES ('mara', 'mara', 'mara@example.com', 'Mara Lind', 'x', 0, 1),
            ('jonas', 'jonas', 'jonas@example.com', NULL, 'x', 0, 1)`,
  );
});

beforeEach(() => {
  const db = getDb();
  db.run("DELETE FROM tt_projects");
  db.run("DELETE FROM invoices");
  db.run("DELETE FROM customers");
});

afterAll(() => {
  closeDatabase();
  removeFiles();
});

describe("reading the values", () => {
  test("hours as exports write them", () => {
    expect(parseHours("1.5")).toBe(1.5);
    expect(parseHours("1,5")).toBe(1.5);
    expect(parseHours("0,125")).toBe(0.125);
    expect(parseHours("1.2500")).toBe(1.25);
    expect(parseHours("1:30")).toBe(1.5);
    expect(parseHours("0:01:30")).toBe(0.025);
    expect(parseHours("1h 30m")).toBe(1.5);
    expect(parseHours("45m")).toBe(0.75);
    expect(parseHours("8")).toBe(8);
    expect(parseHours("-1,5")).toBe(-1.5);
    expect(parseHours("")).toBeNull();
    expect(parseHours("a lot")).toBeNull();
  });

  test("hours, minutes and seconds with their words", () => {
    const cells: [string, number | null][] = [
      ["90 minutes", 1.5],
      ["45 Minuten", 0.75],
      ["45 dk.", 0.75],
      ["45 DAKİKA", 0.75],
      ["36s", 0.01],
      ["1h30", 1.5],
      ["1 hr 30 min", 1.5],
      ["1 Std. 30 Min.", 1.5],
      ["1,5 Std.", 1.5],
      ["1:30 Std.", 1.5],
      ["2 heures", 2],
      ["1 hora 30 minutos", 1.5],
      ["1 saat 15 dakika", 1.25],
      ["1h 30m 36s", 1.51],
      ["PT1H30M", 1.5],
      ["3 days", null],
      ["1d 2h", null],
      ["30 min 1 h", null],
      ["1h 2h", null],
      ["1,5 h 30 min", null],
      ["8:00 AM", null],
      ["1'30\"", null],
    ];
    for (const [cell, hours] of cells) expect([cell, parseHours(cell)]).toEqual([cell, hours]);
  });

  test("the code in a currency cell", () => {
    expect(currencyCode("Euro - EUR")).toBe("EUR");
    expect(currencyCode("US Dollar - USD")).toBe("USD");
    expect(currencyCode("gbp")).toBe("GBP");
    expect(currencyCode("Dollars")).toBeNull();
    expect(currencyCode("")).toBeNull();
  });

  test("both exports map without help", () => {
    const fields = (csv: string): string[] =>
      Object.values(suggestTimeImportMapping(csv.split(",")));
    expect(fields(HARVEST).sort()).toEqual(
      [
        "billable",
        "client",
        "currency",
        "date",
        "first_name",
        "hours",
        "invoiced",
        "last_name",
        "notes",
        "project",
        "rate",
        "task",
      ].sort(),
    );
    expect(fields(FRESHBOOKS).sort()).toEqual(
      ["client", "date", "hours", "notes", "person", "project", "rate", "status", "task"].sort(),
    );
  });
});

describe("import from Harvest", () => {
  test("customers, projects, days, hours, rates and what was invoiced come over", async () => {
    const csv = harvest(
      { date: "2026-10-05", hours: "2.25", notes: "Homepage\nand menu", invoiced: "Yes" },
      { date: "2026-10-06", hours: "1.5", task: "Development", rate: "120.0" },
      { date: "2026-10-07", hours: "3.0", rate: "100.0" },
      { date: "2026-10-07", hours: "0.5", billable: "No", rate: "" },
      { date: "2026-10-08", hours: "1.0", client: "Blue Fern Ltd", currency: "Euro - EUR" },
      { date: "2026-10-08", hours: "0.0" },
    );
    const dry = await run(csv, { dry_run: true });
    expect(dry).toMatchObject({
      dry_run: true,
      would_create: 5,
      hours: 8.25,
      new_customers: 2,
      new_projects: 2,
      skipped_existing: 0,
      skipped_empty: 1,
      errors: [],
      people: [{ name: "Mara Lind", entries: 5, user_id: "mara" }],
    });
    expect(entries()).toEqual([]);

    expect(await run(csv)).toMatchObject({ created: 5, customers_created: 2, failed: 0 });
    const got = entries();
    expect(got[0]).toMatchObject({
      client: "Nordwind GmbH",
      project: "Website",
      default_rate: 100,
      description: "Design: Homepage\nand menu",
      entry_day: "2026-10-05",
      started_at: "2026-10-05T12:00:00.000Z",
      ended_at: "2026-10-05T14:15:00.000Z",
      duration_seconds: 8100,
      billable: 1,
      is_billed: 1,
      invoice_id: null,
      rate: 100,
      user_id: "mara",
    });
    expect(got[1]).toMatchObject({ rate: 120, is_billed: 0, description: "Development" });
    expect(got[3]).toMatchObject({ billable: 0, rate: null });
    expect(got[4]).toMatchObject({ client: "Blue Fern Ltd", project: "Website", currency: "EUR" });

    // Only what was not invoiced there can be billed here.
    const customer = getDb()
      .query("SELECT id FROM customers WHERE name = 'Nordwind GmbH'")
      .get() as { id: string };
    const billed = createInvoiceFromUnbilled(
      { customer_id: customer.id },
      { userId: adminId, isAdmin: true },
    )!;
    expect(billed.entry_count).toBe(2);
    expect(billed.invoice.subtotal).toBe(1.5 * 120 + 3 * 100);
  });

  test("yes and no in the app's languages, and a word that is neither is an error", async () => {
    const cells = [
      ["Ja", "Nein"],
      ["NEIN", "Ja"],
      ["Hayır", "Evet"],
      ["Oui", "non"],
      ["Non-billable", "Unbilled"],
      ["J", "Nicht abgerechnet"],
      ["", ""],
      ["Yes", "Maybe"],
    ];
    const csv = [
      "Date,Project,Hours,Billable,Invoiced",
      ...cells.map(([billable, invoiced], i) => `2026-10-0${i + 1},P,1,${billable},${invoiced}`),
    ].join("\n");
    expect(await run(csv)).toMatchObject({
      created: 7,
      errors: [{ row: 9, reason: '"Maybe" says neither yes nor no' }],
    });
    const flags = entries().map((entry) => `${entry.billable}${entry.is_billed}`);
    expect(flags).toEqual(["10", "01", "01", "10", "00", "10", "10"]);
  });

  test("a status in the app's languages says what was billed and what can't be", async () => {
    const words = ["Abgerechnet", "Facturée", "Nicht abrechenbar", "Non facturable", "Offen"];
    const csv = [
      "Date,Project,Hours,Status",
      ...words.map((status, i) => `2026-10-0${i + 1},P,1,${status}`),
    ].join("\n");
    expect(await run(csv)).toMatchObject({ created: 5, errors: [] });
    const flags = entries().map((entry) => `${entry.billable}${entry.is_billed}`);
    expect(flags).toEqual(["11", "11", "00", "00", "10"]);
  });

  test("the same file again adds nothing, a longer one only what is new", async () => {
    const twice = { date: "2026-10-05", hours: "0.5", notes: "Call" };
    const csv = harvest(twice, twice, { date: "2026-10-06", hours: "1" });
    expect(await run(csv)).toMatchObject({ created: 3, skipped_existing: 0 });
    expect(await run(csv)).toMatchObject({ created: 0, skipped_existing: 3, new_projects: 0 });
    const longer = harvest(twice, twice, twice, { date: "2026-10-06", hours: "1" });
    expect(await run(longer)).toMatchObject({ created: 1, skipped_existing: 3 });
    expect(entries()).toHaveLength(4);
  });

  test("a file a spreadsheet saved again: semicolons, day first, decimal commas", async () => {
    const rows = [
      { date: "05.10.2026", hours: "2,25", rate: "95,5" },
      { date: "13.10.2026", hours: "0,125", rate: "95,5", notes: "a; b" },
    ];
    const csv = [
      HARVEST.replaceAll(",", ";"),
      ...rows.map((r) => harvestCells(r).map(cell).join(";")),
    ].join("\r\n");
    expect(await run(csv)).toMatchObject({ created: 2, errors: [] });
    expect(entries()).toMatchObject([
      { entry_day: "2026-10-05", duration_seconds: 8100, rate: 95.5 },
      { entry_day: "2026-10-13", duration_seconds: 450, description: "Design: a; b" },
    ]);
  });

  test("month-first dates", async () => {
    await run(harvest({ date: "10/05/2026", hours: "1" }, { date: "10/25/2026", hours: "1" }));
    expect(entries().map((e) => e.entry_day)).toEqual(["2026-10-05", "2026-10-25"]);
  });

  test("the preview names a date that can be read both ways, and the import saves that day", async () => {
    const both = harvest({ date: "05/12/2026", hours: "1" });
    updateSettings({ locale: "en-GB" });
    const dry = await run(both, { dry_run: true });
    expect(dry.date_read).toEqual({ text: "05/12/2026", day: "2026-12-05" });
    const proven = harvest({ date: "05/12/2026", hours: "1" }, { date: "12/28/2026", hours: "1" });
    expect((await run(proven, { dry_run: true })).date_read).toBeNull();
    await run(both);
    updateSettings({ locale: "en-US" });
    expect(entries().map((e) => e.entry_day)).toEqual(["2026-12-05"]);
  });

  test("the hours show how a rate is written", () => {
    const rates = (hours: string, rate: string) => {
      const csv = `Date;Project;Hours;Rate\n2026-10-05;Rates;${hours};${rate}`;
      const { headers, rows } = parseCsv(csv);
      const plan = planTimeImport(headers, rows, suggestTimeImportMapping(headers));
      return [...plan.entries.map((e) => e.rate), ...plan.errors.map((e) => e.reason)];
    };
    expect(rates("7,5", "1.250")).toEqual([1250]);
    expect(rates("7.5", "1.250")).toEqual([1.25]);
    expect(rates("8", "1.250")).toEqual([1.25]);
    updateSettings({ number_format: "1.000,00" });
    expect(rates("8", "1.250")).toEqual([1250]);
    updateSettings({ number_format: "1,000.00" });
    expect(rates("8", "90 to 120")).toEqual(['Unreadable rate "90 to 120"']);
  });

  test("a customer that is there is used, whatever the case, and its rates' currency checked", async () => {
    createCustomer({ name: "ÖZ Ağaç", currency: "EUR" });
    createCustomer({ name: "Çelik", currency: "EUR" });
    const csv = harvest(
      { date: "2026-10-05", hours: "1", client: "öz ağaç", currency: "Euro - EUR" },
      { date: "2026-10-05", hours: "1", client: "ÖZ Ağaç", currency: "Euro - EUR" },
      { date: "2026-10-05", hours: "1", client: "ÇELİK", currency: "Euro - EUR" },
    );
    expect(await run(csv)).toMatchObject({ customers_created: 0, other_currency: [], created: 3 });
    const dollars = harvest({ date: "2026-10-06", hours: "1", client: "ÖZ Ağaç" });
    expect((await run(dollars)).other_currency).toEqual(["ÖZ Ağaç"]);
  });

  test("time without a rate follows the project; a rate of 0 next to others stays 0", async () => {
    await run(
      harvest(
        { date: "2026-10-05", hours: "1", project: "Free", rate: "0.0" },
        { date: "2026-10-05", hours: "1", project: "Mixed", rate: "0.0" },
        { date: "2026-10-06", hours: "1", project: "Mixed", rate: "80.0" },
        { date: "2026-10-07", hours: "1", project: "Mixed", rate: "" },
      ),
    );
    const rates = (project: string) =>
      entries()
        .filter((e) => e.project === project)
        .map((e) => e.rate);
    expect(rates("Free")).toEqual([null]);
    expect(rates("Mixed")).toEqual([0, 80, 0]);
  });

  test("a row that can't be read is reported, and the rest comes in", async () => {
    const data = await run(
      harvest(
        { date: "someday", hours: "1" },
        { date: "2026-10-05", hours: "much" },
        { date: "2026-10-05", hours: "-2" },
        { date: "2026-10-05", hours: "1" },
      ),
    );
    expect(data.created).toBe(1);
    expect(data.errors).toEqual([
      { row: 2, reason: 'Unreadable date "someday"' },
      { row: 3, reason: 'Unreadable hours "much"' },
      { row: 4, reason: 'Hours out of range: "-2"' },
    ]);
  });
});

describe("import from FreshBooks", () => {
  const csv = [
    FRESHBOOKS,
    "2026-11-02,Nordwind GmbH,Website,Design,Homepage,jonas,Billed,1.3333,4800,90",
    "2026-11-03,Nordwind GmbH,,Meetings,,jonas,Unbilled,0.5,1800,90",
    "2026-11-04,Internal (My Studio),,General,Bookkeeping,Kim Roe,Non-billable,2,7200,",
  ].join("\n");

  test("the status says what was billed; time without a project or client has a place", async () => {
    const data = await run(csv, { people: { "Kim Roe": "mara" } });
    expect(data.people).toEqual([
      { name: "jonas", entries: 2, user_id: "jonas" },
      { name: "Kim Roe", entries: 1, user_id: null },
    ]);
    expect(entries()).toMatchObject([
      { project: "Website", duration_seconds: 4800, billable: 1, is_billed: 1, user_id: "jonas" },
      { project: "Nordwind GmbH", client: "Nordwind GmbH", billable: 1, is_billed: 0, rate: 90 },
      { project: "Internal", client: null, billable: 0, is_billed: 0, rate: null, user_id: "mara" },
    ]);
  });

  test("a person without an account goes to the one who imports", async () => {
    await run(csv, { people: { "Kim Roe": "nobody-with-this-id" } });
    expect(entries()[2].user_id).toBe(adminId);
  });
});

describe("the routes", () => {
  const csv = harvest({ date: "2026-10-05", hours: "1" });

  test("the preview suggests the mapping", async () => {
    const form = new FormData();
    form.append("csv", new File([csv], "time.csv", { type: "text/csv" }));
    const res = await app.request("/api/v1/plugins/time-tracker/import/preview", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const { data } = (await res.json()) as any;
    expect(data.total_rows).toBe(1);
    expect(data.suggested_mapping["0"]).toBe("date");
    expect(data.available_fields).toContain("hours");
  });

  test("only an admin imports, and a scoped token needs customers:write", async () => {
    const mapping = suggestTimeImportMapping(parseCsv(csv).headers);
    const user = createToken("mara", "user", []).token;
    expect((await send("/import", { csv, mapping }, user)).status).toBe(403);
    const scoped = createToken(adminId, "scoped", ["plugins:time-tracker:write"]).token;
    const res = await send("/import", { csv, mapping }, scoped);
    expect(res.status).toBe(403);
    expect(res.body.error).toContain("customers:write");
    expect(entries()).toEqual([]);
  });

  test("a mapping needs the day and the hours", async () => {
    const res = await send("/import", { csv, mapping: { "0": "date" } });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("'hours'");
  });
});

test("20,000 entries come in with the hours of the file, project by project", async () => {
  const rows: HarvestRow[] = [];
  const hours = new Map<string, number>();
  for (let i = 0; i < 20_000; i++) {
    const project = `Project ${i % 40}`;
    const quarter = ((i * 7) % 32) + 1;
    hours.set(project, (hours.get(project) ?? 0) + quarter / 4);
    rows.push({
      date: new Date(Date.UTC(2021, 0, 1 + (i % 1800))).toISOString().slice(0, 10),
      client: `Client ${i % 20}`,
      project,
      notes: `Work on part ${i}, as agreed`,
      hours: String(quarter / 4),
    });
  }
  const csv = harvest(...rows);
  const started = performance.now();
  const data = await run(csv);
  const took = performance.now() - started;
  expect(data).toMatchObject({ created: 20_000, customers_created: 20, new_projects: 40 });
  const sums = getDb()
    .query(
      `SELECT p.name, SUM(e.duration_seconds) / 3600.0 AS hours
         FROM tt_time_entries e JOIN tt_projects p ON p.id = e.project_id GROUP BY p.id`,
    )
    .all() as { name: string; hours: number }[];
  for (const s of sums) expect(s.hours).toBeCloseTo(hours.get(s.name)!, 6);
  expect(await run(csv, { dry_run: true })).toMatchObject({
    would_create: 0,
    skipped_existing: 20_000,
  });
  console.log(`20,000 entries in ${Math.round(took)} ms`);
}, 20_000);
