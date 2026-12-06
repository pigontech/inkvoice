#!/usr/bin/env bun
import { existsSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { initDatabase } from "../packages/backend/src/database/connection";
import { runMigrations } from "../packages/backend/src/database/migrations";
import { seed, seedDemoData } from "../packages/backend/src/database/seed";
import "../packages/backend/src/plugins"; // registers official plugins so their migrations run
import { runPluginMigrations } from "../packages/backend/src/plugins/runner";

// A dev tool: the throwaway admin/changeme login and dev JWT key are fine here.
process.env.NODE_ENV ??= "development";

const dbPath = process.env.DATABASE_PATH ?? resolve(import.meta.dir, "..", "data", "invoice.db");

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
