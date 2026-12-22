import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "../scripts/backup.ts");
let dir: string;
let dbPath: string;
let live: Database;

function backup(args: string[], databasePath = dbPath) {
  const run = Bun.spawnSync([process.execPath, "run", SCRIPT, ...args], {
    cwd: dir,
    // Nothing else of the app's configuration: the copy needs only the path.
    env: { PATH: process.env.PATH ?? "", DATABASE_PATH: databasePath },
  });
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
}

function customers(path: string): string[] {
  const db = new Database(path);
  try {
    return (db.query("SELECT name FROM customers ORDER BY name").all() as { name: string }[]).map(
      (row) => row.name,
    );
  } finally {
    db.close();
  }
}

// The app has its database open in WAL mode all the time, as here.
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "inkvoice-backup-script-"));
  dbPath = join(dir, "it's live.db");
  live = new Database(dbPath);
  live.exec("PRAGMA journal_mode = WAL");
  live.exec("PRAGMA wal_autocheckpoint = 0");
  live.exec("CREATE TABLE customers (name TEXT)");
  live.exec("INSERT INTO customers VALUES ('Early')");
  live.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  live.exec("INSERT INTO customers VALUES ('Late')");
});

afterEach(() => {
  live.close();
  rmSync(dir, { recursive: true, force: true });
});

test("the copy holds a change that is only in the WAL so far", () => {
  const plainCopy = join(dir, "plain.db");
  copyFileSync(dbPath, plainCopy);
  expect(customers(plainCopy)).toEqual(["Early"]);

  const target = join(dir, "o'clock backup.db");
  const run = backup([target]);
  expect(run.err).toBe("");
  expect(run.code).toBe(0);
  expect(customers(target)).toEqual(["Early", "Late"]);

  // The app goes on with the same files.
  live.exec("INSERT INTO customers VALUES ('Later')");
  expect(customers(dbPath)).toEqual(["Early", "Late", "Later"]);
});

test("it says where the copy is and how large, and only its owner can read it", () => {
  live.exec("CREATE TABLE files (content BLOB)");
  live.exec("INSERT INTO files VALUES (randomblob(1572864))");
  const run = backup(["backup.db"]);
  const target = join(dir, "backup.db");
  expect(run.code).toBe(0);
  expect(run.out).toContain("backup.db");
  expect(run.out).toMatch(/\(1\.5 MB\)/);
  expect(run.out.trim().split("\n")).toHaveLength(1);
  expect(statSync(target).mode & 0o777).toBe(0o600);
});

test("it never overwrites a file", () => {
  const target = join(dir, "backup.db");
  writeFileSync(target, "yesterday's backup");
  const run = backup([target]);
  expect(run.code).toBe(1);
  expect(run.err).toContain("already exists");
  expect(readFileSync(target, "utf8")).toBe("yesterday's backup");
});

test("a wrong database path makes no file, neither the copy nor a database", () => {
  const before = readdirSync(dir).sort();
  const run = backup([join(dir, "backup.db")], join(dir, "nowhere.db"));
  expect(run.code).toBe(1);
  expect(run.err).toContain("nowhere.db");
  expect(readdirSync(dir).sort()).toEqual(before);
});

test("a copy that fails halfway does not stay", () => {
  live.exec("CREATE TABLE files (content BLOB)");
  live.exec("INSERT INTO files VALUES (randomblob(1048576))");
  live.exec("INSERT INTO files VALUES (randomblob(1048576))");
  live.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  live.close();
  const broken = readFileSync(dbPath);
  // Pages near the end, so the copy is well under way when it reads them.
  broken.fill(0xff, broken.length - 40_960);
  writeFileSync(dbPath, broken);

  const target = join(dir, "backup.db");
  const run = backup([target]);
  expect(run.code).toBe(1);
  expect(run.err).toContain("failed");
  expect(existsSync(target)).toBe(false);
});

test("without a file name it says how it is used", () => {
  const run = backup([]);
  expect(run.code).toBe(1);
  expect(run.err).toContain("Usage:");
});
