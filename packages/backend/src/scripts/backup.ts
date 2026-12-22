/**
 * Writes a complete copy of the database to a new file while the app runs:
 *
 *   bun run packages/backend/src/scripts/backup.ts <target file>
 *
 * Copying invoice.db itself misses the newest changes, which SQLite keeps in
 * invoice.db-wal until it moves them over. VACUUM INTO reads both.
 *
 * It reads DATABASE_PATH on its own, not through getEnv(): that one refuses to
 * run without the secrets of the app, and a copy needs none of them.
 */
import { Database } from "bun:sqlite";
import { existsSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [targetArg] = process.argv.slice(2);
if (!targetArg) fail("Usage: bun run packages/backend/src/scripts/backup.ts <target file>");

const source = resolve(process.env.DATABASE_PATH || "./data/invoice.db");
const target = resolve(targetArg);
if (!existsSync(source)) {
  fail(`There is no database at ${source}. Set DATABASE_PATH to the one the app uses.`);
}
if (existsSync(target)) fail(`${target} already exists`);

// Only the owner of the copy reads it: it holds the password hashes and the
// links that open invoices.
process.umask(0o077);

try {
  const db = new Database(source, { readwrite: true, create: false });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
} catch (err) {
  // Half a copy must not pass for a backup.
  rmSync(target, { force: true });
  fail(`Backup to ${target} failed: ${(err as Error).message}`);
}

const megabytes = (statSync(target).size / 1024 / 1024).toFixed(1);
console.log(`Copied ${source} to ${target} (${megabytes} MB)`);
