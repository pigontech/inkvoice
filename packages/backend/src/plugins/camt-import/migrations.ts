import type { PluginMigration } from "../registry";

// The files that were read, and their bookings. Whether a booking is on an
// invoice or an expense is asked of those and not kept here, so deleting the
// payment opens the booking again, whoever deletes it. `line_key` recognises a booking
// in the next file and stays when its texts are gone.
export const bankMigrations: PluginMigration[] = [
  {
    version: 1,
    name: "bank_files_and_transactions",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS bank_files (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          format TEXT NOT NULL,
          account TEXT,
          signature TEXT,
          layout TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_bank_files_signature
          ON bank_files(signature) WHERE signature IS NOT NULL;

        CREATE TABLE IF NOT EXISTS bank_transactions (
          id TEXT PRIMARY KEY,
          file_id TEXT REFERENCES bank_files(id) ON DELETE SET NULL,
          line_key TEXT NOT NULL UNIQUE,
          booked_on TEXT NOT NULL,
          amount REAL NOT NULL,
          currency TEXT NOT NULL,
          name TEXT,
          account TEXT,
          texts TEXT,
          payment_id TEXT,
          payment_group_id TEXT,
          expense_id TEXT,
          ignored INTEGER NOT NULL DEFAULT 0,
          done_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_bank_transactions_file ON bank_transactions(file_id);
        CREATE INDEX IF NOT EXISTS idx_bank_transactions_day ON bank_transactions(booked_on);
      `);
    },
  },
];
