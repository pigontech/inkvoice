import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbStorage } from "../database/connection";
import { runMigrations, setMigrationBackupsEnabled } from "../database/migrations";
import { resetEnvCache } from "../utils/env";

let dir: string;
let dbPath: string;
let db: Database;
const previousPath = process.env.DATABASE_PATH;

function customers(path: string): string[] {
  const copy = new Database(path);
  try {
    return (copy.query("SELECT name FROM customers ORDER BY name").all() as { name: string }[]).map(
      (row) => row.name,
    );
  } finally {
    copy.close();
  }
}

/** Starts the app's migrations and returns what the copy they made holds. */
function customersInCopy(): string[] {
  const existing = new Set(readdirSync(dir));
  dbStorage.run({ db }, () => runMigrations());
  const copies = readdirSync(dir).filter((f) => f.includes(".backup-") && !existing.has(f));
  expect(copies).toHaveLength(1);
  return customers(join(dir, copies[0]));
}

// A database the way a crash leaves it: the last change is in the WAL only.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inkvoice-migration-backup-"));
  dbPath = join(dir, "invoice.db");
  process.env.DATABASE_PATH = dbPath;
  resetEnvCache();
  // Another test in this process may have turned the copies off.
  setMigrationBackupsEnabled(true);
  db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA wal_autocheckpoint = 0");
  dbStorage.run({ db }, () => runMigrations());
  for (const f of readdirSync(dir)) if (f.includes(".backup-")) rmSync(join(dir, f));
  db.exec("INSERT INTO customers (name) VALUES ('Early')");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  if (previousPath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = previousPath;
  resetEnvCache();
});

test("the copy before an update holds a change that is only in the WAL", () => {
  db.exec("INSERT INTO customers (name) VALUES ('Late')");
  const mainFile = join(dir, "main-file-only.db");
  copyFileSync(dbPath, mainFile);
  expect(customers(mainFile)).toEqual(["Early"]);

  expect(customersInCopy()).toEqual(["Early", "Late"]);
});

test("it does so while something else reads the database", () => {
  const reader = new Database(dbPath);
  try {
    reader.exec("BEGIN");
    reader.query("SELECT COUNT(*) FROM customers").get();
    db.exec("INSERT INTO customers (name) VALUES ('Late')");
    // The reader still needs the old pages, so the WAL can't be moved over.
    expect(db.query("PRAGMA wal_checkpoint(TRUNCATE)").get()).toMatchObject({ busy: 1 });

    expect(customersInCopy()).toEqual(["Early", "Late"]);
  } finally {
    reader.close();
  }
});
