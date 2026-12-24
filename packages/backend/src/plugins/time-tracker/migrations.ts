import type { PluginMigration } from "../registry";

/** SQL for the time linked to an invoice, or to a draft merged into it, over every level. */
const billedOn = (invoice: string) => `invoice_id IN (
  WITH RECURSIVE drafts(id) AS (
    SELECT ${invoice}
    UNION
    SELECT m.invoice_id FROM drafts
    JOIN invoice_groups g ON g.consolidated_invoice_id = drafts.id
    JOIN invoice_group_members m ON m.group_id = g.id
  ) SELECT id FROM drafts)`;

/**
 * SQL for whether the invoice a time entry is linked to, or one that was merged
 * from it, is out of the trash; the one with the id `except` doesn't count.
 */
const isOnAnInvoice = (except = "''") => `EXISTS (
  WITH RECURSIVE merged(id) AS (
    SELECT tt_time_entries.invoice_id
    UNION
    SELECT g.consolidated_invoice_id FROM merged
    JOIN invoice_group_members m ON m.invoice_id = merged.id
    JOIN invoice_groups g ON g.id = m.group_id
  ) SELECT 1 FROM merged JOIN invoices i ON i.id = merged.id
    WHERE i.deleted_at IS NULL AND i.id <> ${except})`;

// Time Tracker schema. Tracked in plugin_schema_migrations under
// plugin_id = "time-tracker", evolving independently of core migrations.
// Byte-identical to the version that shipped in Inkvoice Cloud so existing
// tenant databases continue without a data migration.
export const timeTrackerMigrations: PluginMigration[] = [
  {
    version: 1,
    name: "time_tracker_tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tt_projects (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
          default_rate REAL,
          billable INTEGER NOT NULL DEFAULT 1,
          color TEXT,
          is_archived INTEGER NOT NULL DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS tt_time_entries (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          project_id TEXT NOT NULL REFERENCES tt_projects(id) ON DELETE CASCADE,
          description TEXT,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          duration_seconds INTEGER,
          rate REAL,
          billable INTEGER NOT NULL DEFAULT 1,
          is_billed INTEGER NOT NULL DEFAULT 0,
          invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
          user_id TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_tt_entries_project ON tt_time_entries(project_id);
        CREATE INDEX IF NOT EXISTS idx_tt_entries_user ON tt_time_entries(user_id);
        CREATE INDEX IF NOT EXISTS idx_tt_entries_billed ON tt_time_entries(is_billed);
        CREATE INDEX IF NOT EXISTS idx_tt_projects_customer ON tt_projects(customer_id);
      `);
    },
  },
  {
    // Billed time follows its invoice. Trashing the invoice frees the time
    // (the link is kept, so restoring the invoice bills it again unless it
    // was billed elsewhere meanwhile), and purging it frees the time for good.
    // Triggers, so every path that deletes or restores an invoice is covered.
    version: 2,
    name: "release_time_when_invoice_deleted",
    up: (db) => {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS tt_invoice_trashed
        AFTER UPDATE OF deleted_at ON invoices
        WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        BEGIN
          UPDATE tt_time_entries SET is_billed = 0, updated_at = datetime('now')
           WHERE invoice_id = NEW.id AND is_billed = 1;
        END;

        CREATE TRIGGER IF NOT EXISTS tt_invoice_restored
        AFTER UPDATE OF deleted_at ON invoices
        WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
        BEGIN
          UPDATE tt_time_entries SET is_billed = 1, updated_at = datetime('now')
           WHERE invoice_id = NEW.id AND is_billed = 0;
        END;

        CREATE TRIGGER IF NOT EXISTS tt_invoice_purged
        BEFORE DELETE ON invoices
        BEGIN
          UPDATE tt_time_entries SET is_billed = 0, invoice_id = NULL, updated_at = datetime('now')
           WHERE invoice_id = OLD.id;
        END;

        -- Free time already stuck behind a trashed or purged invoice.
        UPDATE tt_time_entries SET is_billed = 0, updated_at = datetime('now')
         WHERE is_billed = 1
           AND (invoice_id IS NULL
                OR invoice_id IN (SELECT id FROM invoices WHERE deleted_at IS NOT NULL));
      `);
    },
  },
  {
    // Merging drafts puts them in the trash, and their time is billed on the
    // merged invoice then. It keeps its link to the draft, which may come back,
    // and is free only once neither of them is left. A draft deleted for good
    // hands its time over. The same for a merged draft that is merged again.
    version: 3,
    name: "keep_time_billed_on_merged_invoice",
    up: (db) => {
      db.exec(`
        DROP TRIGGER IF EXISTS tt_invoice_trashed;
        CREATE TRIGGER tt_invoice_trashed
        AFTER UPDATE OF deleted_at ON invoices
        WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        BEGIN
          UPDATE tt_time_entries SET is_billed = 0, updated_at = datetime('now')
           WHERE is_billed = 1 AND ${billedOn("NEW.id")} AND NOT ${isOnAnInvoice()};
        END;

        DROP TRIGGER IF EXISTS tt_invoice_restored;
        CREATE TRIGGER tt_invoice_restored
        AFTER UPDATE OF deleted_at ON invoices
        WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL
        BEGIN
          UPDATE tt_time_entries SET is_billed = 1, updated_at = datetime('now')
           WHERE is_billed = 0 AND ${billedOn("NEW.id")};
        END;

        DROP TRIGGER IF EXISTS tt_invoice_purged;
        CREATE TRIGGER tt_invoice_purged
        BEFORE DELETE ON invoices
        BEGIN
          UPDATE tt_time_entries SET is_billed = 0, updated_at = datetime('now')
           WHERE is_billed = 1 AND ${billedOn("OLD.id")} AND NOT ${isOnAnInvoice("OLD.id")};
          UPDATE tt_time_entries SET updated_at = datetime('now'), invoice_id = (
            SELECT i.id FROM invoice_group_members m
            JOIN invoice_groups g ON g.id = m.group_id
            JOIN invoices i ON i.id = g.consolidated_invoice_id
            WHERE m.invoice_id = OLD.id
            ORDER BY i.deleted_at IS NOT NULL, i.rowid DESC LIMIT 1)
           WHERE invoice_id = OLD.id;
        END;

        -- Time set free by deleting a draft that had been merged before this version.
        UPDATE tt_time_entries SET is_billed = 1, updated_at = datetime('now')
         WHERE is_billed = 0 AND ${isOnAnInvoice()};
      `);
    },
  },
  {
    // An entry typed in for a day, or imported from an app that keeps no
    // times, has a day and no start time. Its start is noon UTC, so that
    // everything that sorts and filters by it keeps working, and this column
    // says which day it belongs to in every time zone.
    version: 4,
    name: "entries_with_a_day_only",
    up: (db) => {
      const columns = db.query("PRAGMA table_info(tt_time_entries)").all() as { name: string }[];
      if (columns.some((column) => column.name === "entry_day")) return;
      db.exec("ALTER TABLE tt_time_entries ADD COLUMN entry_day TEXT");
    },
  },
  {
    // What an hour costs a customer, for their projects without a rate.
    version: 5,
    name: "customer_rates",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tt_customer_rates (
          customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
          rate REAL NOT NULL,
          updated_at TEXT DEFAULT (datetime('now'))
        );
      `);
    },
  },
];
