import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { existsSync, fstatSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { LATEST_MIGRATION_VERSION, runMigrations, schemaAtVersion } from "../database/migrations";
import { seed } from "../database/seed";
import { listen } from "../index";
import { getBackendPlugins, registerBackendPlugin } from "../plugins/registry";
import { runPluginMigrations } from "../plugins/runner";
import {
  setDestructiveDbOpsEnabled,
  setMaxRestoreBytes,
  setSnapshotSanitizer,
} from "../routes/export";
import { createToken } from "../services/api-token.service";
import { updateSettings } from "../services/settings.service";
import { resetEnvCache } from "../utils/env";

const TEST_DB = "./data/test-backup.db";
const MB = 1024 * 1024;
let app: Hono;
let adminToken: string;

async function login(username: string, password: string): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = (await res.json()) as { data: { token: string } };
  return body.data.token;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "backuptestpass";
  process.env.JWT_SECRET = "test-secret-key-that-is-at-least-32-chars-long";
  process.env.RATE_LIMIT_ENABLED = "false";
  resetEnvCache();

  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }

  initDatabase();
  runMigrations();
  runPluginMigrations();
  await seed();
  app = createApp();
  adminToken = await login("admin", "backuptestpass");

  // Add a customer so we can verify the backup contains real data
  getDb().run(
    "INSERT INTO customers (id, name, email) VALUES ('test-customer-1', 'Test Customer', 'test@example.com')",
  );
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {}
  }
});

