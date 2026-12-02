import type { PluginMigration } from "../registry";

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
];
