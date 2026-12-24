import { Database } from "bun:sqlite";
import { createReadStream, existsSync, openSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { LATEST_MIGRATION_VERSION, runMigrations, schemaAtVersion } from "../database/migrations";
import { seed } from "../database/seed";
import { MAX_RESTORE_BYTES, uploadLimit } from "../middleware/body-limits";
import { replayPluginMigrations, runPluginMigrations } from "../plugins/runner";
import { stripInternalSettings } from "../services/settings.service";
import { todayIso } from "../utils/date";
import { getEnv } from "../utils/env";
import { HttpError } from "../utils/http-error";
import { logger } from "../utils/logger";
import { refuseUploadInDemo } from "../utils/uploaded-file";

const exportRoutes = new Hono();

// Extension point: a deployment where the admin downloading a snapshot is not
// the server operator (e.g. one database per customer workspace) registers a
// sanitizer that strips credentials (teammates' password hashes, tokens) from
// the copy before it is sent. It runs on the temporary snapshot, never on the
// live database, and a sanitizer that throws fails the download.
export type SnapshotSanitizer = (snapshot: Database, ctx: { userId: string | null }) => void;

let snapshotSanitizer: SnapshotSanitizer | null = null;

export function setSnapshotSanitizer(sanitizer: SnapshotSanitizer | null): void {
  snapshotSanitizer = sanitizer;
}

function sanitizeSnapshot(path: string, userId: string | null): void {
  if (!snapshotSanitizer) return;
  const snapshot = new Database(path);
  try {
    // Zero what the sanitizer deletes, then rebuild the file so none of it
    // survives in freed pages.
    snapshot.exec("PRAGMA secure_delete = ON");
    snapshotSanitizer(snapshot, { userId });
    snapshot.exec("VACUUM");
  } finally {
    snapshot.close();
  }
}

exportRoutes.get("/backup", (c) => {
  const db = getDb();

  const settings = db.query("SELECT key, value FROM settings").all() as {
    key: string;
    value: string;
  }[];
  const settingsObj = stripInternalSettings(
    Object.fromEntries(settings.map((s) => [s.key, s.value])),
  );

  const customers = db.query("SELECT * FROM customers").all();
  const customFields = db.query("SELECT * FROM custom_fields").all();
  const products = db.query("SELECT * FROM products").all();
  const taxDefinitions = db.query("SELECT * FROM tax_definitions").all();
  const taxGroupComponents = db.query("SELECT * FROM tax_group_components").all();
  // Share tokens open (and pay) the invoice; a backup file has no use for them.
  const invoices = (db.query("SELECT * FROM invoices").all() as Record<string, unknown>[]).map(
    ({ share_token: _shareToken, ...invoice }) => invoice,
  );
  const invoiceItems = db.query("SELECT * FROM invoice_items").all();
  // The parts of lines with a combined tax.
  const invoiceItemTaxes = db.query("SELECT * FROM invoice_item_taxes").all();
  const templates = db.query("SELECT * FROM templates").all();
  const users = db
    .query(
      "SELECT id, username, email, display_name, is_admin, is_active, created_at, updated_at FROM users",
    )
    .all();
  const userPermissions = db.query("SELECT * FROM user_permissions").all();

  const ttProjects = (() => {
    try {
      return db.query("SELECT * FROM tt_projects").all();
    } catch {
      return [];
    }
  })();
  const ttTimeEntries = (() => {
    try {
      return db.query("SELECT * FROM tt_time_entries").all();
    } catch {
      return [];
    }
  })();

  const ttCustomerRates = (() => {
    try {
      return db.query("SELECT * FROM tt_customer_rates").all();
    } catch {
      return [];
    }
  })();

  const backup = {
    version: "1.0",
    exported_at: new Date().toISOString(),
    data: {
      settings: settingsObj,
      customers,
      custom_fields: customFields,
      products,
      tax_definitions: taxDefinitions,
      tax_group_components: taxGroupComponents,
      invoices,
      invoice_items: invoiceItems,
      invoice_item_taxes: invoiceItemTaxes,
      templates,
      users,
      user_permissions: userPermissions,
      tt_projects: ttProjects,
      tt_time_entries: ttTimeEntries,
      tt_customer_rates: ttCustomerRates,
    },
  };

  c.header("Content-Type", "application/json");
  c.header("Content-Disposition", `attachment; filename="inkvoice-backup-${todayIso()}.json"`);
  return c.body(JSON.stringify(backup, null, 2));
});

/**
 * Streams a consistent SQLite snapshot of the live database. Uses
 * `VACUUM INTO` so the backup is taken atomically without blocking writers
 * for long, and is a single-file copy that can be `cp`-ed back to disk to
 * restore.
 *
 * The copy is read from the disk while it is sent, so a database that files on
 * invoices made large takes no memory. It loses its name as soon as it is open,
 * and its space when the download has ended or was cut.
 */
exportRoutes.get("/sqlite", (c) => {
  const headers = {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="inkvoice-${todayIso()}.db"`,
  };
  // Nobody reads the body of this one, so a copy would stay open.
  if (c.req.method === "HEAD") return c.body(null, 200, headers);

  // Don't snapshot into the data dir — keep it in tmp so a stuck file can't
  // pollute the user's data directory if streaming fails.
  const tmpPath = join(tmpdir(), `inkvoice-snapshot-${process.pid}-${Date.now()}.db`);

  try {
    const db = getDb();
    db.exec(`VACUUM INTO '${tmpPath.replace(/'/g, "''")}'`);

    if (!existsSync(tmpPath)) {
      return c.json({ success: false, error: "Snapshot creation failed" }, 500);
    }
    sanitizeSnapshot(tmpPath, c.get("user")?.sub ?? null);

    const copy = createReadStream(tmpPath, { fd: openSync(tmpPath, "r") });
    return c.body(Readable.toWeb(copy) as unknown as ReadableStream, 200, headers);
  } catch (err) {
    return c.json(
      { success: false, error: err instanceof Error ? err.message : "Backup failed" },
      500,
    );
  } finally {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
  }
});

