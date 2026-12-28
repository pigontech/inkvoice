import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import { getDb } from "./connection";

interface Migration {
  version: number;
  name: string;
  up: (db: Database) => void;
}

// Numbered migrations applied in order. Each runs inside a transaction; the
// schema_migrations row is inserted in the same transaction. Re-running the
// app is a no-op for already-applied versions.
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS customers (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          email TEXT,
          phone TEXT,
          address_line1 TEXT,
          address_line2 TEXT,
          city TEXT,
          state TEXT,
          postal_code TEXT,
          country TEXT,
          tax_id TEXT,
          notes TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS tax_definitions (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          rate REAL NOT NULL,
          description TEXT,
          is_default INTEGER DEFAULT 0,
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS products (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          description TEXT,
          sku TEXT,
          unit_price REAL NOT NULL DEFAULT 0,
          unit TEXT DEFAULT 'piece',
          category TEXT DEFAULT 'service',
          tax_id TEXT REFERENCES tax_definitions(id),
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS templates (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          description TEXT,
          html_content TEXT NOT NULL,
          css_content TEXT,
          type TEXT DEFAULT 'custom',
          is_default INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS invoices (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_number TEXT NOT NULL UNIQUE,
          customer_id TEXT NOT NULL REFERENCES customers(id),
          status TEXT DEFAULT 'draft',
          type TEXT DEFAULT 'invoice',
          issue_date TEXT NOT NULL,
          due_date TEXT,
          subtotal REAL DEFAULT 0,
          tax_total REAL DEFAULT 0,
          discount_type TEXT,
          discount_value REAL DEFAULT 0,
          discount_amount REAL DEFAULT 0,
          total REAL DEFAULT 0,
          amount_paid REAL DEFAULT 0,
          notes TEXT,
          payment_terms TEXT,
          currency TEXT DEFAULT 'USD',
          share_token TEXT UNIQUE,
          is_published INTEGER DEFAULT 0,
          template_id TEXT REFERENCES templates(id),
          reference_invoice_id TEXT REFERENCES invoices(id),
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          deleted_at TEXT DEFAULT NULL
        );

        CREATE TABLE IF NOT EXISTS invoice_items (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          product_id TEXT REFERENCES products(id),
          description TEXT NOT NULL,
          quantity REAL NOT NULL DEFAULT 1,
          unit_price REAL NOT NULL DEFAULT 0,
          unit TEXT DEFAULT 'piece',
          tax_id TEXT REFERENCES tax_definitions(id),
          tax_rate REAL DEFAULT 0,
          tax_amount REAL DEFAULT 0,
          line_total REAL DEFAULT 0,
          sort_order INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          username TEXT NOT NULL UNIQUE,
          email TEXT,
          display_name TEXT,
          password_hash TEXT NOT NULL,
          is_admin INTEGER DEFAULT 0,
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS user_permissions (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          resource TEXT NOT NULL,
          action TEXT NOT NULL,
          UNIQUE(user_id, resource, action)
        );

        CREATE TABLE IF NOT EXISTS recurring_invoices (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          customer_id TEXT NOT NULL REFERENCES customers(id),
          template_invoice_id TEXT NOT NULL REFERENCES invoices(id),
          frequency TEXT NOT NULL,
          interval_value INTEGER DEFAULT 1,
          next_run_date TEXT NOT NULL,
          end_date TEXT,
          status TEXT DEFAULT 'active',
          auto_send INTEGER DEFAULT 0,
          total_generated INTEGER DEFAULT 0,
          last_generated_at TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS payments (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id),
          amount REAL NOT NULL,
          payment_date TEXT NOT NULL,
          method TEXT DEFAULT 'bank_transfer',
          reference TEXT,
          notes TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS activity_log (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          user_id TEXT REFERENCES users(id),
          user_name TEXT,
          action TEXT NOT NULL,
          resource_type TEXT NOT NULL,
          resource_id TEXT,
          metadata TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS reminder_rules (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          days_offset INTEGER NOT NULL,
          type TEXT NOT NULL,
          email_subject TEXT NOT NULL,
          email_body TEXT NOT NULL,
          is_active INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS reminder_log (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id),
          rule_id TEXT NOT NULL REFERENCES reminder_rules(id),
          sent_at TEXT DEFAULT (datetime('now')),
          status TEXT DEFAULT 'sent',
          error_message TEXT,
          UNIQUE(invoice_id, rule_id)
        );

        CREATE TABLE IF NOT EXISTS quotes (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          quote_number TEXT NOT NULL UNIQUE,
          customer_id TEXT NOT NULL REFERENCES customers(id),
          status TEXT DEFAULT 'draft',
          issue_date TEXT NOT NULL,
          valid_until TEXT,
          subtotal REAL DEFAULT 0,
          tax_total REAL DEFAULT 0,
          discount_type TEXT,
          discount_value REAL DEFAULT 0,
          discount_amount REAL DEFAULT 0,
          total REAL DEFAULT 0,
          notes TEXT,
          currency TEXT DEFAULT 'USD',
          share_token TEXT UNIQUE,
          is_published INTEGER DEFAULT 0,
          converted_invoice_id TEXT REFERENCES invoices(id),
          template_id TEXT REFERENCES templates(id),
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          deleted_at TEXT DEFAULT NULL
        );

        CREATE TABLE IF NOT EXISTS quote_items (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          quote_id TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
          product_id TEXT REFERENCES products(id),
          description TEXT NOT NULL,
          quantity REAL NOT NULL DEFAULT 1,
          unit_price REAL NOT NULL DEFAULT 0,
          unit TEXT DEFAULT 'piece',
          tax_id TEXT REFERENCES tax_definitions(id),
          tax_rate REAL DEFAULT 0,
          tax_amount REAL DEFAULT 0,
          line_total REAL DEFAULT 0,
          sort_order INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS feedback (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          message TEXT NOT NULL,
          page_url TEXT,
          user_agent TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number);
        CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
        CREATE INDEX IF NOT EXISTS idx_invoices_share_token ON invoices(share_token);
        CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date);
        CREATE INDEX IF NOT EXISTS idx_invoices_type ON invoices(type);
        CREATE INDEX IF NOT EXISTS idx_invoices_reference ON invoices(reference_invoice_id);
        CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_invoice_items_product ON invoice_items(product_id);
        CREATE INDEX IF NOT EXISTS idx_products_active ON products(is_active);
        CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);
        CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
        CREATE INDEX IF NOT EXISTS idx_users_active ON users(is_active);
        CREATE INDEX IF NOT EXISTS idx_user_permissions_user ON user_permissions(user_id);
        CREATE INDEX IF NOT EXISTS idx_tax_definitions_active ON tax_definitions(is_active);
        CREATE INDEX IF NOT EXISTS idx_recurring_status ON recurring_invoices(status);
        CREATE INDEX IF NOT EXISTS idx_recurring_next_run ON recurring_invoices(next_run_date);
        CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
        CREATE INDEX IF NOT EXISTS idx_activity_log_created ON activity_log(created_at);
        CREATE INDEX IF NOT EXISTS idx_activity_log_resource ON activity_log(resource_type, resource_id);
        CREATE INDEX IF NOT EXISTS idx_activity_log_user ON activity_log(user_id);
        CREATE INDEX IF NOT EXISTS idx_reminder_log_invoice ON reminder_log(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_quotes_number ON quotes(quote_number);
        CREATE INDEX IF NOT EXISTS idx_quotes_customer ON quotes(customer_id);
        CREATE INDEX IF NOT EXISTS idx_quotes_status ON quotes(status);
        CREATE INDEX IF NOT EXISTS idx_quotes_share_token ON quotes(share_token);
        CREATE INDEX IF NOT EXISTS idx_quote_items_quote ON quote_items(quote_id);
        CREATE INDEX IF NOT EXISTS idx_quote_items_product ON quote_items(product_id);
        CREATE INDEX IF NOT EXISTS idx_feedback_user ON feedback(user_id);
        CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);
      `);
    },
  },
  {
    version: 2,
    name: "invoice_quote_locale",
    up: (db) => {
      addColumnIfMissing(db, "invoices", "locale", "TEXT");
      addColumnIfMissing(db, "quotes", "locale", "TEXT");
      addColumnIfMissing(db, "customers", "language", "TEXT");
    },
  },
  {
    version: 3,
    name: "tax_category_codes",
    up: (db) => {
      addColumnIfMissing(db, "tax_definitions", "category_code", "TEXT DEFAULT 'S'");
      addColumnIfMissing(db, "tax_definitions", "vendor_tax_id", "TEXT");
      db.exec(`
        CREATE TABLE IF NOT EXISTS invoice_taxes (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          tax_definition_id TEXT,
          tax_name TEXT NOT NULL,
          tax_rate REAL NOT NULL,
          category_code TEXT DEFAULT 'S',
          taxable_amount REAL NOT NULL DEFAULT 0,
          tax_amount REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_taxes_invoice ON invoice_taxes(invoice_id);

        CREATE TABLE IF NOT EXISTS invoice_item_taxes (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_item_id TEXT NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
          tax_definition_id TEXT,
          tax_name TEXT NOT NULL,
          tax_rate REAL NOT NULL,
          category_code TEXT DEFAULT 'S',
          taxable_amount REAL NOT NULL DEFAULT 0,
          tax_amount REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_item_taxes_item ON invoice_item_taxes(invoice_item_id);
      `);
    },
  },
  {
    version: 4,
    name: "prices_include_tax",
    up: (db) => {
      addColumnIfMissing(db, "invoices", "prices_include_tax", "INTEGER DEFAULT 0");
      addColumnIfMissing(db, "quotes", "prices_include_tax", "INTEGER DEFAULT 0");
    },
  },
  {
    version: 5,
    name: "product_categories_units",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS product_categories (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL UNIQUE,
          is_builtin INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS product_units (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL UNIQUE,
          symbol TEXT,
          is_builtin INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );
      `);
    },
  },
  {
    version: 6,
    name: "template_install_metadata",
    up: (db) => {
      const has = (col: string) =>
        (
          db
            .query(`SELECT COUNT(*) as cnt FROM pragma_table_info('templates') WHERE name = ?`)
            .get(col) as { cnt: number }
        ).cnt > 0;
      if (!has("source_url")) {
        db.exec("ALTER TABLE templates ADD COLUMN source_url TEXT");
        db.exec("ALTER TABLE templates ADD COLUMN manifest_url TEXT");
        db.exec("ALTER TABLE templates ADD COLUMN sha256_hash TEXT");
        db.exec("ALTER TABLE templates ADD COLUMN file_size INTEGER");
        db.exec("ALTER TABLE templates ADD COLUMN installed_at TEXT");
        db.exec("UPDATE templates SET type = 'local' WHERE type = 'custom'");
      }
    },
  },
  {
    version: 7,
    name: "customer_default_template",
    up: (db) => {
      addColumnIfMissing(db, "customers", "default_template_id", "TEXT REFERENCES templates(id)");
    },
  },
  {
    version: 8,
    name: "customer_portal",
    up: (db) => {
      addColumnIfMissing(db, "customers", "portal_enabled", "INTEGER DEFAULT 0");
      db.exec(`
        CREATE TABLE IF NOT EXISTS portal_tokens (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          customer_id TEXT NOT NULL UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
          token TEXT NOT NULL UNIQUE,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_portal_tokens_token ON portal_tokens(token);
        CREATE INDEX IF NOT EXISTS idx_portal_tokens_customer ON portal_tokens(customer_id);

        CREATE TABLE IF NOT EXISTS invoice_comments (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          author_type TEXT NOT NULL CHECK(author_type IN ('customer', 'staff')),
          author_name TEXT,
          body TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_comments_invoice ON invoice_comments(invoice_id);
      `);
    },
  },
  {
    version: 9,
    name: "outgoing_webhooks",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS outgoing_webhooks (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          url TEXT NOT NULL,
          events TEXT NOT NULL DEFAULT '[]',
          preset TEXT DEFAULT 'generic',
          is_active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS webhook_deliveries (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          webhook_id TEXT NOT NULL REFERENCES outgoing_webhooks(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          payload TEXT,
          status_code INTEGER,
          response_body TEXT,
          error_message TEXT,
          attempt_count INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id);
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_created ON webhook_deliveries(created_at);
      `);
    },
  },
  {
    version: 10,
    name: "search_fts",
    up: (db) => {
      const ftsExists = db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='search_index'")
        .get() as { name: string } | null;
      if (!ftsExists) {
        try {
          db.exec(`
            CREATE VIRTUAL TABLE search_index USING fts5(
              kind UNINDEXED,
              id UNINDEXED,
              body,
              tokenize = 'porter unicode61'
            );
          `);
        } catch (err) {
          logger.warn({ err }, "FTS5 unavailable — full-text search will be disabled");
          return;
        }
      }

      db.exec(`
        CREATE TRIGGER IF NOT EXISTS customers_fts_insert AFTER INSERT ON customers BEGIN
          INSERT INTO search_index(kind, id, body)
          VALUES ('customer', NEW.id, COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.email, '') || ' ' || COALESCE(NEW.notes, ''));
        END;
        CREATE TRIGGER IF NOT EXISTS customers_fts_delete AFTER DELETE ON customers BEGIN
          DELETE FROM search_index WHERE kind = 'customer' AND id = OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS customers_fts_update AFTER UPDATE ON customers BEGIN
          DELETE FROM search_index WHERE kind = 'customer' AND id = OLD.id;
          INSERT INTO search_index(kind, id, body)
          VALUES ('customer', NEW.id, COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.email, '') || ' ' || COALESCE(NEW.notes, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS products_fts_insert AFTER INSERT ON products BEGIN
          INSERT INTO search_index(kind, id, body)
          VALUES ('product', NEW.id, COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.sku, ''));
        END;
        CREATE TRIGGER IF NOT EXISTS products_fts_delete AFTER DELETE ON products BEGIN
          DELETE FROM search_index WHERE kind = 'product' AND id = OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS products_fts_update AFTER UPDATE ON products BEGIN
          DELETE FROM search_index WHERE kind = 'product' AND id = OLD.id;
          INSERT INTO search_index(kind, id, body)
          VALUES ('product', NEW.id, COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.sku, ''));
        END;

        CREATE TRIGGER IF NOT EXISTS invoices_fts_insert AFTER INSERT ON invoices BEGIN
          INSERT INTO search_index(kind, id, body)
          VALUES ('invoice', NEW.id, COALESCE(NEW.invoice_number, '') || ' ' || COALESCE(NEW.notes, '') || ' ' || COALESCE(NEW.payment_terms, ''));
        END;
        CREATE TRIGGER IF NOT EXISTS invoices_fts_delete AFTER DELETE ON invoices BEGIN
          DELETE FROM search_index WHERE kind = 'invoice' AND id = OLD.id;
        END;
        CREATE TRIGGER IF NOT EXISTS invoices_fts_update AFTER UPDATE ON invoices BEGIN
          DELETE FROM search_index WHERE kind = 'invoice' AND id = OLD.id;
          INSERT INTO search_index(kind, id, body)
          VALUES ('invoice', NEW.id, COALESCE(NEW.invoice_number, '') || ' ' || COALESCE(NEW.notes, '') || ' ' || COALESCE(NEW.payment_terms, ''));
        END;
      `);

      const ftsCount = db.query("SELECT COUNT(*) as c FROM search_index").get() as { c: number };
      if (ftsCount.c === 0) {
        db.transaction(() => {
          db.exec(`
            INSERT INTO search_index(kind, id, body)
              SELECT 'customer', id, COALESCE(name, '') || ' ' || COALESCE(email, '') || ' ' || COALESCE(notes, '')
              FROM customers;
            INSERT INTO search_index(kind, id, body)
              SELECT 'product', id, COALESCE(name, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(sku, '')
              FROM products;
            INSERT INTO search_index(kind, id, body)
              SELECT 'invoice', id, COALESCE(invoice_number, '') || ' ' || COALESCE(notes, '') || ' ' || COALESCE(payment_terms, '')
              FROM invoices WHERE deleted_at IS NULL;
          `);
        })();
      }
    },
  },
  {
    version: 11,
    name: "password_reset_tokens",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          expires_at TEXT NOT NULL,
          consumed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_password_reset_user ON password_reset_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_password_reset_expires ON password_reset_tokens(expires_at);
      `);
    },
  },
  {
    version: 12,
    name: "user_role",
    up: (db) => {
      // Default Viewer so accidental INSERTs without role specified are
      // restricted by default. Existing admins are upgraded to Owner below.
      addColumnIfMissing(db, "users", "role", "TEXT DEFAULT 'Viewer'");
      db.exec(`UPDATE users SET role = 'Owner' WHERE is_admin = 1`);
    },
  },
  {
    version: 13,
    name: "expenses",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS expenses (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          vendor TEXT,
          category TEXT,
          description TEXT,
          expense_date TEXT NOT NULL,
          amount REAL NOT NULL DEFAULT 0,
          tax_id TEXT REFERENCES tax_definitions(id),
          tax_rate REAL DEFAULT 0,
          tax_amount REAL DEFAULT 0,
          total REAL NOT NULL DEFAULT 0,
          currency TEXT DEFAULT 'USD',
          receipt_reference TEXT,
          customer_id TEXT REFERENCES customers(id),
          is_billable INTEGER DEFAULT 0,
          billed_invoice_id TEXT REFERENCES invoices(id),
          notes TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
        CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category);
        CREATE INDEX IF NOT EXISTS idx_expenses_customer ON expenses(customer_id);
        CREATE INDEX IF NOT EXISTS idx_expenses_billable ON expenses(is_billable);
      `);
    },
  },
  {
    version: 14,
    name: "multi_currency",
    up: (db) => {
      // exchange_rate = base-currency units per 1 unit of the row's own
      // currency, frozen at issue time. 1 means same-as-base (the default for
      // all existing rows, which is correct for single-currency users).
      addColumnIfMissing(db, "invoices", "exchange_rate", "REAL DEFAULT 1");
      addColumnIfMissing(db, "expenses", "exchange_rate", "REAL DEFAULT 1");
      // Per-customer default currency (null = fall back to business currency).
      addColumnIfMissing(db, "customers", "currency", "TEXT");
    },
  },
  {
    version: 15,
    name: "api_tokens",
    up: (db) => {
      // Long-lived bearer tokens for the public REST API (Zapier/Make and other
      // integrations). Only the SHA-256 hash of the token is stored; the plain
      // token is shown once at creation time. `scopes` is a JSON array of
      // "resource:action" strings (empty array = full access as the owner).
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_tokens (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          scopes TEXT NOT NULL DEFAULT '[]',
          last_used_at TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          revoked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
      `);
    },
  },
  {
    version: 16,
    name: "invoice_view_tracking",
    up: (db) => {
      // Stamped when a client opens the public share link. Kept separate from
      // updated_at so a view never re-sorts lists or trips updated_since polling.
      addColumnIfMissing(db, "invoices", "first_viewed_at", "TEXT");
      addColumnIfMissing(db, "invoices", "last_viewed_at", "TEXT");
    },
  },
  {
    version: 17,
    name: "portal_token_expiry",
    up: (db) => {
      // NULL = no expiry (self-hosted portal links stay permanent). Callers
      // that stamp a TTL at generation time get expired tokens rejected by
      // the public portal routes.
      addColumnIfMissing(db, "portal_tokens", "expires_at", "TEXT");
    },
  },
  {
    version: 18,
    name: "einvoice_germany",
    up: (db) => {
      // Per-customer e-invoice data (Germany: Leitweg-ID for B2G, receiver id
      // for PEPPOL/e-invoice addressing, per-customer format override).
      addColumnIfMissing(db, "customers", "einvoice_format", "TEXT");
      addColumnIfMissing(db, "customers", "leitweg_id", "TEXT");
      addColumnIfMissing(db, "customers", "einvoice_receiver_id", "TEXT");
      addColumnIfMissing(db, "customers", "einvoice_receiver_scheme", "TEXT");
      addColumnIfMissing(db, "customers", "tax_number", "TEXT");

      // Revision-safe outbox of emitted e-invoices. The XML is always stored
      // (that is the legal e-invoice); the PDF/A-3 hybrid is optional but kept
      // so archiving matches what was actually delivered.
      db.exec(`
        CREATE TABLE IF NOT EXISTS einvoice_documents (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          format TEXT NOT NULL,             -- zugferd | xrechnung-ubl | xrechnung-cii | peppol | pdf
          xml_content TEXT,
          pdf_content BLOB,
          hash TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_einvoice_documents_invoice ON einvoice_documents(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_einvoice_documents_created ON einvoice_documents(created_at);

        CREATE TABLE IF NOT EXISTS einvoice_inbox (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          document_number TEXT,
          issue_date TEXT,
          supplier_name TEXT,
          supplier_vat_id TEXT,
          total REAL,
          currency TEXT,
          file_name TEXT,
          content_type TEXT,
          raw_content BLOB NOT NULL,
          raw_hash TEXT NOT NULL,
          status TEXT DEFAULT 'inbox',      -- inbox | processed | archived
          customer_id TEXT REFERENCES customers(id),
          parse_status TEXT DEFAULT 'pending', -- pending | ok | error
          parse_error TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          processed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_einvoice_inbox_created ON einvoice_inbox(created_at);
        CREATE INDEX IF NOT EXISTS idx_einvoice_inbox_status ON einvoice_inbox(status);
      `);
    },
  },
  {
    version: 19,
    name: "late_fees",
    up: (db) => {
      // Tracks automatically-applied late payment fees. `late_fee_next_date`
      // gates a "monthly" frequency: a fee is re-applied only once that date is
      // reached while the invoice is still overdue. Flipping `late_fee_blocked`
      // to 1 stops re-application for the "once" frequency.
      addColumnIfMissing(db, "invoices", "late_fee_blocked", "INTEGER DEFAULT 0");
      addColumnIfMissing(db, "invoices", "late_fee_next_date", "TEXT");
    },
  },
  {
    version: 20,
    name: "quote_instalments",
    up: (db) => {
      // Records invoices generated from a quote split into instalments. One
      // row per instalment invoice; the quote itself is marked 'converted'.
      db.exec(`
        CREATE TABLE IF NOT EXISTS quote_instalments (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          quote_id TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
          invoice_id TEXT NOT NULL REFERENCES invoices(id),
          seq INTEGER NOT NULL,
          percent REAL NOT NULL,
          label TEXT NOT NULL,
          due_date TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_quote_instalments_quote ON quote_instalments(quote_id);
      `);
    },
  },
  {
    version: 21,
    name: "cash_discount",
    up: (db) => {
      // Optional early-payment (cash) discount offered on an invoice. When
      // `cash_discount_days > 0` the customer may pay a reduced amount if they
      // settle within that many days of the issue date. `cash_discount_applied`
      // tracks how much was actually given up so the invoice settles as paid.
      addColumnIfMissing(db, "invoices", "cash_discount_type", "TEXT");
      addColumnIfMissing(db, "invoices", "cash_discount_value", "REAL DEFAULT 0");
      addColumnIfMissing(db, "invoices", "cash_discount_days", "INTEGER DEFAULT 0");
      addColumnIfMissing(db, "invoices", "cash_discount_applied", "REAL DEFAULT 0");
    },
  },
  {
    version: 22,
    name: "tags",
    up: (db) => {
      // Free-form tags. `name` is unique (case-sensitive storage) so one row is
      // shared across every item using it. item_tags is a polymorphic join so
      // invoices and customers can each carry tags.
      db.exec(`
        CREATE TABLE IF NOT EXISTS tags (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL UNIQUE,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS item_tags (
          tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          item_id TEXT NOT NULL,
          item_type TEXT NOT NULL CHECK(item_type IN ('invoice', 'customer')),
          PRIMARY KEY (tag_id, item_id, item_type)
        );
        CREATE INDEX IF NOT EXISTS idx_item_tags_item ON item_tags(item_id, item_type);
        CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_id);
      `);
    },
  },
  {
    version: 23,
    name: "invoice_groups",
    up: (db) => {
      // One row per consolidated invoice. `consolidated_invoice_id` points at
      // the merged draft the group produces; members are the source drafts that
      // were merged. Deleting the consolidated invoice removes the whole group.
      db.exec(`
        CREATE TABLE IF NOT EXISTS invoice_groups (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          name TEXT NOT NULL,
          consolidated_invoice_id TEXT REFERENCES invoices(id) ON DELETE CASCADE,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_groups_consolidated
          ON invoice_groups(consolidated_invoice_id);

        CREATE TABLE IF NOT EXISTS invoice_group_members (
          group_id TEXT NOT NULL REFERENCES invoice_groups(id) ON DELETE CASCADE,
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          PRIMARY KEY (group_id, invoice_id)
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_group_members_invoice
          ON invoice_group_members(invoice_id);
      `);
    },
  },
  {
    version: 24,
    name: "peppol_transport",
    up: (db) => {
      // Outbound transmissions. One row per attempt-set (not per attempt); the
      // attempt log lives in einvoice_transmission_attempts so a retried send
      // keeps one stable identity and one idempotency key.
      db.exec(`
        CREATE TABLE IF NOT EXISTS einvoice_transmissions (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          einvoice_document_id TEXT NOT NULL REFERENCES einvoice_documents(id) ON DELETE CASCADE,
          transport_id TEXT NOT NULL,
          document_type TEXT NOT NULL,            -- invoice | credit-note
          sender_scheme TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          receiver_scheme TEXT NOT NULL,
          receiver_id TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',  -- queued|sending|sent|delivered|rejected|failed
          status_detail TEXT,
          provider_message_id TEXT,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT,                   -- NULL when terminal
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          sent_at TEXT,
          delivered_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_einvoice_tx_invoice ON einvoice_transmissions(invoice_id);
        CREATE INDEX IF NOT EXISTS idx_einvoice_tx_status ON einvoice_transmissions(status);
        CREATE INDEX IF NOT EXISTS idx_einvoice_tx_due ON einvoice_transmissions(next_attempt_at)
          WHERE next_attempt_at IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_einvoice_tx_provider_msg
          ON einvoice_transmissions(provider_message_id) WHERE provider_message_id IS NOT NULL;

        -- Per-attempt audit trail. Mirrors webhook_deliveries in spirit.
        CREATE TABLE IF NOT EXISTS einvoice_transmission_attempts (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          transmission_id TEXT NOT NULL REFERENCES einvoice_transmissions(id) ON DELETE CASCADE,
          attempt_number INTEGER NOT NULL,
          status_code INTEGER,
          error_message TEXT,
          response_body TEXT,                     -- truncated to 4000 chars
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_einvoice_tx_attempts_tx
          ON einvoice_transmission_attempts(transmission_id);

        -- Our own network identity and its registration lifecycle. One active
        -- row per (transport, role) in the single-company OSS app; the table
        -- keeps history.
        CREATE TABLE IF NOT EXISTS peppol_participants (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          transport_id TEXT NOT NULL,
          scheme TEXT NOT NULL,
          identifier TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'receiver',  -- receiver | sender
          status TEXT NOT NULL DEFAULT 'kyc_pending',
          status_detail TEXT,
          provider_ref TEXT,
          action_url TEXT,
          registered_at TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now'))
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_peppol_participants_identity
          ON peppol_participants(transport_id, scheme, identifier, role);

        -- Idempotency guard for inbound callbacks. Providers retry aggressively.
        CREATE TABLE IF NOT EXISTS einvoice_webhook_events (
          id TEXT PRIMARY KEY,                    -- provider event id
          transport_id TEXT NOT NULL,
          received_at TEXT DEFAULT (datetime('now'))
        );
      `);

      // einvoice_inbox: distinguish network arrivals from manual uploads.
      addColumnIfMissing(db, "einvoice_inbox", "source", "TEXT DEFAULT 'upload'");
      addColumnIfMissing(db, "einvoice_inbox", "transport_id", "TEXT");
      addColumnIfMissing(db, "einvoice_inbox", "provider_message_id", "TEXT");
      addColumnIfMissing(db, "einvoice_inbox", "sender_scheme", "TEXT");
      addColumnIfMissing(db, "einvoice_inbox", "sender_id", "TEXT");

      // customers: cache the last network lookup so the invoice form can warn
      // early.
      addColumnIfMissing(db, "customers", "peppol_checked_at", "TEXT");
      addColumnIfMissing(db, "customers", "peppol_reachable", "INTEGER");
    },
  },
  {
    version: 25,
    name: "einvoice_france",
    up: (db) => {
      // French e-invoicing (PDP/PA routing). SIREN is the 9-digit business id
      // used for the annuaire lookup; SIRET is the optional 14-digit
      // establishment id. france_checked_at/france_reachable cache the last
      // lookup so the customer form can warn early (mirrors peppol_*).
      addColumnIfMissing(db, "customers", "siren", "TEXT");
      addColumnIfMissing(db, "customers", "siret", "TEXT");
      addColumnIfMissing(db, "customers", "france_checked_at", "TEXT");
      addColumnIfMissing(db, "customers", "france_reachable", "INTEGER");
    },
  },
  {
    version: 26,
    name: "oidc_identity",
    up: (db) => {
      // SSO identity of a user. NULL on password-only accounts. The partial
      // unique index keeps at most one account per (issuer, subject) pair
      // while allowing unlimited NULLs (SQLite treats NULLs as distinct).
      addColumnIfMissing(db, "users", "oidc_issuer", "TEXT");
      addColumnIfMissing(db, "users", "oidc_subject", "TEXT");
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_oidc
          ON users(oidc_issuer, oidc_subject)
          WHERE oidc_issuer IS NOT NULL
      `);
    },
  },
  {
    version: 27,
    name: "recurring_auto_bill",
    up: (db) => {
      // Opt a recurring profile into charging the customer's saved card when
      // the profile fires. Default 0 keeps every existing profile on the
      // manual path.
      addColumnIfMissing(db, "recurring_invoices", "auto_bill", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 28,
    name: "customer_payment_methods",
    up: (db) => {
      // Saved cards for off-session billing. Stripe tokens and display
      // metadata only: no PAN, no CVV, nothing that could reconstruct a card.
      // consent_text stores the mandate copy shown at capture, verbatim, so a
      // disputed charge can be answered with what the customer actually agreed to.
      db.exec(`
        CREATE TABLE IF NOT EXISTS customer_payment_methods (
          id                  TEXT PRIMARY KEY,
          customer_id         TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          gateway             TEXT NOT NULL DEFAULT 'stripe',
          gateway_customer_id TEXT NOT NULL,
          gateway_method_id   TEXT NOT NULL,
          brand               TEXT,
          last4               TEXT,
          exp_month           INTEGER,
          exp_year            INTEGER,
          is_default          INTEGER NOT NULL DEFAULT 0,
          consent_text        TEXT,
          consent_at          TEXT,
          created_at          TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_cpm_gateway_method
          ON customer_payment_methods(gateway, gateway_method_id)
      `);
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_cpm_customer
          ON customer_payment_methods(customer_id)
      `);
    },
  },
  {
    version: 29,
    name: "auto_bill_attempts",
    up: (db) => {
      // Dunning log and audit trail. One row per charge attempt, terminal when
      // next_retry_at is NULL. The unique index on (invoice_id, attempt_no) is
      // half the double-charge guard; the Stripe idempotency key is the other half.
      db.exec(`
        CREATE TABLE IF NOT EXISTS auto_bill_attempts (
          id                TEXT PRIMARY KEY,
          invoice_id        TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          recurring_id      TEXT,
          payment_method_id TEXT,
          attempt_no        INTEGER NOT NULL,
          status            TEXT NOT NULL,
          gateway_reference TEXT,
          error_code        TEXT,
          error_message     TEXT,
          next_retry_at     TEXT,
          created_at        TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_aba_invoice_attempt
          ON auto_bill_attempts(invoice_id, attempt_no)
      `);
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_aba_retry
          ON auto_bill_attempts(next_retry_at) WHERE next_retry_at IS NOT NULL
      `);
    },
  },
  {
    version: 30,
    name: "payments_reference_dedupe",
    up: (db) => {
      // Promoted from the cloud overlay (tenant-migrations.ts) so both
      // deployments share one idempotency guarantee. An existing self-hosted
      // database may already hold duplicate (invoice_id, reference) pairs from
      // a retried webhook, so deduplicate before the unique index goes on.
      //
      // `reference` is free text on the manual payment endpoint, so a
      // duplicate pair here is not necessarily a duplicated webhook, it could
      // be two genuine partial payments a user tagged with the same note
      // (e.g. "wire"). We cannot tell those apart from the data alone, so we
      // still have to remove one to satisfy the unique index, but we read the
      // doomed rows before deleting them and log invoice_id, reference and
      // amount for every one, not just a count, so an operator can reconcile
      // by hand if a removed row turns out to have been real money.
      const doomed = db
        .query(
          `SELECT id, invoice_id, reference, amount FROM payments
           WHERE reference IS NOT NULL
             AND rowid NOT IN (
               SELECT MIN(rowid) FROM payments
               WHERE reference IS NOT NULL
               GROUP BY invoice_id, reference
             )`,
        )
        .all() as { id: string; invoice_id: string; reference: string; amount: number }[];

      const removed = db.run(`
        DELETE FROM payments
        WHERE reference IS NOT NULL
          AND rowid NOT IN (
            SELECT MIN(rowid) FROM payments
            WHERE reference IS NOT NULL
            GROUP BY invoice_id, reference
          )
      `);
      if (removed.changes > 0) {
        logger.warn(
          { removed: removed.changes },
          "Removed duplicate payment rows before adding the reference index",
        );
        logger.warn(
          {
            removedRows: doomed.map((row) => ({
              invoice_id: row.invoice_id,
              reference: row.reference,
              amount: row.amount,
            })),
          },
          "Duplicate payment rows removed by migration 30, reconcile manually if any were genuine partial payments",
        );
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS ux_payments_invoice_reference
          ON payments(invoice_id, reference) WHERE reference IS NOT NULL
      `);

      // The delete above can leave invoices.amount_paid and status
      // inconsistent with the payments rows that actually survived, recompute
      // both for every invoice that lost a row. This mirrors
      // payment.service.ts's recalculateInvoicePayments logic, written inline
      // in raw SQL because migrations must not import service code.
      const affectedInvoiceIds = [...new Set(doomed.map((row) => row.invoice_id))];
      for (const invoiceId of affectedInvoiceIds) {
        const totals = db
          .query(`SELECT COALESCE(SUM(amount), 0) as total_paid FROM payments WHERE invoice_id = ?`)
          .get(invoiceId) as { total_paid: number };
        const invoice = db
          .query(`SELECT total, status, cash_discount_applied FROM invoices WHERE id = ?`)
          .get(invoiceId) as {
          total: number;
          status: string;
          cash_discount_applied: number;
        } | null;
        if (!invoice) continue;

        const amountPaid = Math.round(totals.total_paid * 100) / 100;
        const discountApplied = Math.round((invoice.cash_discount_applied || 0) * 100) / 100;
        const settled = amountPaid + discountApplied;
        let newStatus = invoice.status;
        // Only auto-update status for non-draft, non-voided, non-complete
        // invoices, same guard recalculateInvoicePayments uses.
        if (!["draft", "voided", "complete"].includes(invoice.status)) {
          if (settled >= invoice.total) {
            newStatus = "paid";
          } else if (amountPaid > 0) {
            newStatus = "partially_paid";
          } else {
            newStatus = invoice.status === "overdue" ? "overdue" : "sent";
          }
        }

        db.run(`UPDATE invoices SET amount_paid = ?, status = ? WHERE id = ?`, [
          amountPaid,
          newStatus,
          invoiceId,
        ]);
      }
    },
  },
  {
    version: 31,
    name: "device_sessions",
    up: (db) => {
      // Sign-in sessions for the mobile app. The bearer token is an opaque
      // `ink_dev_` string; only its SHA-256 hash is stored. `expires_at`
      // slides forward on use (DEVICE_SESSION_IDLE_DAYS), and revocation is
      // immediate because every request looks the row up.
      db.exec(`
        CREATE TABLE IF NOT EXISTS device_sessions (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          token_prefix TEXT NOT NULL,
          name TEXT NOT NULL,
          platform TEXT NOT NULL,
          model TEXT,
          os_version TEXT,
          app_version TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          last_seen_at TEXT,
          last_seen_ip TEXT,
          expires_at TEXT NOT NULL,
          revoked_at TEXT,
          revoked_reason TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_device_sessions_user ON device_sessions(user_id);
      `);
    },
  },
  {
    version: 32,
    name: "expense_receipts",
    up: (db) => {
      // One uploaded receipt (photo or PDF) per expense. Stored in the
      // database like the e-invoice inbox's raw files, so a DB backup carries
      // it and there is no separate upload directory to mount.
      db.exec(`
        CREATE TABLE IF NOT EXISTS expense_receipts (
          expense_id TEXT PRIMARY KEY REFERENCES expenses(id) ON DELETE CASCADE,
          file_name TEXT NOT NULL,
          content_type TEXT NOT NULL,
          size INTEGER NOT NULL,
          content BLOB NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
      `);
    },
  },
  {
    version: 33,
    name: "builtin_template_versions",
    up: (db) => {
      // The SHA-256 of every HTML a boot has bundled for each built-in
      // template. A built-in whose HTML is one of these was never edited, so
      // the boot sync may move it to a newer bundled version (see seed.ts).
      db.exec(`
        CREATE TABLE IF NOT EXISTS builtin_template_versions (
          name TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (name, sha256)
        );
      `);
    },
  },
  {
    version: 34,
    name: "vat_category_reduced_rate",
    up: (db) => {
      // The German 7 % preset was seeded with VAT category "AA", which is not
      // in the EN 16931 code list, so e-invoices with it failed validation
      // (BR-CL-17/18). A reduced rate is standard rated ("S") at 7 %.
      db.run("UPDATE tax_definitions SET category_code = 'S' WHERE category_code = 'AA'");
    },
  },
  {
    version: 35,
    name: "invoice_service_date",
    up: (db) => {
      // The date of supply (Leistungsdatum, § 14 Abs. 4 Nr. 6 UStG), as ISO
      // dates: one date (EN 16931 BT-72) or a period (BG-14, BT-73/BT-74).
      addColumnIfMissing(db, "invoices", "service_date", "TEXT");
      addColumnIfMissing(db, "invoices", "service_period_start", "TEXT");
      addColumnIfMissing(db, "invoices", "service_period_end", "TEXT");
    },
  },
  {
    version: 36,
    name: "user_session_version",
    up: (db) => {
      // Signed into every session JWT (`sv`). Bumping it on a password
      // change, a reset or a sign-out ends the sessions signed before.
      addColumnIfMissing(db, "users", "session_version", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 37,
    name: "hash_password_reset_tokens",
    up: (db) => {
      // Reset links are now looked up by the SHA-256 of their token, so a copy
      // of the database no longer holds working links. Hash the rows already
      // there so an outstanding link keeps working until it expires.
      const rows = db.query("SELECT token FROM password_reset_tokens").all() as { token: string }[];
      const update = db.prepare("UPDATE password_reset_tokens SET token = ? WHERE token = ?");
      for (const { token } of rows) {
        update.run(createHash("sha256").update(token).digest("hex"), token);
      }
    },
  },
  {
    version: 38,
    name: "reminder_rule_view_condition",
    up: (db) => {
      // A reminder rule can target only invoices the client has not opened
      // yet, or only those they have opened (read receipts), so the wording
      // can match. 'any' keeps every existing rule as it was.
      addColumnIfMissing(db, "reminder_rules", "view_condition", "TEXT NOT NULL DEFAULT 'any'");
    },
  },
  {
    version: 39,
    name: "sepa_direct_debit",
    up: (db) => {
      // A saved method is a card or a SEPA Direct Debit mandate.
      addColumnIfMissing(
        db,
        "customer_payment_methods",
        "method_type",
        "TEXT NOT NULL DEFAULT 'card'",
      );
      // A bank debit takes days to settle. Until Stripe reports the outcome
      // the invoice shows the payment as processing, and is not paid yet.
      db.exec(`
        CREATE TABLE IF NOT EXISTS processing_payments (
          reference TEXT PRIMARY KEY,
          invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
          gateway TEXT NOT NULL,
          method_type TEXT NOT NULL,
          amount REAL NOT NULL,
          currency TEXT NOT NULL,
          source TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_processing_payments_invoice ON processing_payments(invoice_id);
      `);
    },
  },
  {
    version: 40,
    name: "quote_service_date_and_tags",
    up: (db) => {
      // Quotes take the options invoices have, so converting one carries them
      // over: the date of supply (see v35) and tags. prices_include_tax is
      // there since v4.
      addColumnIfMissing(db, "quotes", "service_date", "TEXT");
      addColumnIfMissing(db, "quotes", "service_period_start", "TEXT");
      addColumnIfMissing(db, "quotes", "service_period_end", "TEXT");
      // Tags may sit on quotes too. SQLite cannot change a CHECK constraint,
      // so item_tags is rebuilt with the wider one.
      db.exec(`
        CREATE TABLE item_tags_new (
          tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          item_id TEXT NOT NULL,
          item_type TEXT NOT NULL CHECK(item_type IN ('invoice', 'customer', 'quote')),
          PRIMARY KEY (tag_id, item_id, item_type)
        );
        INSERT INTO item_tags_new (tag_id, item_id, item_type)
          SELECT tag_id, item_id, item_type FROM item_tags;
        DROP TABLE item_tags;
        ALTER TABLE item_tags_new RENAME TO item_tags;
        CREATE INDEX IF NOT EXISTS idx_item_tags_item ON item_tags(item_id, item_type);
        CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag_id);
      `);
    },
  },
  {
    version: 41,
    name: "default_tax_from_rate",
    up: (db) => {
      // The default tax was two things: a typed rate in settings
      // (default_tax_rate, read only by the mobile app) and the tax definition
      // marked is_default (used by the web forms). The marked definition is
      // now the only one, and the settings API repeats its rate. Where none
      // is marked, mark the first active one with the typed rate, so neither
      // app loses its default.
      if (db.query("SELECT 1 FROM tax_definitions WHERE is_default = 1").get()) return;
      const row = db.query("SELECT value FROM settings WHERE key = 'default_tax_rate'").get() as {
        value: string;
      } | null;
      const rate = Number(row?.value);
      if (!row || !Number.isFinite(rate) || rate <= 0) return;
      db.run(
        `UPDATE tax_definitions SET is_default = 1 WHERE id = (
           SELECT id FROM tax_definitions WHERE rate = ? AND is_active = 1 ORDER BY name LIMIT 1
         )`,
        [rate],
      );
    },
  },
  {
    version: 42,
    name: "date_format_settings_tokens",
    up: (db) => {
      // Onboarding saved date formats with lowercase tokens (dd/MM/yyyy),
      // which the Settings list doesn't offer, so Settings showed YYYY-MM-DD
      // while documents printed 31/12/2026. Store them the way Settings does.
      db.run(
        `UPDATE settings SET value = REPLACE(REPLACE(value, 'dd', 'DD'), 'yyyy', 'YYYY')
         WHERE key = 'date_format'
           AND value IN ('dd.MM.yyyy', 'dd/MM/yyyy', 'dd-MM-yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd')`,
      );
    },
  },
  {
    version: 43,
    name: "customer_contact_person",
    up: (db) => {
      // Who to address at a customer that is a company. The name stays the
      // company's; this prints under it on invoices and quotes.
      addColumnIfMissing(db, "customers", "contact_person", "TEXT");
    },
  },
  {
    version: 44,
    name: "combined_taxes",
    up: (db) => {
      // A tax definition can combine others, such as Quebec's GST and QST: its
      // rate is their sum, each part is worked out on the line amount and
      // shown as its own tax row. A line with a combined tax keeps a copy of
      // its parts, as tax_rate keeps the rate, so a later edit of the tax
      // doesn't change issued documents. Lines with one tax get no rows here.
      db.exec(`
        CREATE TABLE IF NOT EXISTS tax_group_components (
          group_id TEXT NOT NULL REFERENCES tax_definitions(id) ON DELETE CASCADE,
          component_id TEXT NOT NULL REFERENCES tax_definitions(id),
          sort_order INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (group_id, component_id)
        );
        CREATE INDEX IF NOT EXISTS idx_tax_group_components_component
          ON tax_group_components(component_id);

        CREATE TABLE IF NOT EXISTS invoice_item_taxes (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          invoice_item_id TEXT NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
          tax_definition_id TEXT,
          tax_name TEXT NOT NULL,
          tax_rate REAL NOT NULL,
          category_code TEXT DEFAULT 'S',
          taxable_amount REAL NOT NULL DEFAULT 0,
          tax_amount REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_invoice_item_taxes_item ON invoice_item_taxes(invoice_item_id);

        CREATE TABLE IF NOT EXISTS quote_item_taxes (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          quote_item_id TEXT NOT NULL REFERENCES quote_items(id) ON DELETE CASCADE,
          tax_definition_id TEXT,
          tax_name TEXT NOT NULL,
          tax_rate REAL NOT NULL,
          category_code TEXT DEFAULT 'S',
          taxable_amount REAL NOT NULL DEFAULT 0,
          tax_amount REAL NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_quote_item_taxes_item ON quote_item_taxes(quote_item_id);
      `);
      // invoice_item_taxes has existed unused since version 3.
      addColumnIfMissing(db, "invoice_item_taxes", "sort_order", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 45,
    name: "quarterly_schedules_to_monthly",
    up: (db) => {
      // The sample data had a schedule with the frequency "quarterly", which
      // the scheduler doesn't know: its next run never moved, so once it was
      // due, every pass made one more invoice.
      db.run(
        `UPDATE recurring_invoices SET frequency = 'monthly', interval_value = interval_value * 3
         WHERE frequency = 'quarterly'`,
      );
    },
  },
  {
    version: 46,
    name: "invoice_recipients",
    up: (db) => {
      // A customer's other addresses (its departments), and the ones an invoice
      // goes to. Both are lists with commas between the addresses. An invoice
      // without a list goes to the customer's main address.
      addColumnIfMissing(db, "customers", "extra_emails", "TEXT");
      addColumnIfMissing(db, "invoices", "email_to", "TEXT");
    },
  },
  {
    version: 47,
    name: "automatic_statements",
    up: (db) => {
      // Statements that go out on a schedule: a customer can be left out of it,
      // and every statement sent, by the schedule or by hand, leaves a row. The
      // schedule writes its row before it sends, and the unique index gives a
      // customer one per period, so a second run finds it and sends nothing.
      addColumnIfMissing(db, "customers", "statement_auto", "INTEGER NOT NULL DEFAULT 1");
      // Which of the customer's addresses statements go to, as a list like
      // invoices.email_to; NULL means the main one.
      addColumnIfMissing(db, "customers", "statement_to", "TEXT");
      db.exec(`
        CREATE TABLE IF NOT EXISTS statement_log (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK(kind IN ('auto', 'manual')),
          period_from TEXT NOT NULL,
          period_to TEXT NOT NULL,
          sent_to TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('sending', 'sent', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 1,
          error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          sent_at TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_statement_log_auto
          ON statement_log(customer_id, period_from, period_to) WHERE kind = 'auto';
        CREATE INDEX IF NOT EXISTS idx_statement_log_customer
          ON statement_log(customer_id, period_from, period_to);
      `);
    },
  },
  {
    version: 48,
    name: "payment_confirmations",
    up: (db) => {
      // The email that tells a customer a payment arrived. Its row is written
      // before the email goes out, and a payment has one, so the same payment
      // reported twice never sends two. created_at is when the latest try began.
      db.exec(`
        CREATE TABLE IF NOT EXISTS payment_confirmations (
          payment_id TEXT PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('sending', 'sent', 'failed')),
          sent_to TEXT,
          error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          sent_at TEXT
        );
      `);
      // When a charge that was left processing went through, such as a SEPA
      // debit. NULL for one that succeeded at once.
      addColumnIfMissing(db, "auto_bill_attempts", "settled_at", "TEXT");
    },
  },
  {
    version: 49,
    name: "quote_reminders",
    up: (db) => {
      // When a quote last went to the customer, and the To and CC addresses of
      // that email; NULL addresses mean it was marked as sent without one.
      // Until now only the activity log knew when, so open quotes get it from there.
      addColumnIfMissing(db, "quotes", "sent_at", "TEXT");
      addColumnIfMissing(db, "quotes", "sent_to", "TEXT");
      db.exec(`
        UPDATE quotes SET sent_at = (
          SELECT MAX(a.created_at) FROM activity_log a
          WHERE a.resource_type = 'quote' AND a.action = 'sent' AND a.resource_id = quotes.id)
        WHERE status = 'sent' AND sent_at IS NULL;
      `);
      // A rule reminds about invoices or about quotes. Quote reminders have
      // their own log, because reminder_log points at invoices. Its row is
      // written before the email goes out, and for_date is the day the rule
      // counts from: a quote sent again on another day can be followed up again.
      addColumnIfMissing(db, "reminder_rules", "target", "TEXT NOT NULL DEFAULT 'invoice'");
      db.exec(`
        CREATE TABLE IF NOT EXISTS quote_reminder_log (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          quote_id TEXT NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
          rule_id TEXT NOT NULL REFERENCES reminder_rules(id) ON DELETE CASCADE,
          for_date TEXT NOT NULL,
          sent_to TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('sending', 'sent', 'failed')),
          attempts INTEGER NOT NULL DEFAULT 1,
          error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          sent_at TEXT,
          UNIQUE(quote_id, rule_id, for_date)
        );
      `);
    },
  },
  {
    version: 50,
    name: "write_offs_and_disputes",
    up: (db) => {
      // What the business gave up on: "small_difference" settles the invoice,
      // "bad_debt" is still owed. The amount is in the invoice's currency, and
      // the server works it out.
      addColumnIfMissing(db, "invoices", "write_off_kind", "TEXT");
      addColumnIfMissing(db, "invoices", "written_off_at", "TEXT");
      addColumnIfMissing(db, "invoices", "written_off_amount", "REAL NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "invoices", "write_off_note", "TEXT");
      // Since when the customer contests the invoice, NULL when they don't.
      addColumnIfMissing(db, "invoices", "disputed_at", "TEXT");
      addColumnIfMissing(db, "invoices", "dispute_note", "TEXT");
    },
  },
  {
    version: 51,
    name: "invoice_files",
    up: (db) => {
      // The files of an invoice, in the database like the expense receipts.
      // The same bytes are stored once however many invoices carry them, as
      // the invoices of a recurring one do; the last row using them takes
      // them along (services/invoice-attachment.service.ts).
      db.exec(`
        CREATE TABLE IF NOT EXISTS stored_files (
          sha256 TEXT PRIMARY KEY,
          content_type TEXT NOT NULL,
          size INTEGER NOT NULL,
          content BLOB NOT NULL
        );
        CREATE TABLE IF NOT EXISTS document_attachments (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          document_type TEXT NOT NULL,
          document_id TEXT NOT NULL,
          file_sha256 TEXT NOT NULL REFERENCES stored_files(sha256),
          file_name TEXT NOT NULL,
          for_customer INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_document_attachments_document
          ON document_attachments(document_type, document_id);
        CREATE INDEX IF NOT EXISTS idx_document_attachments_file
          ON document_attachments(file_sha256);
      `);
    },
  },
  {
    version: 52,
    name: "two_factor",
    up: (db) => {
      // Codes from an authenticator app (services/two-factor.service.ts). The
      // app's key is encrypted; recovery codes and challenges are kept as
      // their SHA-256. enabled_at is null until the first code was confirmed.
      db.exec(`
        CREATE TABLE IF NOT EXISTS user_two_factor (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          secret TEXT NOT NULL,
          enabled_at TEXT,
          last_used_step INTEGER,
          failed_count INTEGER NOT NULL DEFAULT 0,
          lock_count INTEGER NOT NULL DEFAULT 0,
          locked_until TEXT,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS user_recovery_codes (
          id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          code_hash TEXT NOT NULL,
          used_at TEXT,
          created_at TEXT DEFAULT (datetime('now')),
          UNIQUE(user_id, code_hash)
        );
        CREATE TABLE IF NOT EXISTS login_challenges (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          session_version INTEGER NOT NULL,
          failed_count INTEGER NOT NULL DEFAULT 0,
          expires_at TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now'))
        );
      `);
    },
  },
  {
    version: 53,
    name: "search_index_only_on_text_changes",
    up: (db) => {
      // Finding a row's old entry reads the whole search index, and every
      // payment, status change and view of an invoice did that. Now only a
      // change to the text that is searched does.
      if (!tableExists(db, "search_index")) return;
      const texts = {
        customer: ["name", "email", "notes"],
        product: ["name", "description", "sku"],
        invoice: ["invoice_number", "notes", "payment_terms"],
      };
      for (const [kind, columns] of Object.entries(texts)) {
        const body = columns.map((column) => `COALESCE(NEW.${column}, '')`).join(" || ' ' || ");
        db.exec(`
          DROP TRIGGER IF EXISTS ${kind}s_fts_update;
          CREATE TRIGGER ${kind}s_fts_update AFTER UPDATE OF ${columns.join(", ")} ON ${kind}s BEGIN
            DELETE FROM search_index WHERE kind = '${kind}' AND id = OLD.id;
            INSERT INTO search_index(kind, id, body) VALUES ('${kind}', NEW.id, ${body});
          END;
        `);
      }
    },
  },
  {
    version: 54,
    name: "credit_note_refunds",
    up: (db) => {
      // What went back to the customer for a credit note, in its currency, and
      // on which day. Marking one as paid kept neither until now.
      addColumnIfMissing(db, "invoices", "refunded_amount", "REAL NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "invoices", "refunded_on", "TEXT");

      // So the paid ones get what the customer had too much when they were marked
      // as paid: what their invoice did not need, as far as other credit notes
      // did not pay it back. Money and credit notes that came in later are still
      // the customer's credit, and what was used on another invoice later did not
      // go back. The day is that of a payment on the credit note, or the one it
      // was marked as paid on.
      const notes = db
        .query(
          `SELECT *, MAX(issue_date, COALESCE(paid_on, date(moment))) AS day FROM (
             SELECT n.id, n.customer_id, n.reference_invoice_id AS invoice_id, -n.total AS total,
                    COALESCE(NULLIF(n.exchange_rate, 0), 1) AS rate, n.issue_date, n.rowid AS position,
                    (SELECT MAX(date(p.payment_date)) FROM payments p WHERE p.invoice_id = n.id) AS paid_on,
                    MAX(datetime(n.created_at), datetime(COALESCE(
                      (SELECT MAX(a.created_at) FROM activity_log a
                       WHERE a.resource_type = 'invoice' AND a.action = 'paid' AND a.resource_id = n.id),
                      (SELECT MAX(p.created_at) FROM payments p WHERE p.invoice_id = n.id),
                      n.updated_at))) AS moment
             FROM invoices n
             WHERE n.type = 'credit_note' AND n.status IN ('paid', 'complete')
               AND n.deleted_at IS NULL)
           ORDER BY moment, issue_date, position`,
        )
        .all() as {
        id: string;
        customer_id: string;
        invoice_id: string | null;
        total: number;
        rate: number;
        moment: string;
        day: string;
      }[];
      const save = db.query(
        "UPDATE invoices SET refunded_amount = ?, refunded_on = ? WHERE id = ?",
      );
      for (const [customerId, itsNotes] of Map.groupBy(notes, (note) => note.customer_id)) {
        // A voided document counts until it was voided, which is not always in the log.
        const documents = db
          .query(
            `SELECT i.id, i.type, i.reference_invoice_id AS invoice_id, i.total,
                    COALESCE(NULLIF(i.exchange_rate, 0), 1) AS rate,
                    COALESCE(i.cash_discount_applied, 0) AS discount,
                    datetime(i.created_at) AS since, datetime(i.deleted_at) AS deleted,
                    IIF(i.status = 'voided', datetime(COALESCE(
                      (SELECT MAX(a.created_at) FROM activity_log a
                       WHERE a.resource_type = 'invoice' AND a.action = 'voided' AND a.resource_id = i.id),
                      i.updated_at)), NULL) AS voided
             FROM invoices i WHERE i.customer_id = ? AND i.status != 'draft'`,
          )
          .all(customerId) as {
          id: string;
          type: string | null;
          invoice_id: string | null;
          total: number;
          rate: number;
          discount: number;
          since: string | null;
          deleted: string | null;
          voided: string | null;
        }[];
        const payments = db
          .query(
            `SELECT p.invoice_id, p.amount, p.method IS 'credit' AS by_credit, datetime(p.created_at) AS since
             FROM payments p JOIN invoices i ON i.id = p.invoice_id
             WHERE i.customer_id = ? AND i.type IS NOT 'credit_note'
             ORDER BY p.payment_date, p.rowid`,
          )
          .all(customerId) as {
          invoice_id: string;
          amount: number;
          by_credit: number;
          since: string | null;
        }[];
        const until = (at: string | null, moment: string) => at !== null && at <= moment;

        /** What each invoice had too much at a moment, all credit there was, and what was used of it. */
        const at = (moment: string) => {
          const there = documents.filter(
            (doc) =>
              (doc.since === null || until(doc.since, moment)) &&
              !until(doc.deleted, moment) &&
              !until(doc.voided, moment),
          );
          const invoices = new Map(
            there
              .filter((doc) => doc.type !== "credit_note")
              .map((doc) => [doc.id, { ...doc, paid: 0, credited: 0, discounted: false }]),
          );
          let credit = 0;
          let used = 0;
          for (const doc of there) {
            if (doc.type !== "credit_note") continue;
            const invoice = invoices.get(doc.invoice_id ?? "");
            if (invoice) invoice.credited -= doc.total;
            else credit -= doc.total * doc.rate;
          }
          for (const payment of payments) {
            const invoice = invoices.get(payment.invoice_id);
            if (!invoice) continue;
            // The early-payment discount came with the latest payment.
            invoice.discounted = payment.since === null || until(payment.since, moment);
            if (!invoice.discounted) continue;
            invoice.paid += payment.amount;
            if (payment.by_credit) used += payment.amount * invoice.rate;
          }
          const tooMuch = new Map<string, number>();
          for (const { id, total, rate, paid, credited, ...invoice } of invoices.values()) {
            const discount = invoice.discounted ? invoice.discount : 0;
            // What the credit notes take back of a discount is no credit.
            const takenBack = Math.max(0, Math.min(discount, discount + credited - total));
            const more = paid + credited + discount - takenBack - total;
            tooMuch.set(id, more);
            credit += Math.max(0, more) * rate;
          }
          return { tooMuch, credit, used };
        };

        const now = at("9999");
        /** What the credit notes before paid back, by their invoice and in all, the latter in the base currency. */
        const wentBack = new Map<string, number>();
        let allWentBack = 0;
        for (const { id, invoice_id, total, rate, moment, day } of itsNotes) {
          const then = at(moment);
          // Credit used later is what came in later first.
          const usedLater = now.used - then.used - Math.max(0, now.credit - then.credit);
          const free = then.credit - then.used - Math.max(0, usedLater) - allWentBack;
          const ofInvoice = invoice_id ? then.tooMuch.get(invoice_id) : undefined;
          const before = (invoice_id && wentBack.get(invoice_id)) || 0;
          const tooMuch = ofInvoice === undefined ? total : ofInvoice - before;
          const amount = Math.round(Math.min(total, tooMuch, free / rate) * 100) / 100;
          if (!(amount > 0)) continue;
          save.run(amount, day, id);
          if (invoice_id) wentBack.set(invoice_id, before + amount);
          allWentBack += amount * rate;
        }
      }
    },
  },
  {
    version: 55,
    name: "user_language",
    up: (db) => {
      // The language a user picked for the app, so it follows them to another
      // browser or device. NULL until they pick one.
      addColumnIfMissing(db, "users", "language", "TEXT");
    },
  },
  {
    version: 56,
    name: "customer_invoice_number_start",
    up: (db) => {
      // Where a customer's own invoice sequence goes on, stored as the number
      // it makes, like the invoice_number_start setting. Only for a pattern
      // with {CUSTOMER} before {SEQ}.
      addColumnIfMissing(db, "customers", "invoice_number_start", "TEXT");
    },
  },
  {
    version: 57,
    name: "late_fee_lines",
    up: (db) => {
      // Marks the lines that late fees added, so a copy of the invoice leaves
      // them out. Until now only their text told them apart, and the activity
      // log has an entry for every invoice that got one.
      addColumnIfMissing(db, "invoice_items", "is_late_fee", "INTEGER NOT NULL DEFAULT 0");
      db.exec(`
        UPDATE invoice_items SET is_late_fee = 1
        WHERE product_id IS NULL AND tax_id IS NULL
          AND description IN ('Late payment fee', 'Gecikme ücreti', 'Recargo por demora',
                              'Verzugsgebühr', 'Pénalité de retard')
          AND invoice_id IN (
            SELECT resource_id FROM activity_log
            WHERE resource_type = 'invoice' AND action = 'late_fee');
      `);
    },
  },
  {
    version: 58,
    name: "invoice_tax_rounding",
    up: (db) => {
      // How the invoice's tax was rounded: 'line' for every invoice from before
      // this column, 'rate' for new ones (see TaxRounding). A credit note
      // follows its invoice, so it reverses exactly what was charged.
      addColumnIfMissing(db, "invoices", "tax_rounding", "TEXT NOT NULL DEFAULT 'line'");
    },
  },
  {
    version: 59,
    name: "language_of_issued_documents",
    up: (db) => {
      // The language a document went out in, so it stays the same when the
      // customer's or the workspace's changes later. NULL until then. 'none'
      // is for what went out before documents had a language: it keeps the
      // words of its template (see documentLocale). issued_locale_is_region is
      // 1 when it was the workspace's, because neither the document nor the
      // customer had one: a template can have its own language for those.
      for (const table of ["invoices", "quotes"]) {
        addColumnIfMissing(db, table, "issued_locale", "TEXT");
        addColumnIfMissing(db, table, "issued_locale_is_region", "INTEGER NOT NULL DEFAULT 0");
      }
      db.exec(`
        UPDATE invoices SET issued_locale = 'none' WHERE status <> 'draft' AND issued_locale IS NULL;
        UPDATE quotes SET issued_locale = 'none'
        WHERE (status <> 'draft' OR is_published = 1) AND issued_locale IS NULL;
      `);

      // Triggers, because documents go out in many places: sending, marking,
      // publishing, an answered quote, every import.
      const issued = {
        invoices: { when: "NEW.status <> 'draft'", columns: "status" },
        quotes: {
          when: "(NEW.status <> 'draft' OR NEW.is_published = 1)",
          columns: "status, is_published, issued_locale",
        },
      };
      for (const [table, { when, columns }] of Object.entries(issued)) {
        for (const [name, event] of [
          ["insert", "INSERT"],
          ["update", `UPDATE OF ${columns}`],
        ]) {
          db.exec(`
            CREATE TRIGGER IF NOT EXISTS ${table}_issued_locale_${name} AFTER ${event} ON ${table}
            WHEN NEW.issued_locale IS NULL AND ${when} BEGIN
              UPDATE ${table} SET issued_locale = COALESCE(
                NULLIF(NEW.locale, ''),
                (SELECT NULLIF(language, '') FROM customers WHERE id = NEW.customer_id),
                (SELECT NULLIF(value, '') FROM settings WHERE key = 'locale'),
                'en-US'
              ),
              issued_locale_is_region = COALESCE(NEW.locale, '') = '' AND NOT EXISTS (
                SELECT 1 FROM customers WHERE id = NEW.customer_id AND language <> ''
              ) WHERE id = NEW.id;
            END;
          `);
        }
      }
    },
  },
  {
    version: 60,
    name: "recurring_copies_cash_discount",
    up: (db) => {
      // Until now a schedule left out the early-payment discount of the invoice
      // it repeats. One from before stays that way until someone saves it, so
      // no customer is offered a discount nobody decided on. New and saved
      // ones have 1.
      addColumnIfMissing(
        db,
        "recurring_invoices",
        "copies_cash_discount",
        "INTEGER NOT NULL DEFAULT 0",
      );
    },
  },
  {
    version: 61,
    name: "early_payment_discount_offer",
    up: (db) => {
      // The early-payment discount an invoice offers its customer, stored when
      // it is issued (see discount-offer.ts): the last day, and what is open
      // with and without it. NULL for no offer, which goes for every invoice
      // from before: none of them told the customer about one.
      addColumnIfMissing(db, "invoices", "discount_offer_until", "TEXT");
      addColumnIfMissing(db, "invoices", "discount_offer_full", "REAL");
      addColumnIfMissing(db, "invoices", "discount_offer_reduced", "REAL");
    },
  },
  {
    version: 62,
    name: "line_kinds",
    up: (db) => {
      // What a line is (see line-kinds.ts). Every line so far is an item. The
      // others have no quantity, price or tax, so sums over lines stay right.
      for (const table of ["invoice_items", "quote_items"]) {
        addColumnIfMissing(db, table, "kind", "TEXT NOT NULL DEFAULT 'item'");
      }
    },
  },
  {
    version: 63,
    name: "markdown_in_documents",
    up: (db) => {
      // Whether the texts of a document are read as Markdown. It takes the
      // setting when it goes out and keeps it, like its language (see 59).
      // NULL until then, 0 for what went out before there was a setting.
      const issued = {
        invoices: { when: "status <> 'draft'", columns: "status" },
        quotes: {
          when: "(status <> 'draft' OR is_published = 1)",
          columns: "status, is_published, markdown",
        },
      };
      for (const [table, { when, columns }] of Object.entries(issued)) {
        addColumnIfMissing(db, table, "markdown", "INTEGER");
        db.exec(`UPDATE ${table} SET markdown = 0 WHERE ${when} AND markdown IS NULL`);
        for (const [name, event] of [
          ["insert", "INSERT"],
          ["update", `UPDATE OF ${columns}`],
        ]) {
          db.exec(`
            CREATE TRIGGER IF NOT EXISTS ${table}_markdown_${name} AFTER ${event} ON ${table}
            WHEN NEW.markdown IS NULL AND ${when.replace(/status|is_published/g, "NEW.$&")} BEGIN
              UPDATE ${table} SET markdown = EXISTS (
                SELECT 1 FROM settings WHERE key = 'markdown_enabled' AND value = 'true'
              ) WHERE id = NEW.id;
            END;
          `);
        }
      }
    },
  },
  {
    version: 64,
    name: "custom_fields",
    up: (db) => {
      // Fields of the business's own on customers, documents and lines. A record
      // stores its values as a list, each with the label and type of its field.
      db.exec(`
        CREATE TABLE IF NOT EXISTS custom_fields (
          id TEXT PRIMARY KEY,
          place TEXT NOT NULL,
          key TEXT NOT NULL,
          label TEXT NOT NULL,
          type TEXT NOT NULL,
          options TEXT,
          old_options TEXT,
          required INTEGER NOT NULL DEFAULT 0,
          show_on_documents INTEGER NOT NULL DEFAULT 1,
          position INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(place, key)
        );
      `);
      for (const table of ["customers", "invoices", "quotes", "invoice_items", "quote_items"]) {
        addColumnIfMissing(db, table, "custom_values", "TEXT");
      }

      // The fields of the customer as they were when a document went out. A draft
      // prints those the customer has now, and what is out already prints none.
      const issued = {
        invoices: { when: "status <> 'draft'", columns: "status" },
        quotes: {
          when: "(status <> 'draft' OR is_published = 1)",
          columns: "status, is_published, customer_fields",
        },
      };
      for (const [table, { when, columns }] of Object.entries(issued)) {
        addColumnIfMissing(db, table, "customer_fields", "TEXT");
        db.exec(
          `UPDATE ${table} SET customer_fields = '[]' WHERE ${when} AND customer_fields IS NULL`,
        );
        for (const [name, event] of [
          ["insert", "INSERT"],
          ["update", `UPDATE OF ${columns}`],
        ]) {
          db.exec(`
            CREATE TRIGGER IF NOT EXISTS ${table}_customer_fields_${name} AFTER ${event} ON ${table}
            WHEN NEW.customer_fields IS NULL AND ${when.replace(/status|is_published/g, "NEW.$&")} BEGIN
              UPDATE ${table} SET customer_fields = COALESCE(
                (SELECT custom_values FROM customers WHERE id = NEW.customer_id), '[]'
              ) WHERE id = NEW.id;
            END;
          `);
        }
      }
    },
  },
  {
    version: 65,
    name: "webhook_signatures_and_retries",
    up: (db) => {
      // What signs a webhook's deliveries. Each one from before gets its own,
      // which nobody has seen: its owner makes a new one to check signatures.
      addColumnIfMissing(db, "outgoing_webhooks", "secret", "TEXT");
      db.exec(
        "UPDATE outgoing_webhooks SET secret = lower(hex(randomblob(32))) WHERE secret IS NULL",
      );

      // A delivery is one row now, however many attempts it takes. Those from
      // before had their one attempt and are not sent again by themselves.
      addColumnIfMissing(db, "webhook_deliveries", "status", "TEXT NOT NULL DEFAULT 'failed'");
      addColumnIfMissing(db, "webhook_deliveries", "next_attempt_at", "TEXT");
      db.exec(`
        UPDATE webhook_deliveries SET status = 'delivered' WHERE status_code BETWEEN 200 AND 299;
        CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_pending
          ON webhook_deliveries(webhook_id) WHERE status = 'pending';
      `);
    },
  },
  {
    version: 66,
    name: "optional_quote_lines",
    up: (db) => {
      // An option the customer can take, and whether they took it. No line is
      // one so far, so every total stays what it is.
      addColumnIfMissing(db, "quote_items", "is_optional", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "quote_items", "is_selected", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 67,
    name: "late_fees_by_the_hour",
    // Nothing to change. Its applied_at is the moment from which on the
    // scheduler adds late fees (late-fee.service.ts).
    up: () => {},
  },
  {
    version: 68,
    name: "refund_method",
    up: (db) => {
      // How the money for a credit note went back. NULL where nobody was asked.
      addColumnIfMissing(db, "invoices", "refund_method", "TEXT");
    },
  },
  {
    version: 69,
    name: "invoice_link_taken_back",
    up: (db) => {
      // When the business took the public link back. The customer portal opens
      // an invoice that never had one, but not one that was taken back. An
      // issued one that has a token and no link counts as such: that it only
      // got the token in the send dialog is the rarer case.
      addColumnIfMissing(db, "invoices", "unpublished_at", "TEXT");
      db.run(
        `UPDATE invoices SET unpublished_at = COALESCE(updated_at, datetime('now'))
         WHERE unpublished_at IS NULL AND share_token IS NOT NULL AND is_published = 0
           AND status NOT IN ('draft', 'voided')`,
      );
    },
  },
  {
    version: 70,
    name: "recurring_expenses",
    up: (db) => {
      // What an expense has, except what belongs to one day only: its date, the
      // exchange rate and the receipt. `run_day` is the day of the month the
      // schedule started on, which next_run_date loses in a shorter month.
      db.exec(`
        CREATE TABLE IF NOT EXISTS recurring_expenses (
          id TEXT PRIMARY KEY,
          vendor TEXT,
          category TEXT,
          description TEXT,
          amount REAL NOT NULL,
          tax_id TEXT REFERENCES tax_definitions(id),
          currency TEXT NOT NULL,
          customer_id TEXT REFERENCES customers(id),
          is_billable INTEGER NOT NULL DEFAULT 0,
          notes TEXT,
          frequency TEXT NOT NULL,
          interval_value INTEGER NOT NULL DEFAULT 1,
          next_run_date TEXT NOT NULL,
          run_day INTEGER NOT NULL,
          end_date TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          total_generated INTEGER NOT NULL DEFAULT 0,
          last_generated_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_recurring_expenses_due
          ON recurring_expenses(status, next_run_date);
      `);
      addColumnIfMissing(
        db,
        "expenses",
        "recurring_expense_id",
        "TEXT REFERENCES recurring_expenses(id) ON DELETE SET NULL",
      );
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_expenses_recurring ON expenses(recurring_expense_id)",
      );
    },
  },
  {
    version: 71,
    name: "expense_mileage",
    up: (db) => {
      // An expense with a distance is a mileage one: its amount is the distance
      // times the rate. All three are null on every other expense.
      addColumnIfMissing(db, "expenses", "distance", "REAL");
      addColumnIfMissing(db, "expenses", "distance_unit", "TEXT");
      addColumnIfMissing(db, "expenses", "distance_rate", "REAL");
    },
  },
  {
    version: 72,
    name: "payment_cash_discount",
    up: (db) => {
      // The early-payment discount a payment took, so that it has a day of its
      // own. Until now it went with the latest payment, so that one has it.
      addColumnIfMissing(db, "payments", "cash_discount", "REAL NOT NULL DEFAULT 0");
      db.exec(`
        UPDATE payments SET cash_discount = i.cash_discount_applied
        FROM invoices i
        WHERE i.cash_discount_applied > 0 AND payments.rowid = (
          SELECT p.rowid FROM payments p WHERE p.invoice_id = i.id
          ORDER BY p.payment_date DESC, p.rowid DESC LIMIT 1)
      `);
    },
  },
  {
    version: 73,
    name: "french_notes",
    up: (db) => {
      // What an invoice of a business in France says, stored when it is issued
      // (see french-notes.ts). NULL on every invoice from before.
      addColumnIfMissing(db, "invoices", "operation_kind", "TEXT");
      addColumnIfMissing(db, "invoices", "french_notes", "TEXT");
    },
  },
  {
    version: 74,
    name: "payment_groups",
    up: (db) => {
      // One payment that covers several invoices is saved as one row per invoice,
      // and the rows share this id. Payments recorded one at a time have none.
      addColumnIfMissing(db, "payments", "payment_group_id", "TEXT");
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_payments_group ON payments(payment_group_id) WHERE payment_group_id IS NOT NULL",
      );
    },
  },
  {
    version: 75,
    name: "card_fees",
    up: (db) => {
      // The card fee a customer paid on top of a payment, which is no part of
      // the invoice, and whether only credit cards have it ('credit') or 'all'.
      addColumnIfMissing(db, "payments", "surcharge_amount", "REAL NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "payments", "surcharge_cards", "TEXT");
    },
  },
  {
    version: 76,
    name: "recurring_run_day",
    up: (db) => {
      // The day of the month a schedule started on, which next_run_date loses
      // in a shorter month. Until now nothing kept it, so the next date has to do.
      addColumnIfMissing(db, "recurring_invoices", "run_day", "INTEGER");
      db.exec(`
        UPDATE recurring_invoices SET run_day = CAST(substr(next_run_date, 9, 2) AS INTEGER)
        WHERE run_day IS NULL
      `);
    },
  },
  {
    version: 77,
    name: "proforma_invoices",
    up: (db) => {
      // A pro forma invoice asks for payment before there is an invoice. It is
      // kept with the quotes, so that no report or tax figure counts it.
      addColumnIfMissing(db, "quotes", "kind", "TEXT NOT NULL DEFAULT 'quote'");
      // The quote a pro forma was made from, which is invoiced along with it.
      addColumnIfMissing(
        db,
        "quotes",
        "from_quote_id",
        "TEXT REFERENCES quotes(id) ON DELETE SET NULL",
      );
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_quotes_from_quote ON quotes(from_quote_id) WHERE from_quote_id IS NOT NULL",
      );
    },
  },
  {
    version: 78,
    name: "user_switches_zero_or_one",
    up: (db) => {
      // is_admin and is_active took any number from 0 to 1. Signing in counted
      // every is_admin but 0 as an owner, whatever the role said, and let nobody
      // in whose is_active was not 1.
      const accounts = db
        .query(
          `SELECT id, role, is_admin, is_active FROM users
           WHERE is_admin NOT IN (0, 1) OR is_active NOT IN (0, 1)`,
        )
        .all();
      if (accounts.length === 0) return;
      // The rows no longer tell once they are changed, so the log keeps what
      // they were. Without names: a log is read by more people than Users is.
      logger.warn(
        { accounts },
        "Some accounts had a value other than 0 or 1 in is_admin or is_active. Whoever had one in is_admin had an owner's rights. Their role decides now, and an account with one in is_active is switched off",
      );
      db.exec(`
        UPDATE users SET is_admin = (role IS 'Owner') WHERE is_admin NOT IN (0, 1);
        UPDATE users SET is_active = 0 WHERE is_active NOT IN (0, 1);
      `);
    },
  },
];

export const LATEST_MIGRATION_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/** An empty database in memory with the schema that the app had at this migration. */
export function schemaAtVersion(version: number): Database {
  const db = new Database(":memory:");
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) migration.up(db);
  }
  return db;
}

function addColumnIfMissing(db: Database, table: string, column: string, ddl: string): void {
  const has = db
    .query(`SELECT COUNT(*) as cnt FROM pragma_table_info(?) WHERE name = ?`)
    .get(table, column) as { cnt: number };
  if (!has.cnt) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

function tableExists(db: Database, name: string): boolean {
  const row = db
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
    .get(name) as { name: string } | null;
  return !!row;
}

// Existing pre-versioning DBs already have all current columns; we mark every
// known migration as applied so future boots only run new versions.
function backfillExistingDb(db: Database): void {
  for (const m of MIGRATIONS) {
    db.run(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`, [
      m.version,
      m.name,
      "backfilled",
    ]);
  }
}

/**
 * Copies the database before an update changes it. The name has the day and the
 * version the copy holds, and one copy is kept per version: a container that
 * starts over and over after a failed update can't push out the copy from before
 * it, however many days that takes.
 */
function backupDatabase(version: number): void {
  const dbPath = getEnv().DATABASE_PATH;

  if (!existsSync(dbPath)) {
    return;
  }

  const dir = dirname(dbPath);
  const backupPrefix = `${basename(dbPath)}.backup-`;
  const suffix = `-schema-${version}`;
  const backupPath = `${dbPath}.backup-${new Date().toISOString().slice(0, 10)}${suffix}`;
  // It gets its name when it is complete, so that no cut-off file ever has it.
  const partPath = `${backupPath}.part`;
  try {
    // What a try that was killed has left, on any day.
    for (const f of readdirSync(dir)) {
      if (f.startsWith(backupPrefix) && f.endsWith(".part")) rmSync(join(dir, f));
    }
    // After a crash the newest changes are still in the -wal file, so they move
    // into the main one before it is copied. That takes no time after a normal
    // stop. Something else reading the database keeps them where they are.
    const checkpoint = getDb().query("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
    if (checkpoint.busy) {
      getDb().exec(`VACUUM INTO '${partPath.replace(/'/g, "''")}'`);
    } else {
      copyFileSync(dbPath, partPath);
    }
    renameSync(partPath, backupPath);
  } catch (err) {
    // On a full disk the part that fitted takes the last of the space.
    rmSync(partPath, { force: true });
    const reason = err instanceof Error ? err.message : String(err);
    const size = (statSync(dbPath).size / 1024 / 1024).toFixed(1);
    logger.error(
      `The copy of the database (${size} MB) from before the update could not be written, so the update did not start and nothing was changed: ${reason}`,
    );
    throw err;
  }
  logger.info({ backupPath }, "Database backup created");

  const older = readdirSync(dir)
    .filter((f) => f.startsWith(backupPrefix))
    .map((f) => join(dir, f))
    .filter((f) => f !== join(dir, basename(backupPath)))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  const sameVersion = older.filter((f) => f.endsWith(suffix));
  const others = older.filter((f) => !f.endsWith(suffix));
  for (const old of [...sameVersion, ...others.slice(4)]) unlinkSync(old);
}

// Extension point: a deployment that migrates many databases (and manages its
// own backups) can turn off the pre-migration backup copy — env.DATABASE_PATH
// would not match the database actually being migrated.
let migrationBackupsEnabled = true;

export function setMigrationBackupsEnabled(enabled: boolean): void {
  migrationBackupsEnabled = enabled;
}

export function runMigrations(): void {
  const db = getDb();

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const appliedRow = db
    .query("SELECT MAX(version) as v, COUNT(*) as cnt FROM schema_migrations")
    .get() as { v: number | null; cnt: number };

  // First run on a pre-versioning DB: customers/etc already exist, mark all
  // migrations as applied without re-running.
  if (appliedRow.cnt === 0 && tableExists(db, "customers")) {
    db.transaction(() => backfillExistingDb(db))();
    logger.info(
      { version: LATEST_MIGRATION_VERSION },
      "Schema migrations backfilled (existing DB)",
    );
    return;
  }

  const currentVersion = appliedRow.v ?? 0;
  const pending = MIGRATIONS.filter((m) => m.version > currentVersion);

  if (pending.length === 0) {
    logger.info({ version: currentVersion }, "Schema migrations up to date");
    return;
  }

  // A new database has nothing to copy.
  if (migrationBackupsEnabled && currentVersion > 0) {
    backupDatabase(currentVersion);
  }

  for (const migration of pending) {
    db.transaction(() => {
      migration.up(db);
      db.run(`INSERT INTO schema_migrations (version, name) VALUES (?, ?)`, [
        migration.version,
        migration.name,
      ]);
    })();
    logger.info({ version: migration.version, name: migration.name }, "Applied migration");
  }
}
