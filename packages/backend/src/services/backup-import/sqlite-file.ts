// Crater 6.0.6 cannot put a SQLite database into its backup as a dump (its
// backup config names only the mysql connection), but a files-only backup
// holds the database file itself. The importer reads that file the way
// SQLite advises for database files from an untrusted source: a private
// in-memory read-only copy, trusted_schema off, an integrity check first,
// and nothing but plain SELECTs on its tables. Nothing in the file is run
// against Inkvoice's own database.

import { Database } from "bun:sqlite";
import { type DumpTable, type ParsedDump, SqlDumpError, type SqlValue } from "./sql-dump";

const MAGIC = new TextEncoder().encode("SQLite format 3\0");

export function isSqliteFile(bytes: Uint8Array): boolean {
  return bytes.length >= 100 && MAGIC.every((b, i) => bytes[i] === b);
}

const quoteName = (name: string) => `"${name.replace(/"/g, '""')}"`;

function value(v: unknown): SqlValue {
  if (typeof v === "bigint") return Number(v);
  if (v === null || typeof v === "string" || typeof v === "number") return v;
  if (v instanceof Uint8Array) return v;
  return String(v);
}

/** The wanted tables of a SQLite database file, in the shape the dump parser gives. */
export function readSqliteFile(bytes: Uint8Array, wanted: (table: string) => boolean): ParsedDump {
  if (!isSqliteFile(bytes)) throw new SqlDumpError("Not a SQLite database file");
  let db: Database;
  try {
    db = Database.deserialize(bytes, true);
  } catch {
    throw new SqlDumpError("The SQLite database file could not be opened");
  }
  try {
    db.run("PRAGMA trusted_schema = OFF");
    db.run("PRAGMA cell_size_check = ON");
    const check = db.query("PRAGMA quick_check").values() as unknown[][];
    if (check.length !== 1 || check[0][0] !== "ok") {
      throw new SqlDumpError("The SQLite database file is damaged");
    }

    const names = (
      db.query("SELECT name FROM sqlite_master WHERE type = 'table'").values() as string[][]
    ).map((r) => String(r[0]));
    const migrations = names.find((n) => /migrations$/i.test(n));
    const prefix = migrations ? migrations.slice(0, -"migrations".length) : "";

    const tables = new Map<string, DumpTable>();
    const allTables = new Set<string>();
    for (const name of names) {
      if (prefix && !name.startsWith(prefix)) continue;
      const table = name.slice(prefix.length).toLowerCase();
      allTables.add(table);
      if (!wanted(table)) continue;
      const columns = (
        db.query(`PRAGMA table_info(${quoteName(name)})`).all() as { name: string }[]
      ).map((c) => c.name);
      const rows = (db.query(`SELECT * FROM ${quoteName(name)}`).values() as unknown[][]).map(
        (row) => row.map(value),
      );
      tables.set(table, { columns, rows });
    }
    return { dialect: "sqlite", tables, allTables, prefix };
  } catch (err) {
    if (err instanceof SqlDumpError) throw err;
    throw new SqlDumpError("The SQLite database file could not be read");
  } finally {
    db.close();
  }
}
