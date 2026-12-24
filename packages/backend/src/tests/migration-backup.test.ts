import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbStorage } from "../database/connection";
import {
  LATEST_MIGRATION_VERSION,
  runMigrations,
  setMigrationBackupsEnabled,
} from "../database/migrations";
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

const start = () => dbStorage.run({ db }, () => runMigrations());
const copiesInFolder = () => readdirSync(dir).filter((f) => f.includes(".backup-"));

/** Makes the database one that the last versions have not updated yet. */
const takeBack = (count: number) =>
  db.run("DELETE FROM schema_migrations WHERE version > ?", [LATEST_MIGRATION_VERSION - count]);

/** Starts the app's migrations and returns what the copy they made holds. */
function customersInCopy(): string[] {
  start();
  const copies = copiesInFolder();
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
  start();
  expect(copiesInFolder()).toEqual([]);
  takeBack(1);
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

test("a start without an update makes no copy", () => {
  start();
  const copies = copiesInFolder();
  start();
  start();
  expect(copiesInFolder()).toEqual(copies);
});

test("an update that fails again and again keeps the copy from before it", () => {
  takeBack(2);
  db.exec(`CREATE TRIGGER no_update BEFORE INSERT ON schema_migrations
    WHEN NEW.version = ${LATEST_MIGRATION_VERSION} BEGIN SELECT RAISE(ABORT, 'no'); END`);
  const schemas = () => copiesInFolder().map((f) => f.replace(/^.*-schema-/, ""));
  const wanted = [LATEST_MIGRATION_VERSION - 2, LATEST_MIGRATION_VERSION - 1].map(String);

  for (let i = 0; i < 7; i++) expect(start).toThrow("no");
  expect(schemas().sort()).toEqual(wanted);

  // A copy of the same half updated database from the days before goes away too.
  const halfUpdated = copiesInFolder().find((f) => f.endsWith(wanted[1])) as string;
  for (const day of ["01", "02", "03", "04", "05"]) {
    const name = halfUpdated.replace(/backup-.{10}/, `backup-2026-01-${day}`);
    copyFileSync(join(dir, halfUpdated), join(dir, name));
  }
  expect(start).toThrow("no");
  expect(schemas().sort()).toEqual(wanted);
});

test("five copies are kept, whatever they are called", () => {
  for (let i = 0; i < 7; i++) copyFileSync(dbPath, `${dbPath}.backup-2026-01-0${i + 1}T10-00-00`);
  start();
  expect(copiesInFolder()).toHaveLength(5);
  expect(copiesInFolder().filter((f) => f.includes("-schema-"))).toHaveLength(1);
});
