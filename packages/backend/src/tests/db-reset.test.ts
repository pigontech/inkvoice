import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = join(import.meta.dir, "../../../..");
// Relative like the default, so it is another file from the main folder than
// from packages/backend, where the app runs.
const RELATIVE = "./data/test-db-reset/invoice.db";
const ofTheApp = resolve(ROOT, "packages/backend", RELATIVE);
const inTheMainFolder = resolve(ROOT, RELATIVE);

const clear = () => {
  for (const path of [ofTheApp, inTheMainFolder]) {
    rmSync(dirname(path), { recursive: true, force: true });
  }
};

beforeEach(clear);
afterEach(clear);

const reset = (...args: string[]) =>
  Bun.spawnSync([process.execPath, "run", "db:reset", ...args], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "development", DATABASE_PATH: RELATIVE },
  });

test("db:reset resets the database that the app opens, and names it", () => {
  for (const path of [ofTheApp, inTheMainFolder]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }

  const run = reset("--yes");

  expect(run.exitCode).toBe(0);
  expect(run.stdout.toString()).toContain(`Reset and reseeded ${ofTheApp}`);
  const db = new Database(ofTheApp, { readonly: true });
  const { invoices } = db.query("SELECT COUNT(*) AS invoices FROM invoices").get() as {
    invoices: number;
  };
  db.close();
  expect(invoices).toBeGreaterThan(0);
  expect(Bun.file(inTheMainFolder).size).toBe(0);
  expect(existsSync(`${inTheMainFolder}-wal`)).toBe(false);
}, 20_000);

test("db:reset without --yes and without a terminal says what is there and deletes nothing", () => {
  mkdirSync(dirname(ofTheApp), { recursive: true });
  const db = new Database(ofTheApp);
  db.exec(`CREATE TABLE invoices (id TEXT); INSERT INTO invoices VALUES ('a'), ('b');
           CREATE TABLE customers (id TEXT); INSERT INTO customers VALUES ('c');`);
  db.close();
  const before = readFileSync(ofTheApp);

  const run = reset();

  expect(run.exitCode).toBe(1);
  expect(run.stdout.toString()).toContain(`Database: ${ofTheApp}`);
  expect(run.stdout.toString()).toContain("Invoices in it: 2, customers: 1.");
  expect(readFileSync(ofTheApp).equals(before)).toBe(true);
}, 20_000);