const SQLITE_MAGIC = "SQLite format 3\0";

function looksLikeSqlite(buf: Uint8Array): boolean {
  if (buf.length < SQLITE_MAGIC.length) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i++) {
    if (buf[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

// Extension point: restore/wipe replace or empty the live env.DATABASE_PATH
// file. A deployment whose databases are managed elsewhere (e.g. scoped per
// workspace via async-local storage) disables them.
let destructiveDbOpsEnabled = true;

export function setDestructiveDbOpsEnabled(enabled: boolean): void {
  destructiveDbOpsEnabled = enabled;
}

export function isDestructiveDbOpsEnabled(): boolean {
  return destructiveDbOpsEnabled;
}

let maxRestoreBytes = MAX_RESTORE_BYTES;

/** For tests: a limit that takes no 500 MB to reach. Without a value, back to the real one. */
export function setMaxRestoreBytes(bytes = MAX_RESTORE_BYTES): void {
  maxRestoreBytes = bytes;
}

const restoreAvailable: MiddlewareHandler = async (c, next) => {
  if (!destructiveDbOpsEnabled) {
    return c.json({ success: false, error: "Restore is not available in this deployment" }, 400);
  }
  await next();
};

const isForm = (c: Context) =>
  /^multipart\/form-data/i.test(c.req.header("Content-Type")?.trim() ?? "");

// The form is counted before the route sees it, the plain body while it is saved.
const restoreFormLimit: MiddlewareHandler = (c, next) =>
  isForm(c) ? uploadLimit(maxRestoreBytes)(c, next) : next();

/**
 * Puts the uploaded backup in a file. As the body itself it goes there as it
 * arrives, so a large one takes no memory. A form, for scripts from before,
 * is held in memory whole.
 */
async function saveBackupUpload(c: Context, path: string): Promise<void> {
  const tooLarge = () => new HttpError(413, "A backup can be 500 MB");
  const missing = () => new HttpError(400, "The backup file is missing or empty");
  if (isForm(c)) {
    // Not c.req.parseBody(): it holds on to one more copy of the upload.
    const form = await c.req.raw.formData().catch(() => null);
    const file = form?.get("backup");
    if (!(file instanceof File) || file.size === 0) throw missing();
    if (file.size > maxRestoreBytes) throw tooLarge();
    await Bun.write(path, file);
    return;
  }

  if (Number(c.req.header("Content-Length")) > maxRestoreBytes) throw tooLarge();
  if (!c.req.raw.body) throw missing();
  let size = 0;
  const writer = Bun.file(path).writer();
  try {
    for await (const chunk of c.req.raw.body) {
      size += chunk.length;
      if (size > maxRestoreBytes) throw tooLarge();
      writer.write(chunk);
      await writer.flush();
    }
  } catch (err) {
    if (c.req.raw.signal.aborted) throw new HttpError(400, "The backup did not arrive whole");
    throw err;
  } finally {
    await writer.end();
  }
  if (size === 0) throw missing();
}

/**
 * Replace the live database with an uploaded SQLite snapshot: the body of the
 * request, or the field `backup` of a form.
 *
 * Flow:
 *   1. Write the upload to a side path.
 *   2. Verify it is a SQLite file by magic header.
 *   3. Run `PRAGMA integrity_check` against it.
 *   4. Close the live DB connection.
 *   5. Rename the current DB aside (kept on disk as a safety net).
 *   6. Move the verified file into place and re-open.
 *   7. Run migrations so older snapshots get any newly-added columns.
 */
exportRoutes.post("/restore", restoreAvailable, restoreFormLimit, async (c) => {
  refuseUploadInDemo();
  const dbPath = getEnv().DATABASE_PATH;
  const ts = todayIso();
  const sidePath = `${dbPath}.replaced-${ts}-${Date.now()}`;
  const incomingPath = `${dbPath}.incoming-${Date.now()}`;

  try {
    // Stage to disk and run an integrity check before touching the live DB.
    await saveBackupUpload(c, incomingPath);
    const head = await Bun.file(incomingPath).slice(0, SQLITE_MAGIC.length).bytes();
    if (!looksLikeSqlite(head)) {
      return c.json({ success: false, error: "Not a valid SQLite database file" }, 400);
    }
    const probe = new Database(incomingPath, { readonly: true });
    try {
      // Nothing defined in the uploaded schema may run while it is examined.
      probe.exec("PRAGMA trusted_schema = OFF");
      const integrity = probe.query("PRAGMA integrity_check").get() as {
        integrity_check: string;
      } | null;
      if (!integrity || integrity.integrity_check !== "ok") {
        return c.json({ success: false, error: "Backup failed integrity check" }, 400);
      }
      const foreign = unexpectedSchemaObjects(probe, getDb());
      if (foreign.length > 0) {
        return c.json(
          {
            success: false,
            error: `Backup contains schema objects this app does not create: ${foreign.join(", ")}`,
          },
          400,
        );
      }
    } finally {
      probe.close();
    }

    // Swap files. The -wal and -shm files belong to the database they sit
    // next to, so they move aside with it: left behind, SQLite could read
    // the old database's pages into the restored one.
    closeDatabase();
    for (const suffix of ["", "-wal", "-shm"]) {
      if (existsSync(dbPath + suffix)) renameSync(dbPath + suffix, sidePath + suffix);
    }
    renameSync(incomingPath, dbPath);

    // Re-open and migrate so older snapshots get current schema
    initDatabase();
    runMigrations();
    runPluginMigrations();
    await seed();

    return c.json({
      success: true,
      data: { previous_db_kept_at: sidePath },
    });
  } catch (err) {
    // Refused while it was saved: nothing was touched yet.
    if (err instanceof HttpError) throw err;
    logger.error({ err }, "Database restore failed");
    // Best-effort recovery: put the previous database (and its WAL) back.
    try {
      closeDatabase();
      if (existsSync(sidePath)) {
        for (const suffix of ["", "-wal", "-shm"]) {
          if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
        }
        for (const suffix of ["", "-wal", "-shm"]) {
          if (existsSync(sidePath + suffix)) renameSync(sidePath + suffix, dbPath + suffix);
        }
      }
      initDatabase();
    } catch (recoverErr) {
      logger.error({ err: recoverErr, sidePath }, "Restore recovery failed; restore from sidePath");
    }
    // The detail (a filesystem path, a SQLite message) stays in the log.
    return c.json({ success: false, error: "Restore failed" }, 500);
  } finally {
    // Whatever was not moved into place, with the files SQLite puts next to it.
    for (const suffix of ["", "-wal", "-shm"]) rmSync(incomingPath + suffix, { force: true });
  }
});

type SchemaRow = { type: string; name: string; sql: string | null };

const isVirtual = (row: SchemaRow) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(row.sql ?? "");

/**
 * The highest migration an uploaded database says it has; 0 when it says none.
 * Only a plain table is asked: reading a view or a virtual table runs it.
 */
function schemaVersion(incoming: Database, objects: SchemaRow[]): number {
  const table = objects.find((row) => row.name === "schema_migrations");
  if (table?.type !== "table" || isVirtual(table)) return 0;
  try {
    const row = incoming.query("SELECT MAX(version) AS version FROM schema_migrations").get();
    return Number((row as { version: unknown }).version) || 0;
  } catch {
    return 0;
  }
}

/**
 * Triggers, views and virtual tables in an uploaded database that neither the
 * live schema (built by this app's migrations) nor the schema of the version
 * the upload comes from nor any version of a plugin has with the same SQL. A
 * trigger in a restored file would run on every later write, so only the ones
 * the migrations create may come along. Plain tables and indexes hold data and
 * are fine.
 */
function unexpectedSchemaObjects(incoming: Database, live: Database): string[] {
  const listing = "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'";
  const key = (row: SchemaRow) => JSON.stringify([row.type, row.name, row.sql]);
  const known = new Set<string>();
  const learn = (db: Database) => {
    for (const row of db.query(listing).all() as SchemaRow[]) known.add(key(row));
  };
  learn(live);
  const rows = incoming.query(listing).all() as SchemaRow[];
  // An older backup has the triggers of its time. runMigrations replaces them.
  const then = schemaAtVersion(schemaVersion(incoming, rows));
  learn(then);
  then.close();
  // The same for the plugins, which count their versions on their own.
  const plugins = schemaAtVersion(LATEST_MIGRATION_VERSION);
  replayPluginMigrations(plugins, () => learn(plugins));
  plugins.close();

  const virtualNames = rows.filter(isVirtual).map((r) => r.name);
  const foreign: string[] = [];
  for (const row of rows) {
    const executable = row.type === "trigger" || row.type === "view" || isVirtual(row);
    if (!executable) continue;
    if (!known.has(key(row))) foreign.push(`${row.type} ${row.name}`);
  }
  // Shadow tables of an unknown virtual table are covered by rejecting it.
  return foreign.filter((f) => !virtualNames.some((v) => f.startsWith(`table ${v}_`)));
}

/** Tables a wipe keeps: the accounts with their two-factor sign-in, so the
 *  operator can sign in again, and nobody without a code, and the bookkeeping
 *  that says which migrations and bundled templates exist. */
const WIPE_KEEP = new Set([
  "users",
  "user_permissions",
  "user_two_factor",
  "user_recovery_codes",
  "schema_migrations",
  "plugin_schema_migrations",
  "builtin_template_versions",
]);

/**
 * Wipe every business record. Resets settings to defaults and re-seeds an
 * empty database, but preserves the admin user (so the operator can still
 * log in afterward).
 */
exportRoutes.post("/wipe", async (c) => {
  if (!destructiveDbOpsEnabled) {
    return c.json({ success: false, error: "Wipe is not available in this deployment" }, 400);
  }

  const body = (await c.req.json().catch(() => ({}))) as { confirm?: string };
  if (body.confirm !== "DELETE") {
    return c.json({ success: false, error: "Confirmation phrase required" }, 400);
  }

  const db = getDb();
  // Every table except the accounts and the schema bookkeeping, found from
  // the schema itself so a table added later is wiped too. API tokens,
  // device sessions, reset links and saved payment methods go with the data.
  const tables = (
    db
      .query(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as { name: string; sql: string | null }[]
  ).filter((t) => !WIPE_KEEP.has(t.name));
  // An FTS index is emptied through its virtual table; its shadow tables are
  // its private storage.
  const virtualTables = tables
    .filter((t) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(t.sql ?? ""))
    .map((t) => t.name);
  const targets = tables.filter((t) => !virtualTables.some((v) => t.name.startsWith(`${v}_`)));

  // foreign_keys can only change outside a transaction. With it off, the
  // order of the deletes does not matter, and the whole wipe is one
  // transaction: one failing delete rolls everything back.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      for (const { name } of targets) {
        db.run(`DELETE FROM "${name.replace(/"/g, '""')}"`);
      }
    })();
  } catch (err) {
    logger.error({ err }, "Wipe failed; nothing was deleted");
    return c.json({ success: false, error: "Wipe failed; nothing was deleted" }, 500);
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }

  // Re-seed defaults (settings, default tax def, builtin templates).
  // Admin user already exists, seed() is idempotent on it.
  await seed();

  return c.json({ success: true, data: { message: "All data wiped" } });
});

export { exportRoutes };
