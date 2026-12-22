#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { existsSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { initDatabase } from "../packages/backend/src/database/connection";
import { runMigrations } from "../packages/backend/src/database/migrations";
import { seed, seedDemoData } from "../packages/backend/src/database/seed";
import "../packages/backend/src/plugins"; // registers official plugins so their migrations run
import { runPluginMigrations } from "../packages/backend/src/plugins/runner";
import { getEnv } from "../packages/backend/src/utils/env";

// A dev tool: the throwaway admin/changeme login and dev JWT key are fine here.
process.env.NODE_ENV ??= "development";

// Run it with `bun run db:reset`: that starts it in packages/backend with the
// .env files of the app, so this is the database the app opens.
const dbPath = resolve(getEnv().DATABASE_PATH);

function contents(): string {
  if (!existsSync(dbPath)) return "There is no such file yet.";
  try {
    const db = new Database(dbPath, { readonly: true });
    try {
      const { invoices, customers } = db
        .query(
          "SELECT (SELECT COUNT(*) FROM invoices) AS invoices, (SELECT COUNT(*) FROM customers) AS customers",
        )
        .get() as { invoices: number; customers: number };
      return `Invoices in it: ${invoices}, customers: ${customers}.`;
    } finally {
      db.close();
    }
  } catch (err) {
    return `What is in it can't be read: ${(err as Error).message}.`;
  }
}

// Without Docker this can be the database with somebody's real invoices.
if (!process.argv.includes("--yes")) {
  console.log(`Database: ${dbPath}\n${contents()}\nIt is deleted and made again with demo data.`);
  const answer = process.stdin.isTTY ? prompt('Type "yes" to go on:') : null;
  if (answer?.trim() !== "yes") {
    console.error("Nothing was deleted. To skip the question, pass --yes.");
    process.exit(1);
  }
}

for (const suffix of ["", "-shm", "-wal"]) {
  const f = dbPath + suffix;
  if (existsSync(f)) unlinkSync(f);
}

initDatabase();
runMigrations();
runPluginMigrations();
await seed();
seedDemoData();

console.log(`Reset and reseeded ${dbPath}`);

// Imported plugin modules can leave handles open; this is a one-shot script.
process.exit(0);