describe("GET /export/sqlite", () => {
  test("streams a parseable SQLite snapshot", async () => {
    const res = await app.request("/api/v1/export/sqlite", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    if (res.status !== 200) {
      const errBody = await res.text();
      throw new Error(`Expected 200, got ${res.status}: ${errBody}`);
    }
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");

    const buf = new Uint8Array(await res.arrayBuffer());
    expect(buf.length).toBeGreaterThan(0);

    // Verify it's a real SQLite file by opening it
    const tmpPath = join(tmpdir(), `test-snapshot-${Date.now()}.db`);
    await Bun.write(tmpPath, buf);
    const probe = new Database(tmpPath, { readonly: true });
    try {
      const row = probe.query("SELECT name FROM customers WHERE id = ?").get("test-customer-1") as {
        name: string;
      } | null;
      expect(row?.name).toBe("Test Customer");
    } finally {
      probe.close();
      try {
        unlinkSync(tmpPath);
      } catch {}
    }
  });

  test("requires admin auth", async () => {
    const res = await app.request("/api/v1/export/sqlite");
    expect(res.status).toBe(401);
  });

  describe("with a large database", () => {
    /** Our copies that still have a name, and those that are open without one. */
    const named = () =>
      readdirSync(tmpdir()).filter((f) => f.startsWith(`inkvoice-snapshot-${process.pid}-`));
    const open = () =>
      readdirSync("/dev/fd").filter((fd) => {
        try {
          const file = fstatSync(Number(fd));
          return file.isFile() && file.nlink === 0 && file.size > 11 * MB;
        } catch {
          return false;
        }
      }).length;
    const download = (init?: RequestInit) =>
      app.request("/api/v1/export/sqlite", {
        headers: { Authorization: `Bearer ${adminToken}` },
        ...init,
      });

    beforeAll(() => {
      getDb().run("INSERT INTO stored_files VALUES ('dl', 'application/pdf', ?, zeroblob(?))", [
        11 * MB,
        11 * MB,
      ]);
    });

    afterAll(() => {
      getDb().run("DELETE FROM stored_files");
      getDb().run("VACUUM");
    });

    test("sends the copy in pieces, and it is gone when the download has ended", async () => {
      const names = named();
      const sizes: number[] = [];
      for await (const piece of (await download()).body!) {
        sizes.push(piece.length);
        if (sizes.length === 1) expect([open(), named()]).toEqual([1, names]);
      }
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBeGreaterThan(11 * MB);
      expect(Math.max(...sizes)).toBeLessThan(MB);
      await Bun.sleep(50);
      expect(open()).toBe(0);
    });

    test("closes the copy when the download is cut", async () => {
      const server = listen(app, { hostname: "127.0.0.1", port: 0 });
      try {
        const cut = new AbortController();
        const res = await fetch(new URL("/api/v1/export/sqlite", server.url), {
          headers: { Authorization: `Bearer ${adminToken}` },
          signal: cut.signal,
        });
        await res.body!.getReader().read();
        expect(open()).toBe(1);
        cut.abort();
        for (let i = 0; i < 100 && open() > 0; i++) await Bun.sleep(20);
        expect(open()).toBe(0);
      } finally {
        await server.stop(true);
      }
    });

    test("makes no copy for a HEAD request, which reads none", async () => {
      const res = await download({ method: "HEAD" });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/octet-stream");
      expect(open()).toBe(0);
    });
  });
});

describe("GET /export/backup", () => {
  test("leaves internal settings such as the vote secret out of the JSON", async () => {
    updateSettings({
      plugin_vote_secret: "vote-secret-must-stay-on-server",
      plugin_catalog_cache: '{"plugins":[]}',
    });

    const res = await app.request("/api/v1/export/backup", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("vote-secret-must-stay-on-server");

    const body = JSON.parse(text) as { data: { settings: Record<string, string> } };
    expect(body.data.settings.plugin_catalog_cache).toBeUndefined();
    expect(body.data.settings.company_name).toBeDefined();
  });

  test("leaves invoice share tokens out (they open and pay the invoice)", async () => {
    getDb().run(
      "INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status, total, share_token, is_published) VALUES ('inv-share', 'INV-SHARE-1', 'test-customer-1', '2026-10-01', 'sent', 10, 'json-backup-share-token', 1)",
    );
    const res = await app.request("/api/v1/export/backup", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const text = await res.text();
    expect(text).toContain("INV-SHARE-1");
    expect(text).not.toContain("json-backup-share-token");
  });
});

describe("GET /export/sqlite with a snapshot sanitizer", () => {
  afterEach(() => setSnapshotSanitizer(null));

  test("scrubs the copy it sends and leaves the live database alone", async () => {
    // Long enough to spill onto several overflow pages, which SQLite frees
    // without zeroing, so a careless scrub would leave the marker in the file.
    // settings has no search-index triggers that would reuse the freed pages.
    const secret = `${"a".repeat(20000)}scrub-target-marker${"b".repeat(200)}`;
    updateSettings({ scrub_probe: secret, scrub_keep: "kept" });
    const admin = getDb().query("SELECT id FROM users WHERE username = 'admin'").get() as {
      id: string;
    };
    let sanitizedFor: string | null | undefined;
    setSnapshotSanitizer((snapshot, ctx) => {
      sanitizedFor = ctx.userId;
      snapshot.run("DELETE FROM settings WHERE key = 'scrub_probe'");
    });

    const res = await app.request("/api/v1/export/sqlite", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    const buf = new Uint8Array(await res.arrayBuffer());

    // Not even in freed page space: a hex editor must not recover it.
    expect(Buffer.from(buf).includes("scrub-target-marker")).toBe(false);
    expect(sanitizedFor).toBe(admin.id);

    const tmpPath = join(tmpdir(), `test-scrubbed-${Date.now()}.db`);
    await Bun.write(tmpPath, buf);
    const probe = new Database(tmpPath, { readonly: true });
    try {
      const rows = probe
        .query("SELECT key, value FROM settings WHERE key LIKE 'scrub_%' ORDER BY key")
        .all();
      expect(rows).toEqual([{ key: "scrub_keep", value: "kept" }]);
    } finally {
      probe.close();
      unlinkSync(tmpPath);
    }

    const live = getDb().query("SELECT value FROM settings WHERE key = 'scrub_probe'").get() as {
      value: string;
    };
    expect(live.value).toBe(secret);
  });

  test("a failing sanitizer fails the download instead of sending an unscrubbed copy", async () => {
    setSnapshotSanitizer(() => {
      throw new Error("scrub failed");
    });

    const res = await app.request("/api/v1/export/sqlite", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get("content-disposition")).toBeNull();
    const head = new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).slice(0, 15));
    expect(head).not.toBe("SQLite format 3");
  });
});

describe("POST /export/restore", () => {
  test("rejects non-SQLite files", async () => {
    const formData = new FormData();
    formData.append("backup", new Blob(["this is not sqlite"]), "fake.db");

    const res = await app.request("/api/v1/export/restore", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { success: boolean; error: string };
    expect(body.success).toBe(false);
    expect(body.error).toContain("SQLite");
  });

  async function snapshot(): Promise<Uint8Array> {
    const res = await app.request("/api/v1/export/sqlite", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    return new Uint8Array(await res.arrayBuffer());
  }

  function upload(bytes: Uint8Array) {
    return app.request("/api/v1/export/restore", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/octet-stream",
      },
      body: new Uint8Array(bytes),
    });
  }

  function uploadForm(bytes: Uint8Array) {
    const formData = new FormData();
    formData.append("backup", new Blob([new Uint8Array(bytes)]), "backup.db");
    return app.request("/api/v1/export/restore", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });
  }

  /** Copies of an upload that were left next to the database. */
  const leftovers = () =>
    readdirSync("./data").filter((f) => f.startsWith("test-backup.db.incoming"));

  test("refuses a backup that carries a trigger the app does not create (INK-015)", async () => {
    const tmpPath = join(tmpdir(), `restore-trigger-${Date.now()}.db`);
    await Bun.write(tmpPath, await snapshot());
    const doctored = new Database(tmpPath);
    doctored.exec(
      "CREATE TRIGGER skim AFTER INSERT ON payments BEGIN UPDATE invoices SET total = 0; END;",
    );
    doctored.close();
    const bytes = new Uint8Array(readFileSync(tmpPath));
    unlinkSync(tmpPath);

    const res = await upload(bytes);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("trigger skim");
    // The live database was never touched.
    expect(getDb().query("SELECT name FROM customers WHERE id = 'test-customer-1'").get()).toEqual({
      name: "Test Customer",
    });
  });

  /**
   * A database as an older version of the app left it, with one customer and
   * its plugins at the versions of that time, by their id.
   */
  function olderDatabase(version: number, plugins: Record<string, number> = {}): Database {
    const db = schemaAtVersion(version);
    db.exec(`CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now')));`);
    for (let v = 1; v <= version; v++) {
      db.run("INSERT INTO schema_migrations (version, name) VALUES (?, 'then')", [v]);
    }
    db.exec(`CREATE TABLE plugin_schema_migrations (
      plugin_id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (plugin_id, version));`);
    for (const plugin of getBackendPlugins()) {
      for (const migration of plugin.migrations) {
        if (migration.version > (plugins[plugin.id] ?? 0)) continue;
        migration.up(db);
        db.run("INSERT INTO plugin_schema_migrations (plugin_id, version, name) VALUES (?, ?, ?)", [
          plugin.id,
          migration.version,
          migration.name,
        ]);
      }
    }
    db.run("INSERT INTO customers (id, name) VALUES ('older', 'Older Customer')");
    return db;
  }

  /** Puts back the database that was live before a test restored another one. */
  async function restoreAgain(before: Uint8Array, restored: Response) {
    adminToken = await login("admin", "backuptestpass");
    for (const res of [restored, await upload(before)]) {
      const { data } = (await res.json()) as { data: { previous_db_kept_at: string } };
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(data.previous_db_kept_at + suffix, { force: true });
      }
    }
    adminToken = await login("admin", "backuptestpass");
  }

  const searchTrigger = (db: Database) =>
    (
      db.query("SELECT sql FROM sqlite_master WHERE name = 'customers_fts_update'").get() as {
        sql: string;
      }
    ).sql;

  // 46 is v0.7.1, before migration 53 gave the search triggers another text.
  test.each([
    10, 46,
  ])("restores a backup of an older version (migration %i) and updates it", async (version) => {
    const today = await snapshot();
    const older = olderDatabase(version);
    expect(searchTrigger(older)).not.toBe(searchTrigger(getDb()));
    const current = searchTrigger(getDb());
    const res = await upload(older.serialize());
    older.close();
    expect(res.status).toBe(200);
    expect(getDb().query("SELECT name FROM customers").all()).toEqual([{ name: "Older Customer" }]);
    expect(getDb().query("SELECT MAX(version) AS v FROM schema_migrations").get()).toEqual({
      v: LATEST_MIGRATION_VERSION,
    });
    expect(searchTrigger(getDb())).toBe(current);
    await restoreAgain(today, res);
  });

  const pluginTriggers = (db: Database, prefix: string) =>
    db
      .query(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE ? ORDER BY 1",
      )
      .all(`${prefix}%`) as { name: string; sql: string }[];

  // The time tracker as it was in 0.3.0 to 0.4.0 (1) and in 0.5.0 to 0.7.1 (2).
  test.each([
    [33, 1],
    [39, 2],
    [46, 2],
  ])("restores a backup of migration %i with version %i of the time tracker", async (version, tracker) => {
    const today = await snapshot();
    const current = pluginTriggers(getDb(), "tt_");
    expect(current).toHaveLength(3);
    const older = olderDatabase(version, { "time-tracker": tracker });
    expect(pluginTriggers(older, "tt_")).not.toEqual(current);
    // Two drafts that were merged, the first of them deleted afterwards: its time was set free.
    for (const [id, deleted] of [
      ["first", "2026-05-01 10:00:00"],
      ["second", null],
      ["merged", null],
    ]) {
      older.run(
        `INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status, deleted_at)
         VALUES (?, ?, 'older', '2026-04-30', 'draft', ?)`,
        [id, `DRAFT-${id}`, deleted],
      );
    }
    older.exec(`
      INSERT INTO invoice_groups (id, name, consolidated_invoice_id) VALUES ('g', 'April', 'merged');
      INSERT INTO invoice_group_members (group_id, invoice_id) VALUES ('g', 'first'), ('g', 'second');
      INSERT INTO tt_projects (id, name) VALUES ('p', 'Project');
      INSERT INTO tt_time_entries (id, project_id, started_at, is_billed, invoice_id, user_id) VALUES
        ('on-first', 'p', '2026-04-02', 0, 'first', 'u'),
        ('on-second', 'p', '2026-04-03', 1, 'second', 'u'),
        ('on-none', 'p', '2026-04-04', 0, NULL, 'u');`);

    const res = await upload(older.serialize());
    older.close();
    expect(res.status).toBe(200);
    expect(pluginTriggers(getDb(), "tt_")).toEqual(current);
    expect(
      getDb().query("SELECT id, is_billed FROM tt_time_entries ORDER BY started_at").all(),
    ).toEqual([
      { id: "on-first", is_billed: 1 },
      { id: "on-second", is_billed: 1 },
      { id: "on-none", is_billed: 0 },
    ]);
    await restoreAgain(today, res);
  });

  test("restores a backup with an older version of any plugin", async () => {
    const trigger = (table: string) => `DROP TRIGGER IF EXISTS restore_probe_added;
      CREATE TRIGGER restore_probe_added AFTER INSERT ON customers
      BEGIN INSERT INTO ${table} VALUES (NEW.id); END;`;
    registerBackendPlugin({
      id: "restore-probe",
      version: "1.2.0",
      routes: new Hono(),
      // The newest first: the order in the list says nothing.
      migrations: [
        { version: 3, name: "three", up: (db) => db.exec(trigger("restore_probe_new")) },
        {
          version: 1,
          name: "one",
          up: (db) => db.exec(`CREATE TABLE restore_probe (id TEXT); ${trigger("restore_probe")}`),
        },
        {
          version: 2,
          name: "two",
          up: (db) => db.exec("CREATE TABLE restore_probe_new (id TEXT)"),
        },
      ],
    });
    try {
      const today = await snapshot();
      for (const version of [1, 2]) {
        const older = olderDatabase(46, { "restore-probe": version });
        const res = await upload(older.serialize());
        older.close();
        expect(res.status).toBe(200);
        const [added] = pluginTriggers(getDb(), "restore_probe");
        expect(added.sql).toContain("INSERT INTO restore_probe_new");
        await restoreAgain(today, res);
      }
    } finally {
      const all = getBackendPlugins();
      all.splice(
        all.findIndex((plugin) => plugin.id === "restore-probe"),
        1,
      );
    }
  });

  test.each([
    ["customers_fts_update", "AFTER UPDATE ON customers"],
    ["tt_invoice_trashed", "AFTER UPDATE OF deleted_at ON invoices"],
    ["tt_invoice_purged", "BEFORE DELETE ON invoices"],
  ])("refuses an older backup whose trigger %s has another text", async (name, when) => {
    const older = olderDatabase(46, { "time-tracker": 2 });
    older.exec(
      `DROP TRIGGER ${name}; CREATE TRIGGER ${name} ${when} BEGIN DELETE FROM payments; END;`,
    );
    const res = await upload(older.serialize());
    older.close();
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      `Backup contains schema objects this app does not create: trigger ${name}`,
    );
  });

  // Only the refusal says whether it was read: with the 46 it holds, the old
  // search trigger next to it counts as the app's own.
  test.each([
    ["view", "CREATE VIEW schema_migrations AS SELECT 46 AS version"],
    ["table", "CREATE VIRTUAL TABLE schema_migrations USING fts5(version)"],
  ])("does not read the version of a backup from a %s that would run", async (type, sql) => {
    const older = olderDatabase(46);
    older.exec(`DROP TABLE schema_migrations; ${sql};`);
    if (type === "table") older.exec("INSERT INTO schema_migrations VALUES (46)");
    const res = await upload(older.serialize());
    older.close();
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as { error: string };
    expect(error).toContain(`${type} schema_migrations`);
    expect(error).toContain("trigger customers_fts_update");
  });

  test.each([
    ["the file as the body", upload],
    ["a form", uploadForm],
  ])("restores its own snapshot from %s, moving the previous database and WAL aside", async (_, send) => {
    const res = await send(await snapshot());
    expect(res.status).toBe(200);
    const kept = ((await res.json()) as { data: { previous_db_kept_at: string } }).data
      .previous_db_kept_at;
    expect(existsSync(kept)).toBe(true);
    expect(getDb().query("SELECT name FROM customers WHERE id = 'test-customer-1'").get()).toEqual({
      name: "Test Customer",
    });
    for (const suffix of ["", "-wal", "-shm"]) {
      try {
        unlinkSync(kept + suffix);
      } catch {}
    }
    adminToken = await login("admin", "backuptestpass");
  });

  // Files on invoices make a database this big, so the upload goes through a
  // real server here: it has a limit of its own in front of the app's.
  test.each([11, 130])("restores a backup of %i MB", async (megabytes) => {
    const tmpPath = join(tmpdir(), `restore-large-${Date.now()}.db`);
    await Bun.write(tmpPath, await snapshot());
    const copy = new Database(tmpPath);
    copy.run("INSERT INTO stored_files VALUES (?, 'application/pdf', ?, zeroblob(?))", [
      `large-${megabytes}`,
      megabytes * MB,
      megabytes * MB,
    ]);
    copy.close();

    const server = listen(app, { hostname: "127.0.0.1", port: 0 });
    try {
      const res = await fetch(new URL("/api/v1/export/restore", server.url), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/octet-stream",
        },
        body: Bun.file(tmpPath),
      });
      expect(res.status).toBe(200);
      const kept = ((await res.json()) as { data: { previous_db_kept_at: string } }).data
        .previous_db_kept_at;
      expect(
        getDb()
          .query("SELECT length(content) AS size FROM stored_files WHERE sha256 = ?")
          .get(`large-${megabytes}`),
      ).toEqual({ size: megabytes * MB });
      getDb().run("DELETE FROM stored_files");
      getDb().run("VACUUM");
      for (const suffix of ["", "-wal", "-shm"]) rmSync(kept + suffix, { force: true });
    } finally {
      await server.stop(true);
      unlinkSync(tmpPath);
    }
  });

  /** An upload that comes in pieces of 1 MB, and how many of them were read. */
  function pieces(count: number, headers: Record<string, string>) {
    const chunk = new Uint8Array(MB);
    const read = { megabytes: 0 };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (read.megabytes === count) return controller.close();
          read.megabytes++;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const res = app.request("/api/v1/export/restore", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", ...headers },
      body,
      // @ts-expect-error: Bun needs duplex for a streamed request body.
      duplex: "half",
    });
    return { res, read };
  }

  test("refuses a backup over 500 MB before it reads it", async () => {
    for (const type of ["application/octet-stream", "multipart/form-data; boundary=x"]) {
      const { res, read } = pieces(502, {
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": type,
        "Content-Length": String(502 * MB),
      });
      expect((await res).status).toBe(413);
      expect(read.megabytes).toBe(0);
    }
  });

  test("takes a backup up to the limit and not a byte more", async () => {
    const bytes = await snapshot();
    // SQLite ignores what comes after its last page, so this is a backup too.
    const longer = new Uint8Array(bytes.length + 1);
    longer.set(bytes);
    setMaxRestoreBytes(bytes.length);
    try {
      for (const send of [upload, uploadForm]) {
        const res = await send(longer);
        expect(res.status).toBe(413);
        expect(leftovers()).toEqual([]);
      }
      // Without a declared size it is counted as it arrives, and the rest is not read.
      setMaxRestoreBytes(3 * MB - 1);
      const { res, read } = pieces(20, { Authorization: `Bearer ${adminToken}` });
      expect((await res).status).toBe(413);
      expect(read.megabytes).toBe(3);
      expect(leftovers()).toEqual([]);

      setMaxRestoreBytes(bytes.length);
      const exact = await upload(bytes);
      expect(exact.status).toBe(200);
      const kept = ((await exact.json()) as { data: { previous_db_kept_at: string } }).data
        .previous_db_kept_at;
      for (const suffix of ["", "-wal", "-shm"]) rmSync(kept + suffix, { force: true });
    } finally {
      setMaxRestoreBytes();
    }
  });

  test("a connection that is cut leaves the database alone and no file behind", async () => {
    const bytes = await snapshot();
    const server = listen(app, { hostname: "127.0.0.1", port: 0 });
    try {
      const socket = connect(server.port as number, "127.0.0.1");
      await once(socket, "connect");
      socket.write(
        [
          "POST /api/v1/export/restore HTTP/1.1",
          "Host: localhost",
          `Authorization: Bearer ${adminToken}`,
          "Content-Type: application/octet-stream",
          `Content-Length: ${bytes.length}`,
          "\r\n",
        ].join("\r\n"),
      );
      socket.write(bytes.subarray(0, 200_000));
      while (leftovers().length === 0) await Bun.sleep(5);
      const live = getDb();
      socket.destroy();
      while (leftovers().length > 0) await Bun.sleep(5);
      expect(getDb()).toBe(live);
      expect(getDb().query("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    } finally {
      await server.stop(true);
    }
  });

  test("removes what is not a whole database", async () => {
    const bytes = await snapshot();
    expect((await upload(new TextEncoder().encode("this is not sqlite"))).status).toBe(400);
    // Pages missing at the end: the first bytes are right, the check fails.
    expect((await upload(bytes.subarray(0, bytes.length - 40_960))).status).toBeOneOf([400, 500]);
    expect((await upload(new Uint8Array(0))).status).toBe(400);
    expect(leftovers()).toEqual([]);
    expect(getDb().query("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
  });

  test("reads nothing from anyone who may not restore", async () => {
    const stranger = pieces(50, {});
    expect((await stranger.res).status).toBe(401);
    expect(stranger.read.megabytes).toBe(0);

    setDestructiveDbOpsEnabled(false);
    try {
      const off = pieces(50, { Authorization: `Bearer ${adminToken}` });
      expect((await off.res).status).toBe(400);
      expect(off.read.megabytes).toBe(0);
    } finally {
      setDestructiveDbOpsEnabled(true);
    }
  });

  test("rejects empty uploads", async () => {
    const formData = new FormData();
    const res = await app.request("/api/v1/export/restore", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formData,
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /export/wipe", () => {
  test("requires DELETE confirmation", async () => {
    const res = await app.request("/api/v1/export/wipe", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "yes" }),
    });
    expect(res.status).toBe(400);
  });

  test("wipes data and preserves admin user", async () => {
    // Add some throwaway data first
    const db = getDb();
    db.run("INSERT INTO customers (id, name) VALUES ('to-wipe', 'Wipe Me')");
    db.run("INSERT INTO products (id, name, unit_price) VALUES ('p-wipe', 'Test Product', 10)");
    db.run("INSERT INTO stored_files VALUES ('abc', 'application/pdf', 1, x'25')");
    db.run(
      "INSERT INTO document_attachments (document_type, document_id, file_sha256, file_name) VALUES ('invoice', 'i', 'abc', 'a.pdf')",
    );

    const before = db.query("SELECT COUNT(*) as c FROM customers").get() as { c: number };
    expect(before.c).toBeGreaterThan(0);

    const res = await app.request("/api/v1/export/wipe", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" }),
    });
    expect(res.status).toBe(200);

    const customersAfter = db.query("SELECT COUNT(*) as c FROM customers").get() as { c: number };
    const productsAfter = db.query("SELECT COUNT(*) as c FROM products").get() as { c: number };
    const usersAfter = db.query("SELECT COUNT(*) as c FROM users WHERE is_admin = 1").get() as {
      c: number;
    };

    expect(customersAfter.c).toBe(0);
    expect(productsAfter.c).toBe(0);
    expect(usersAfter.c).toBeGreaterThan(0);
    for (const table of ["stored_files", "document_attachments"]) {
      expect(db.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });

  test("also removes credentials and saved payment methods (INK-012)", async () => {
    const db = getDb();
    const adminId = (
      db.query("SELECT id FROM users WHERE username = 'admin'").get() as {
        id: string;
      }
    ).id;
    db.run("INSERT INTO customers (id, name) VALUES ('pm-owner', 'Card Holder')");
    db.run(
      "INSERT INTO customer_payment_methods (id, customer_id, gateway_customer_id, gateway_method_id) VALUES ('pm-1', 'pm-owner', 'cus_x', 'pm_x')",
    );
    const apiToken = createToken(adminId, "integration", []).token;

    const res = await app.request("/api/v1/export/wipe", {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" }),
    });
    expect(res.status).toBe(200);
    for (const table of ["api_tokens", "customer_payment_methods", "device_sessions"]) {
      const row = db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(row.n).toBe(0);
    }
    const tokenUse = await app.request("/api/v1/invoices", {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    expect(tokenUse.status).toBe(401);
    // The search index is emptied through FTS, not left pointing at nothing.
    const hits = db.query("SELECT COUNT(*) AS n FROM search_index").get() as { n: number };
    expect(hits.n).toBe(0);
  });

  test("requires admin auth", async () => {
    const res = await app.request("/api/v1/export/wipe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" }),
    });
    expect(res.status).toBe(401);
  });
});

describe("settings report whether restore and wipe are available", () => {
  afterEach(() => setDestructiveDbOpsEnabled(true));

  async function getSettings(): Promise<Record<string, string>> {
    const res = await app.request("/api/v1/settings", {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: Record<string, string> }).data;
  }

  test("a self-hosted install offers them", async () => {
    expect((await getSettings()).destructive_db_ops).toBe("true");
  });

  test("a deployment that disables them says so", async () => {
    setDestructiveDbOpsEnabled(false);
    expect((await getSettings()).destructive_db_ops).toBe("false");
  });

  test("saving settings keeps the answer, since the page replaces its state with the response", async () => {
    setDestructiveDbOpsEnabled(false);
    const res = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(await getSettings()),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, string> };
    expect(body.data.destructive_db_ops).toBe("false");
  });
});
