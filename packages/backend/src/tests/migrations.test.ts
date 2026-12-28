import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { unlinkSync } from "node:fs";
import { dbStorage } from "../database/connection";
import {
  LATEST_MIGRATION_VERSION,
  MIGRATIONS,
  runMigrations,
  schemaAtVersion,
  setMigrationBackupsEnabled,
} from "../database/migrations";
import { logger } from "../utils/logger";

const TEST_DB = "./data/test-migrations.db";

function freshDb(): Database {
  try {
    unlinkSync(TEST_DB);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-wal`);
  } catch {}
  try {
    unlinkSync(`${TEST_DB}-shm`);
  } catch {}
  const db = new Database(TEST_DB);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function runWith(db: Database, fn: () => void): void {
  // Disable backup writes during tests — backupDatabase reads
  // process.env.DATABASE_PATH which is unrelated to TEST_DB.
  setMigrationBackupsEnabled(false);
  try {
    dbStorage.run({ db, tenantId: "test-tenant" }, fn);
  } finally {
    setMigrationBackupsEnabled(true);
  }
}

describe("schema migration runner", () => {
  let db: Database;

  beforeEach(() => {
    db = freshDb();
  });

  afterEach(() => {
    db.close();
    try {
      unlinkSync(TEST_DB);
    } catch {}
    try {
      unlinkSync(`${TEST_DB}-wal`);
    } catch {}
    try {
      unlinkSync(`${TEST_DB}-shm`);
    } catch {}
  });

  test("fresh DB applies every migration in order", () => {
    runWith(db, () => runMigrations());

    const rows = db.query("SELECT version, name FROM schema_migrations ORDER BY version").all() as {
      version: number;
      name: string;
    }[];
    expect(rows.length).toBe(MIGRATIONS.length);
    expect(rows[0].version).toBe(1);
    expect(rows[rows.length - 1].version).toBe(LATEST_MIGRATION_VERSION);

    // Versions are strictly increasing.
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].version).toBeGreaterThan(rows[i - 1].version);
    }

    // applied_at is real (not "backfilled").
    const samples = db.query("SELECT applied_at FROM schema_migrations LIMIT 1").all() as {
      applied_at: string;
    }[];
    expect(samples[0].applied_at).not.toBe("backfilled");
  });

  test("re-running migrations is a no-op", () => {
    runWith(db, () => runMigrations());
    const before = db.query("SELECT applied_at FROM schema_migrations WHERE version = 1").get() as {
      applied_at: string;
    };

    runWith(db, () => runMigrations());
    const after = db.query("SELECT applied_at FROM schema_migrations WHERE version = 1").get() as {
      applied_at: string;
    };

    expect(before.applied_at).toBe(after.applied_at);
    const count = db.query("SELECT COUNT(*) as c FROM schema_migrations").get() as { c: number };
    expect(count.c).toBe(MIGRATIONS.length);
  });

  test("creates expected core tables", () => {
    runWith(db, () => runMigrations());

    const expected = [
      "settings",
      "customers",
      "tax_definitions",
      "products",
      "templates",
      "invoices",
      "invoice_items",
      "users",
      "user_permissions",
      "recurring_invoices",
      "payments",
      "activity_log",
      "reminder_rules",
      "reminder_log",
      "quotes",
      "quote_items",
      "feedback",
      "invoice_taxes",
      "invoice_item_taxes",
      "quote_item_taxes",
      "tax_group_components",
      "product_categories",
      "product_units",
      "portal_tokens",
      "invoice_comments",
      "outgoing_webhooks",
      "webhook_deliveries",
    ];

    for (const name of expected) {
      const row = db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(name) as { name: string } | null;
      expect(row?.name).toBe(name);
    }
  });

  test("pre-versioning DB is backfilled instead of re-running migrations", () => {
    // Simulate an existing DB where migrations ran via the old pragma-based
    // path: customers (and friends) exist, but schema_migrations does not.
    db.exec(`
      CREATE TABLE customers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL
      );
      INSERT INTO customers (id, name) VALUES ('seed1', 'Pre-existing customer');
    `);

    runWith(db, () => runMigrations());

    const rows = db
      .query("SELECT version, applied_at FROM schema_migrations ORDER BY version")
      .all() as { version: number; applied_at: string }[];
    expect(rows.length).toBe(MIGRATIONS.length);
    expect(rows.every((r) => r.applied_at === "backfilled")).toBe(true);

    // Pre-existing data is preserved — backfill must not re-run migration #1.
    const cust = db.query("SELECT name FROM customers WHERE id = 'seed1'").get() as {
      name: string;
    } | null;
    expect(cust?.name).toBe("Pre-existing customer");
  });

  test("applies only new migrations on subsequent runs", () => {
    runWith(db, () => runMigrations());

    // Pretend version 10 was the previous tip, then revert one row to simulate
    // what happens if a hypothetical version 11 migration ships.
    db.exec(`DELETE FROM schema_migrations WHERE version = ${LATEST_MIGRATION_VERSION}`);
    const before = db.query("SELECT COUNT(*) as c FROM schema_migrations").get() as { c: number };
    expect(before.c).toBe(MIGRATIONS.length - 1);

    runWith(db, () => runMigrations());

    const after = db.query("SELECT COUNT(*) as c FROM schema_migrations").get() as { c: number };
    expect(after.c).toBe(MIGRATIONS.length);
  });

  test("version 24 creates the PEPPOL transport tables and inbox columns", () => {
    runWith(db, () => runMigrations());

    const tables = [
      "einvoice_transmissions",
      "einvoice_transmission_attempts",
      "peppol_participants",
      "einvoice_webhook_events",
    ];
    for (const name of tables) {
      const row = db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(name) as { name: string } | null;
      expect(row?.name, name).toBe(name);
    }

    // Column additions land on einvoice_inbox without disturbing existing rows.
    const custCols = db
      .query(
        "SELECT name FROM pragma_table_info('einvoice_inbox') WHERE name LIKE 'source' OR name LIKE 'transport_id' OR name LIKE 'provider_message_id' OR name LIKE 'sender_scheme' OR name LIKE 'sender_id'",
      )
      .all() as { name: string }[];
    expect(custCols.map((c) => c.name).sort()).toEqual([
      "provider_message_id",
      "sender_id",
      "sender_scheme",
      "source",
      "transport_id",
    ]);

    const customerCols = db
      .query("SELECT name FROM pragma_table_info('customers') WHERE name LIKE 'peppol_%'")
      .all() as { name: string }[];
    expect(customerCols.map((c) => c.name).sort()).toEqual([
      "peppol_checked_at",
      "peppol_reachable",
    ]);

    // The partial unique index on provider_message_id exists.
    const idx = db
      .query(
        "SELECT name FROM sqlite_master WHERE type='index' AND name = 'idx_einvoice_tx_provider_msg'",
      )
      .get() as { name: string } | null;
    expect(idx?.name).toBe("idx_einvoice_tx_provider_msg");
  });

  test("france columns exist on customers", () => {
    runWith(db, () => runMigrations());
    const cols = db
      .query("SELECT name FROM pragma_table_info('customers')")
      .all() as unknown as Array<{ name: string }>;
    const names = cols.map((c) => c.name);
    for (const col of ["siren", "siret", "france_checked_at", "france_reachable"]) {
      expect(names).toContain(col);
    }
  });

  test("version 24 applies on a database already at version 23", () => {
    // Apply everything except the migrations above v23, then apply the remainder.
    runWith(db, () => runMigrations());
    db.exec("DELETE FROM schema_migrations WHERE version > 23");

    // Simulate a real v23 tip: drop the v24 tables (as if never created).
    db.exec("DROP TABLE einvoice_webhook_events");
    db.exec("DROP TABLE peppol_participants");
    db.exec("DROP TABLE einvoice_transmission_attempts");
    db.exec("DROP TABLE einvoice_transmissions");

    runWith(db, () => runMigrations());

    const row = db.query("SELECT version FROM schema_migrations WHERE version = ?").get(24) as {
      version: number;
    } | null;
    expect(row?.version).toBe(24);
    const exists = db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name = 'einvoice_transmissions'",
      )
      .get() as { name: string } | null;
    expect(exists?.name).toBe("einvoice_transmissions");
  });

  test("version 26 adds OIDC identity columns and the partial unique index", () => {
    runWith(db, () => runMigrations());

    const cols = db.query("SELECT name FROM pragma_table_info('users')").all() as unknown as Array<{
      name: string;
    }>;
    const names = cols.map((c) => c.name);
    for (const col of ["oidc_issuer", "oidc_subject"]) {
      expect(names).toContain(col);
    }

    const idx = db
      .query("SELECT name FROM sqlite_master WHERE type='index' AND name = 'idx_users_oidc'")
      .get() as { name: string } | null;
    expect(idx?.name).toBe("idx_users_oidc");
  });

  test("version 26 enforces one (issuer, subject) pair per row", () => {
    runWith(db, () => runMigrations());
    // Prepared statements (query().run()) throw on constraint violations;
    // multi-line db.exec batches silently swallow them in bun:sqlite.
    db.query(`
      INSERT INTO users (id, username, password_hash, oidc_issuer, oidc_subject)
      VALUES ('a1', 'sso-one', 'x', 'https://issuer', 'sub-1');
    `).run();
    db.query(`
      INSERT INTO users (id, username, password_hash, oidc_issuer, oidc_subject)
      VALUES ('a2', 'sso-two', 'x', 'https://issuer', 'sub-2');
    `).run();
    // Duplicate (issuer, subject) must be rejected by the partial index.
    expect(() =>
      db
        .query(`
        INSERT INTO users (id, username, password_hash, oidc_issuer, oidc_subject)
        VALUES ('a3', 'sso-three', 'x', 'https://issuer', 'sub-1');
      `)
        .run(),
    ).toThrow();
  });

  test("version 69 finds the invoices whose public link was taken back", () => {
    const old = schemaAtVersion(68);
    old.exec(`
      INSERT INTO customers (id, name) VALUES ('c', 'C');
      INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date, share_token, is_published)
      VALUES ('open', '1', 'c', 'sent', '2026-01-01', 'a', 1), ('back', '2', 'c', 'paid', '2026-01-01', 'b', 0),
             ('never', '3', 'c', 'sent', '2026-01-01', NULL, 0), ('draft', '4', 'c', 'draft', '2026-01-01', 'd', 0);
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO schema_migrations (version, name) VALUES (68, 'x');
    `);
    runWith(old, () => runMigrations());
    expect(old.query("SELECT id FROM invoices WHERE unpublished_at IS NOT NULL").all()).toEqual([
      { id: "back" },
    ]);
  });

  test("version 72 gives an early-payment discount to the latest payment", () => {
    const old = schemaAtVersion(71);
    old.exec(`
      INSERT INTO customers (id, name) VALUES ('c', 'C');
      INSERT INTO invoices (id, invoice_number, customer_id, status, issue_date, cash_discount_applied)
      VALUES ('taken', '1', 'c', 'paid', '2026-01-01', 20), ('none', '2', 'c', 'paid', '2026-01-01', 0),
             ('unpaid', '3', 'c', 'paid', '2026-01-01', 5);
      INSERT INTO payments (id, invoice_id, amount, payment_date) VALUES
        ('a', 'taken', 400, '2026-01-09'), ('b', 'taken', 300, '2026-01-09'),
        ('c', 'taken', 200, '2026-01-03'), ('d', 'none', 100, '2026-01-09');
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO schema_migrations (version, name) VALUES (71, 'x');
    `);
    runWith(old, () => runMigrations());
    expect(old.query("SELECT id, cash_discount FROM payments ORDER BY id").values()).toEqual([
      ["a", 0],
      ["b", 20],
      ["c", 0],
      ["d", 0],
    ]);
  });

  test("version 76 takes the day of a schedule from its next date", () => {
    const old = schemaAtVersion(75);
    old.exec(`
      INSERT INTO customers (id, name) VALUES ('c', 'C');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date) VALUES ('i', '1', 'c', '2026-01-01');
      INSERT INTO recurring_invoices (id, customer_id, template_invoice_id, frequency, next_run_date)
      VALUES ('last', 'c', 'i', 'monthly', '2026-12-31'), ('first', 'c', 'i', 'monthly', '2027-01-01');
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO schema_migrations (version, name) VALUES (75, 'x');
    `);
    runWith(old, () => runMigrations());
    expect(old.query("SELECT id, run_day FROM recurring_invoices ORDER BY id").values()).toEqual([
      ["first", 1],
      ["last", 31],
    ]);
  });

  test("version 78 leaves only 0 and 1 in is_admin and is_active, and logs what was there", () => {
    const old = schemaAtVersion(77);
    old.exec(`
      INSERT INTO users (id, username, email, password_hash, role, is_admin, is_active) VALUES
        ('owner', 'olivia', 'olivia@example.com', 'x', 'Owner', 1, 1),
        ('half-owner', 'omar', 'omar@example.com', 'x', 'Owner', 0.5, 1),
        ('admin', 'ada', 'ada@example.com', 'x', 'Admin', 0.0001, 1),
        ('no-role', 'nora', 'nora@example.com', 'x', NULL, 0.5, 1),
        ('half-active', 'hal', 'hal@example.com', 'x', 'Viewer', 0, 0.5),
        ('off', 'otto', 'otto@example.com', 'x', 'Viewer', 0, 0);
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now')));
      INSERT INTO schema_migrations (version, name) VALUES (77, 'x');
    `);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      runWith(old, () => runMigrations());
      expect(warn).toHaveBeenCalledTimes(1);
      const [{ accounts }] = warn.mock.calls[0] as unknown as [
        { accounts: Record<string, unknown>[] },
      ];
      expect(accounts.sort((a, b) => String(a.id).localeCompare(String(b.id)))).toEqual([
        { id: "admin", role: "Admin", is_admin: 0.0001, is_active: 1 },
        { id: "half-active", role: "Viewer", is_admin: 0, is_active: 0.5 },
        { id: "half-owner", role: "Owner", is_admin: 0.5, is_active: 1 },
        { id: "no-role", role: null, is_admin: 0.5, is_active: 1 },
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/ada|omar|nora|hal@|example\.com/);
    } finally {
      warn.mockRestore();
    }
    expect(old.query("SELECT id, is_admin, is_active FROM users ORDER BY id").values()).toEqual([
      ["admin", 0, 1],
      ["half-active", 0, 0],
      ["half-owner", 1, 1],
      ["no-role", 0, 1],
      ["off", 0, 0],
      ["owner", 1, 1],
    ]);
  });

  test("version 78 says nothing when there is nothing to change", () => {
    const old = schemaAtVersion(77);
    old.exec(`INSERT INTO users (id, username, password_hash, role, is_admin, is_active)
      VALUES ('owner', 'olivia', 'x', 'Owner', 1, 1), ('off', 'otto', 'x', 'Viewer', 0, 0)`);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      MIGRATIONS.find((m) => m.version === 78)!.up(old);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  test("migrations reach the latest version", () => {
    expect(LATEST_MIGRATION_VERSION).toBe(78);
  });

  test("webhooks from before version 65 get a secret, and their deliveries are over", () => {
    const old = schemaAtVersion(64);
    old.exec(`
      INSERT INTO outgoing_webhooks (id, name, url) VALUES ('a', 'A', 'https://a.example'), ('b', 'B', 'https://b.example');
      INSERT INTO webhook_deliveries (id, webhook_id, event_type, status_code)
        VALUES ('ok', 'a', 'invoice.paid', 204), ('no', 'a', 'invoice.paid', 500), ('off', 'a', 'invoice.paid', NULL);
    `);
    MIGRATIONS.find((m) => m.version === 65)!.up(old);
    const secrets = old.query("SELECT secret FROM outgoing_webhooks").all() as { secret: string }[];
    expect(new Set(secrets.map((s) => s.secret)).size).toBe(2);
    for (const { secret } of secrets) expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(
      old.query("SELECT id, status, next_attempt_at FROM webhook_deliveries ORDER BY id").all(),
    ).toEqual([
      { id: "no", status: "failed", next_attempt_at: null },
      { id: "off", status: "failed", next_attempt_at: null },
      { id: "ok", status: "delivered", next_attempt_at: null },
    ]);
  });

  describe("version 54", () => {
    beforeEach(() => {
      runWith(db, () => runMigrations());
      db.exec(`
        ALTER TABLE invoices DROP COLUMN refunded_amount;
        ALTER TABLE invoices DROP COLUMN refunded_on;
        DELETE FROM schema_migrations WHERE version >= 54;
      `);
    });

    const customer = (id: string) =>
      db.run("INSERT INTO customers (id, name) VALUES (?, ?)", [id, id]);
    /** An invoice, or a credit note when its total is negative, entered on its own date. */
    const document = (
      id: string,
      customerId: string,
      total: number,
      extra: Record<string, string | number> = {},
    ) => {
      const date = extra.issue_date ?? "2026-03-01";
      const row = {
        id,
        invoice_number: id,
        customer_id: customerId,
        type: total < 0 ? "credit_note" : "invoice",
        status: "paid",
        issue_date: date,
        created_at: `${date} 08:00:00`,
        updated_at: "2026-06-30 12:00:00",
        total,
        ...extra,
      };
      db.run(
        `INSERT INTO invoices (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`,
        Object.values(row),
      );
    };
    const pay = (id: string, amount: number, date: string, method = "bank_transfer") => {
      db.run(
        `INSERT INTO payments (id, invoice_id, amount, payment_date, method, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), id, amount, date, method, `${date} 08:00:00`],
      );
      db.run("UPDATE invoices SET amount_paid = amount_paid + ? WHERE id = ?", [amount, id]);
    };
    const log = (action: string, id: string, at: string) =>
      db.run(
        `INSERT INTO activity_log (id, action, resource_type, resource_id, created_at)
         VALUES (?, ?, 'invoice', ?, ?)`,
        [crypto.randomUUID(), action, id, at],
      );
    const refunds = () => {
      runWith(db, () => runMigrations());
      return db
        .query(
          `SELECT id, refunded_amount, refunded_on FROM invoices
           WHERE refunded_amount != 0 OR refunded_on IS NOT NULL ORDER BY id`,
        )
        .values();
    };

    test("puts on paid credit notes what the customer had too much, and when it went back", () => {
      // Paid and credited in full, marked as paid by hand: the day from the log.
      customer("full");
      document("I1", "full", 100);
      pay("I1", 100, "2026-03-02");
      document("C1", "full", -100, { reference_invoice_id: "I1", issue_date: "2026-03-10" });
      log("paid", "C1", "2026-03-12 09:00:00");
      // Never paid, so the invoice needed all of it.
      customer("needed");
      document("I2", "needed", 100, { status: "sent" });
      document("C2", "needed", -100, { reference_invoice_id: "I2" });
      log("paid", "C2", "2026-03-12 09:00:00");
      // Two credit notes share the 50 the invoice has too much. Nothing in the
      // log, so the day is that of the last change, but not before its own.
      customer("shared");
      document("I3", "shared", 100);
      pay("I3", 50, "2026-03-02");
      document("C4", "shared", -60, {
        reference_invoice_id: "I3",
        issue_date: "2026-07-02",
        created_at: "2026-03-11 08:00:00",
      });
      document("C3", "shared", -40, {
        reference_invoice_id: "I3",
        issue_date: "2026-03-10",
        status: "complete",
      });
      // Used on another invoice, all but 20 of it.
      customer("used");
      document("C5", "used", -100, { exchange_rate: 0.5 });
      document("I5", "used", 200, { status: "partially_paid" });
      pay("I5", 40, "2026-04-02", "credit");
      // A payment on the credit note says when.
      customer("payment");
      document("I6", "payment", 80);
      pay("I6", 80, "2026-03-02");
      document("C6", "payment", -80, { reference_invoice_id: "I6", issue_date: "2026-03-10" });
      pay("C6", 30, "2026-03-20");
      pay("C6", 50, "2026-03-15", "credit");
      log("paid", "C6", "2026-04-01 09:00:00");
      // An early-payment discount was never paid, so it did not go back.
      customer("discount");
      document("I7", "discount", 100, { cash_discount_applied: 2 });
      pay("I7", 98, "2026-03-02");
      document("D1", "discount", -100, { reference_invoice_id: "I7", issue_date: "2026-03-10" });
      log("paid", "D1", "2026-03-12 09:00:00");
      // Still open, voided or in the trash: nothing.
      customer("other");
      document("C7", "other", -10, { status: "sent" });
      document("C8", "other", -10, { status: "voided" });
      document("C9", "other", -10, { deleted_at: "2026-03-03" });

      expect(refunds()).toEqual([
        ["C1", 100, "2026-03-12"],
        ["C3", 40, "2026-06-30"],
        ["C4", 10, "2026-07-02"],
        ["C5", 20, "2026-06-30"],
        ["C6", 80, "2026-03-20"],
        ["D1", 98, "2026-03-12"],
      ]);
    });

    test("goes by what there was when the credit note was marked as paid", () => {
      const paid = (id: string) => log("paid", id, "2026-03-12 09:00:00");
      // Nothing was paid then, and the customer paid later: that is still credit.
      customer("paid later");
      document("I1", "paid later", 100);
      document("C1", "paid later", -100, { reference_invoice_id: "I1" });
      paid("C1");
      pay("I1", 100, "2026-03-20");
      // The invoice needed the first of two, the second is still open.
      customer("two");
      document("I2", "two", 100);
      pay("I2", 60, "2026-03-02");
      document("C2", "two", -40, { reference_invoice_id: "I2" });
      paid("C2");
      document("C3", "two", -30, {
        reference_invoice_id: "I2",
        issue_date: "2026-03-20",
        status: "sent",
      });
      // The invoice needed it, and went to the trash later.
      customer("trash");
      document("I4", "trash", 100, { status: "sent", deleted_at: "2026-03-20 08:00:00" });
      document("C4", "trash", -100, { reference_invoice_id: "I4" });
      paid("C4");
      // Another one of the invoice counted then, and was voided later.
      customer("voided");
      document("I5", "voided", 100);
      pay("I5", 100, "2026-03-02");
      document("C5", "voided", -50, { reference_invoice_id: "I5" });
      document("I6", "voided", 100, { status: "sent" });
      document("C6", "voided", -100, { reference_invoice_id: "I6", status: "voided" });
      log("voided", "C6", "2026-03-20 08:00:00");
      document("C7", "voided", -10, { reference_invoice_id: "I6" });
      paid("C5");
      paid("C7");
      // Its credit was used on another invoice later, so it did not go back.
      customer("used later");
      document("I8", "used later", 100);
      pay("I8", 100, "2026-03-02");
      document("C8", "used later", -100, { reference_invoice_id: "I8" });
      paid("C8");
      document("I9", "used later", 70);
      pay("I9", 70, "2026-03-20", "credit");

      expect(refunds()).toEqual([
        ["C5", 50, "2026-03-12"],
        ["C7", 10, "2026-03-12"],
        ["C8", 30, "2026-03-12"],
      ]);
    });
  });

  test("version 51 adds the invoice files to an install that has invoices", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      DROP TABLE document_attachments;
      DROP TABLE stored_files;
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date)
        VALUES ('i-1', 'INV-1', 'c-1', '2026-12-01');
      DELETE FROM schema_migrations WHERE version >= 51;
    `);
    runWith(db, () => runMigrations());
    db.exec(`
      INSERT INTO stored_files (sha256, content_type, size, content)
        VALUES ('abc', 'application/pdf', 1, x'25');
      INSERT INTO document_attachments (document_type, document_id, file_sha256, file_name)
        VALUES ('invoice', 'i-1', 'abc', 'a.pdf');
    `);
    expect(db.query("SELECT for_customer, created_by FROM document_attachments").all()).toEqual([
      { for_customer: 1, created_by: null },
    ]);
  });

  test("version 50 leaves existing invoices as they were, neither written off nor disputed", () => {
    runWith(db, () => runMigrations());
    const columns = [
      "write_off_kind",
      "written_off_at",
      "written_off_amount",
      "write_off_note",
      "disputed_at",
      "dispute_note",
    ];
    for (const column of columns) db.exec(`ALTER TABLE invoices DROP COLUMN ${column}`);
    db.exec(`
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status, total, amount_paid)
        VALUES ('i-paid', 'INV-1', 'c-1', '2026-12-01', 'paid', 100, 99.5),
               ('i-late', 'INV-2', 'c-1', '2026-12-01', 'overdue', 100, 0);
      DELETE FROM schema_migrations WHERE version >= 50;
    `);
    const before = db.query("SELECT * FROM invoices ORDER BY id").all() as object[];
    runWith(db, () => runMigrations());
    const none = { ...Object.fromEntries(columns.map((c) => [c, null])), written_off_amount: 0 };
    expect(db.query("SELECT * FROM invoices ORDER BY id").all()).toEqual(
      before.map((row) => ({ ...row, ...none })),
    );
  });

  test("version 59 marks what went out before, and writes the language of what goes out after", () => {
    runWith(db, () => runMigrations());
    for (const table of ["invoices", "quotes"]) {
      for (const event of ["insert", "update"]) {
        db.exec(`DROP TRIGGER ${table}_issued_locale_${event}`);
      }
      db.exec(`ALTER TABLE ${table} DROP COLUMN issued_locale`);
      db.exec(`ALTER TABLE ${table} DROP COLUMN issued_locale_is_region`);
    }
    db.exec(`
      DELETE FROM schema_migrations WHERE version >= 59;
      INSERT INTO customers (id, name, language) VALUES ('de', 'Kunde', 'de-DE'), ('any', 'Customer', NULL);
      INSERT INTO settings (key, value) VALUES ('locale', 'fr-FR')
        ON CONFLICT (key) DO UPDATE SET value = excluded.value;
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status) VALUES
        ('sent', 'INV-1', 'de', '2026-12-01', 'sent'), ('draft', 'INV-2', 'de', '2026-12-01', 'draft');
      INSERT INTO quotes (id, quote_number, customer_id, issue_date, status, is_published) VALUES
        ('sent', 'Q-1', 'de', '2026-12-01', 'accepted', 0),
        ('public', 'Q-2', 'de', '2026-12-01', 'draft', 1),
        ('draft', 'Q-3', 'de', '2026-12-01', 'draft', 0);
    `);
    runWith(db, () => runMigrations());
    const languages = (table: string) =>
      Object.fromEntries(db.query(`SELECT id, issued_locale FROM ${table} ORDER BY id`).values());
    expect(languages("invoices")).toEqual({ draft: null, sent: "none" });
    expect(languages("quotes")).toEqual({ draft: null, public: "none", sent: "none" });

    // Imported as sent, a draft that is sent, and one with a language of its own.
    db.exec(`
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status, locale) VALUES
        ('import', 'INV-3', 'any', '2026-12-01', 'paid', NULL),
        ('own', 'INV-4', 'de', '2026-12-01', 'draft', 'es-ES');
      UPDATE invoices SET status = 'sent' WHERE id IN ('draft', 'own', 'sent');
      UPDATE quotes SET is_published = 1 WHERE id = 'draft';
      UPDATE customers SET language = 'tr-TR';
      UPDATE invoices SET status = 'paid';
    `);
    expect(languages("invoices")).toEqual({
      draft: "de-DE",
      import: "fr-FR",
      own: "es-ES",
      sent: "none",
    });
    expect(languages("quotes")).toEqual({ draft: "de-DE", public: "none", sent: "none" });
    const inRegion = db.query("SELECT id FROM invoices WHERE issued_locale_is_region = 1").all();
    expect(inRegion).toEqual([{ id: "import" }]);
  });

  test("version 60 leaves the early-payment discount out of the schedules from before", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      DELETE FROM schema_migrations WHERE version >= 60;
      ALTER TABLE recurring_invoices DROP COLUMN copies_cash_discount;
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date) VALUES ('i-1', 'INV-1', 'c-1', '2026-12-01');
      INSERT INTO recurring_invoices (id, customer_id, template_invoice_id, frequency, next_run_date)
        VALUES ('before', 'c-1', 'i-1', 'monthly', '2027-01-01');
    `);
    runWith(db, () => runMigrations());
    expect(db.query("SELECT copies_cash_discount FROM recurring_invoices").all()).toEqual([
      { copies_cash_discount: 0 },
    ]);
  });

  test("version 63 leaves what went out before as it is, and gives the rest the setting", () => {
    runWith(db, () => runMigrations());
    for (const table of ["invoices", "quotes"]) {
      for (const event of ["insert", "update"]) db.exec(`DROP TRIGGER ${table}_markdown_${event}`);
      db.exec(`ALTER TABLE ${table} DROP COLUMN markdown`);
    }
    db.exec(`
      DELETE FROM schema_migrations WHERE version >= 63;
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status) VALUES
        ('sent', 'INV-1', 'c-1', '2026-12-01', 'sent'), ('draft', 'INV-2', 'c-1', '2026-12-01', 'draft'),
        ('later', 'INV-3', 'c-1', '2026-12-01', 'draft');
      INSERT INTO quotes (id, quote_number, customer_id, issue_date, status, is_published) VALUES
        ('public', 'Q-1', 'c-1', '2026-12-01', 'draft', 1), ('draft', 'Q-2', 'c-1', '2026-12-01', 'draft', 0);
    `);
    runWith(db, () => runMigrations());
    const markdown = (table: string) =>
      Object.fromEntries(db.query(`SELECT id, markdown FROM ${table} ORDER BY id`).values());
    expect(markdown("invoices")).toEqual({ draft: null, later: null, sent: 0 });
    expect(markdown("quotes")).toEqual({ draft: null, public: 0 });

    // Without the setting, then with it, and nothing changes after that.
    db.exec(`
      UPDATE invoices SET status = 'sent' WHERE id = 'draft';
      INSERT INTO settings (key, value) VALUES ('markdown_enabled', 'true');
      UPDATE invoices SET status = 'paid';
      UPDATE quotes SET is_published = 1;
      UPDATE settings SET value = 'false' WHERE key = 'markdown_enabled';
      UPDATE invoices SET status = 'sent';
      UPDATE quotes SET markdown = NULL WHERE id = 'public';
    `);
    expect(markdown("invoices")).toEqual({ draft: 0, later: 1, sent: 0 });
    expect(markdown("quotes")).toEqual({ draft: 1, public: 0 });
  });

  test("version 64 prints no fields of the customer on what went out before", () => {
    runWith(db, () => runMigrations());
    for (const table of ["invoices", "quotes"]) {
      for (const event of ["insert", "update"]) {
        db.exec(`DROP TRIGGER ${table}_customer_fields_${event}`);
      }
      db.exec(`ALTER TABLE ${table} DROP COLUMN customer_fields`);
    }
    db.exec(`
      DELETE FROM schema_migrations WHERE version >= 64;
      INSERT INTO customers (id, name, custom_values) VALUES ('c-1', 'Customer', '["now"]');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status) VALUES
        ('sent', 'INV-1', 'c-1', '2026-12-01', 'sent'), ('draft', 'INV-2', 'c-1', '2026-12-01', 'draft');
      INSERT INTO quotes (id, quote_number, customer_id, issue_date, status, is_published) VALUES
        ('public', 'Q-1', 'c-1', '2026-12-01', 'draft', 1), ('draft', 'Q-2', 'c-1', '2026-12-01', 'draft', 0);
    `);
    runWith(db, () => runMigrations());
    const fields = (table: string) =>
      Object.fromEntries(db.query(`SELECT id, customer_fields FROM ${table}`).values());
    expect(fields("invoices")).toEqual({ draft: null, sent: "[]" });
    expect(fields("quotes")).toEqual({ draft: null, public: "[]" });

    // Going out fixes them, and a quote that is edited gets the ones of that day.
    db.exec(`
      UPDATE invoices SET status = 'sent' WHERE id = 'draft';
      UPDATE quotes SET is_published = 1 WHERE id = 'draft';
      UPDATE customers SET custom_values = '["later"]';
      UPDATE invoices SET status = 'paid';
      UPDATE quotes SET status = 'sent' WHERE id = 'draft';
      UPDATE quotes SET customer_fields = NULL WHERE id = 'public';
    `);
    expect(fields("invoices")).toEqual({ draft: '["now"]', sent: "[]" });
    expect(fields("quotes")).toEqual({ draft: '["now"]', public: '["later"]' });
  });

  test("version 61 makes no invoice from before offer its early-payment discount", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      DELETE FROM schema_migrations WHERE version >= 61;
      ALTER TABLE invoices DROP COLUMN discount_offer_until;
      ALTER TABLE invoices DROP COLUMN discount_offer_full;
      ALTER TABLE invoices DROP COLUMN discount_offer_reduced;
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status, total,
        cash_discount_type, cash_discount_value, cash_discount_days)
        VALUES ('i-1', 'INV-1', 'c-1', '2026-12-01', 'sent', 1000, 'percentage', 2, 3650);
    `);
    runWith(db, () => runMigrations());
    expect(
      db.query("SELECT discount_offer_until, cash_discount_value FROM invoices").all(),
    ).toEqual([{ discount_offer_until: null, cash_discount_value: 2 }]);
  });

  test("version 57 marks the late fees invoices got, not a line someone entered", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      ALTER TABLE invoice_items DROP COLUMN is_late_fee;
      DELETE FROM schema_migrations WHERE version >= 57;
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO tax_definitions (id, name, rate) VALUES ('t-0', 'Zero', 0);
      INSERT INTO products (id, name) VALUES ('p-1', 'Late payment fee');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date) VALUES
        ('late', 'INV-1', 'c-1', '2026-10-01'), ('entered', 'INV-2', 'c-1', '2026-10-01');
      INSERT INTO activity_log (id, action, resource_type, resource_id) VALUES
        ('a-1', 'late_fee', 'invoice', 'late'), ('a-2', 'sent', 'invoice', 'entered');
      INSERT INTO invoice_items (id, invoice_id, description, unit_price, tax_id, product_id) VALUES
        ('work', 'late', 'Work', 100, NULL, NULL),
        ('fee-en', 'late', 'Late payment fee', 5, NULL, NULL),
        ('fee-de', 'late', 'Verzugsgebühr', 5, NULL, NULL),
        ('with-tax', 'late', 'Late payment fee', 5, 't-0', NULL),
        ('product', 'late', 'Late payment fee', 5, NULL, 'p-1'),
        ('no-fee-logged', 'entered', 'Late payment fee', 5, NULL, NULL);
    `);
    runWith(db, () => runMigrations());
    expect(db.query("SELECT id, is_late_fee FROM invoice_items ORDER BY id").all()).toEqual([
      { id: "fee-de", is_late_fee: 1 },
      { id: "fee-en", is_late_fee: 1 },
      { id: "no-fee-logged", is_late_fee: 0 },
      { id: "product", is_late_fee: 0 },
      { id: "with-tax", is_late_fee: 0 },
      { id: "work", is_late_fee: 0 },
    ]);
  });

  test("version 49 dates open quotes from the activity log and keeps reminder rules and their log", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      DROP TABLE quote_reminder_log;
      ALTER TABLE quotes DROP COLUMN sent_at;
      ALTER TABLE quotes DROP COLUMN sent_to;
      ALTER TABLE reminder_rules DROP COLUMN target;
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO quotes (id, quote_number, customer_id, status, issue_date) VALUES
        ('q-twice', 'Q-1', 'c-1', 'sent', '2026-12-01'),
        ('q-unknown', 'Q-2', 'c-1', 'sent', '2026-12-01'),
        ('q-accepted', 'Q-3', 'c-1', 'accepted', '2026-12-01');
      INSERT INTO activity_log (id, action, resource_type, resource_id, created_at) VALUES
        ('a-1', 'sent', 'quote', 'q-twice', '2026-12-02 09:00:00'),
        ('a-2', 'sent', 'quote', 'q-twice', '2026-12-05 10:30:00'),
        ('a-3', 'published', 'quote', 'q-twice', '2026-12-08 10:30:00'),
        ('a-4', 'sent', 'invoice', 'q-unknown', '2026-12-05 10:30:00'),
        ('a-5', 'sent', 'quote', 'q-accepted', '2026-12-05 10:30:00');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date)
        VALUES ('i-1', 'INV-1', 'c-1', '2026-12-01');
      INSERT INTO reminder_rules (id, name, days_offset, type, email_subject, email_body, is_active)
        VALUES ('r-1', 'Overdue', 7, 'after_due', 'Subject', 'Body', 1);
      INSERT INTO reminder_log (id, invoice_id, rule_id) VALUES ('l-1', 'i-1', 'r-1');
      DELETE FROM schema_migrations WHERE version >= 49;
    `);
    runWith(db, () => runMigrations());

    expect(db.query("SELECT id, sent_at, sent_to FROM quotes ORDER BY quote_number").all()).toEqual(
      [
        { id: "q-twice", sent_at: "2026-12-05 10:30:00", sent_to: null },
        { id: "q-unknown", sent_at: null, sent_to: null },
        { id: "q-accepted", sent_at: null, sent_to: null },
      ],
    );
    expect(db.query("SELECT id, type, target, is_active FROM reminder_rules").all()).toEqual([
      { id: "r-1", type: "after_due", target: "invoice", is_active: 1 },
    ]);
    expect(db.query("SELECT id FROM reminder_log").all()).toEqual([{ id: "l-1" }]);
  });

  test("version 44 adds combined taxes and leaves existing lines alone", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      DROP TABLE tax_group_components;
      DROP TABLE quote_item_taxes;
      ALTER TABLE invoice_item_taxes DROP COLUMN sort_order;
      INSERT INTO tax_definitions (id, name, rate) VALUES ('t-vat', 'VAT 20%', 20);
      INSERT INTO customers (id, name) VALUES ('c-1', 'Customer');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, subtotal, tax_total, total)
        VALUES ('i-1', 'INV-1', 'c-1', '2026-12-01', 100, 20, 120);
      INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_price, tax_id,
        tax_rate, tax_amount, line_total) VALUES ('ii-1', 'i-1', 'Work', 1, 100, 't-vat', 20, 20, 100);
      DELETE FROM schema_migrations WHERE version >= 44;
    `);
    runWith(db, () => runMigrations());
    for (const table of ["tax_group_components", "quote_item_taxes"]) {
      const row = db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name = ?")
        .get(table) as { name: string } | null;
      expect(row?.name).toBe(table);
    }
    const columns = db.query("PRAGMA table_info(invoice_item_taxes)").all() as { name: string }[];
    expect(columns.map((c) => c.name)).toContain("sort_order");
    const item = db
      .query("SELECT tax_id, tax_rate, tax_amount FROM invoice_items WHERE id = 'ii-1'")
      .get();
    expect(item).toEqual({ tax_id: "t-vat", tax_rate: 20, tax_amount: 20 });
    expect(db.query("SELECT COUNT(*) AS n FROM invoice_item_taxes").get()).toEqual({ n: 0 });
  });

  test("version 43 adds the customer's contact person, empty for existing customers", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      ALTER TABLE customers DROP COLUMN contact_person;
      INSERT INTO customers (id, name) VALUES ('c-old', 'Old Customer Ltd');
      DELETE FROM schema_migrations WHERE version >= 43;
    `);
    runWith(db, () => runMigrations());
    const row = db.query("SELECT name, contact_person FROM customers WHERE id = 'c-old'").get();
    expect(row).toEqual({ name: "Old Customer Ltd", contact_person: null });
  });

  test("version 42 stores onboarding's date formats the way Settings lists them", () => {
    runWith(db, () => runMigrations());
    for (const [saved, expected] of [
      ["dd.MM.yyyy", "DD.MM.YYYY"],
      ["dd/MM/yyyy", "DD/MM/YYYY"],
      ["dd-MM-yyyy", "DD-MM-YYYY"],
      ["MM/dd/yyyy", "MM/DD/YYYY"],
      ["yyyy-MM-dd", "YYYY-MM-DD"],
      ["DD.MM.YYYY", "DD.MM.YYYY"],
    ]) {
      db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('date_format', ?)", [saved]);
      db.run("DELETE FROM schema_migrations WHERE version >= 42");
      runWith(db, () => runMigrations());
      const row = db.query("SELECT value FROM settings WHERE key = 'date_format'").get();
      expect(row).toEqual({ value: expected });
    }
  });

  test("version 41 marks the tax definition with the typed default rate", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      INSERT INTO tax_definitions (id, name, rate, is_default, is_active) VALUES
        ('t-off', 'A old 19', 19, 0, 0), ('t-19', 'VAT 19', 19, 0, 1), ('t-7', 'VAT 7', 7, 0, 1);
      INSERT OR REPLACE INTO settings (key, value) VALUES ('default_tax_rate', '19');
      DELETE FROM schema_migrations WHERE version >= 41;
    `);
    runWith(db, () => runMigrations());
    const marked = db.query("SELECT id FROM tax_definitions WHERE is_default = 1").all();
    expect(marked).toEqual([{ id: "t-19" }]);
  });

  test("version 41 leaves a marked default alone", () => {
    runWith(db, () => runMigrations());
    db.exec(`
      INSERT INTO tax_definitions (id, name, rate, is_default, is_active) VALUES
        ('t-19', 'VAT 19', 19, 0, 1), ('t-7', 'VAT 7', 7, 1, 1);
      INSERT OR REPLACE INTO settings (key, value) VALUES ('default_tax_rate', '19');
      DELETE FROM schema_migrations WHERE version >= 41;
    `);
    runWith(db, () => runMigrations());
    const marked = db.query("SELECT id FROM tax_definitions WHERE is_default = 1").all();
    expect(marked).toEqual([{ id: "t-7" }]);
  });

  test("version 40 keeps the tags it copies and lets quotes have tags", () => {
    runWith(db, () => runMigrations());
    db.query("INSERT INTO tags (id, name) VALUES ('t40', 'Kept')").run();
    db.query(
      "INSERT INTO item_tags (tag_id, item_id, item_type) VALUES ('t40', 'inv-40', 'invoice')",
    ).run();
    db.exec("DELETE FROM schema_migrations WHERE version >= 40");
    runWith(db, () => runMigrations());

    const kept = db.query("SELECT item_type FROM item_tags WHERE item_id = 'inv-40'").get() as {
      item_type: string;
    } | null;
    expect(kept?.item_type).toBe("invoice");
    db.query(
      "INSERT INTO item_tags (tag_id, item_id, item_type) VALUES ('t40', 'q-40', 'quote')",
    ).run();
    expect(() =>
      db
        .query(
          "INSERT INTO item_tags (tag_id, item_id, item_type) VALUES ('t40', 'x-40', 'expense')",
        )
        .run(),
    ).toThrow();
  });

  test("version 36 gives every user a session version of 0", () => {
    runWith(db, () => runMigrations());
    const col = db
      .query(
        "SELECT dflt_value, \"notnull\" AS nn FROM pragma_table_info('users') WHERE name = 'session_version'",
      )
      .get() as { dflt_value: string; nn: number } | null;
    expect(col?.dflt_value).toBe("0");
    expect(col?.nn).toBe(1);
  });

  test("version 37 hashes reset tokens that were stored raw", () => {
    runWith(db, () => runMigrations());
    db.exec("DELETE FROM schema_migrations WHERE version >= 37");
    db.exec("DELETE FROM password_reset_tokens");
    db.exec("INSERT OR IGNORE INTO users (id, username, password_hash) VALUES ('rt', 'rt', 'x')");
    db.query(
      "INSERT INTO password_reset_tokens (token, user_id, expires_at) VALUES ('raw-token', 'rt', '2999-01-01')",
    ).run();
    runWith(db, () => runMigrations());
    const row = db.query("SELECT token FROM password_reset_tokens").get() as { token: string };
    expect(row.token).toBe(createHash("sha256").update("raw-token").digest("hex"));
  });

  test("version 45 turns the sample data's quarterly schedule into every third month", () => {
    runWith(db, () => runMigrations());
    db.exec("DELETE FROM schema_migrations WHERE version >= 45");
    db.exec(`
      INSERT INTO customers (id, name) VALUES ('rc', 'Nordic');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date) VALUES ('ri', 'INV-1', 'rc', '2026-12-07');
      INSERT INTO recurring_invoices (id, customer_id, template_invoice_id, frequency, interval_value, next_run_date)
        VALUES ('r1', 'rc', 'ri', 'quarterly', 1, '2027-01-14'), ('r2', 'rc', 'ri', 'monthly', 1, '2027-01-14');
    `);

    runWith(db, () => runMigrations());

    expect(
      db.query("SELECT id, frequency, interval_value FROM recurring_invoices ORDER BY id").all(),
    ).toEqual([
      { id: "r1", frequency: "monthly", interval_value: 3 },
      { id: "r2", frequency: "monthly", interval_value: 1 },
    ]);
  });

  test("version 35 adds the service date columns to an existing invoice", () => {
    runWith(db, () => runMigrations());
    db.exec("DELETE FROM schema_migrations WHERE version >= 35");
    db.exec("ALTER TABLE invoices DROP COLUMN service_date");
    db.exec("ALTER TABLE invoices DROP COLUMN service_period_start");
    db.exec("ALTER TABLE invoices DROP COLUMN service_period_end");
    db.run("INSERT INTO customers (id, name) VALUES ('c1', 'Kunde GmbH')");
    db.run(
      "INSERT INTO invoices (id, invoice_number, customer_id, issue_date) VALUES ('i1', 'RE-1', 'c1', '2026-11-07')",
    );

    runWith(db, () => runMigrations());

    const row = db
      .query(
        "SELECT invoice_number, service_date, service_period_start, service_period_end FROM invoices WHERE id = 'i1'",
      )
      .get() as Record<string, string | null>;
    expect(row).toEqual({
      invoice_number: "RE-1",
      service_date: null,
      service_period_start: null,
      service_period_end: null,
    });
  });

  test("the reduced-rate VAT category AA becomes S (EN 16931)", () => {
    runWith(db, () => runMigrations());
    db.exec("DELETE FROM schema_migrations WHERE version >= 34");
    db.run(
      "INSERT INTO tax_definitions (id, name, rate, category_code) VALUES ('t7', 'USt 7 %', 7, 'AA')",
    );
    runWith(db, () => runMigrations());
    const row = db.query("SELECT category_code FROM tax_definitions WHERE id = 't7'").get() as {
      category_code: string;
    };
    expect(row.category_code).toBe("S");
  });

  test("customer_payment_methods has the expected shape", () => {
    runWith(db, () => runMigrations());
    const cols = (
      db.query("SELECT name FROM pragma_table_info('customer_payment_methods')").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    for (const c of [
      "id",
      "customer_id",
      "gateway",
      "gateway_customer_id",
      "gateway_method_id",
      "brand",
      "last4",
      "exp_month",
      "exp_year",
      "is_default",
      "consent_text",
      "consent_at",
      "created_at",
    ]) {
      expect(cols).toContain(c);
    }
  });

  test("auto_bill_attempts has the expected shape", () => {
    runWith(db, () => runMigrations());
    const cols = (
      db.query("SELECT name FROM pragma_table_info('auto_bill_attempts')").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    for (const c of [
      "id",
      "invoice_id",
      "recurring_id",
      "payment_method_id",
      "attempt_no",
      "status",
      "gateway_reference",
      "error_code",
      "error_message",
      "next_retry_at",
      "created_at",
    ]) {
      expect(cols).toContain(c);
    }
  });

  test("payments dedupe index exists", () => {
    runWith(db, () => runMigrations());
    const idx = db
      .query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get("ux_payments_invoice_reference") as { name: string } | null;
    expect(idx).toBeTruthy();
  });

  test("migration 30 dedupes duplicate (invoice_id, reference) payments, keeping the older row", () => {
    // Run the full chain once (this already applies migration 30 against an
    // empty payments table). To prove the dedupe branch itself, roll back
    // just that migration's effects, seed dirty data, then let runMigrations()
    // re-apply version 30 against it.
    runWith(db, () => runMigrations());
    db.exec("DROP INDEX IF EXISTS ux_payments_invoice_reference");
    db.exec("DELETE FROM schema_migrations WHERE version >= 30");

    db.exec(`
      INSERT INTO customers (id, name) VALUES ('cust1', 'Test Co');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date)
        VALUES ('inv1', 'INV-0001', 'cust1', '2026-01-01');
    `);

    // Two payments sharing (invoice_id, reference): a genuine duplicate pair
    // from, e.g., a retried webhook. pay-old is inserted first so it holds
    // the lower rowid and must be the one the dedupe keeps.
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-old', 'inv1', 100, '2026-01-01', 'ref-dup')
    `).run();
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-new', 'inv1', 100, '2026-01-02', 'ref-dup')
    `).run();
    // Control row: different reference, must survive untouched.
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-control', 'inv1', 50, '2026-01-03', 'ref-control')
    `).run();
    // Two rows with a NULL reference. The index is partial (WHERE reference
    // IS NOT NULL) and the DELETE also filters on reference IS NOT NULL, so
    // neither should ever be considered a duplicate of the other.
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-null-a', 'inv1', 25, '2026-01-04', NULL)
    `).run();
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-null-b', 'inv1', 25, '2026-01-05', NULL)
    `).run();

    const rowidOf = (id: string) =>
      (db.query("SELECT rowid as r FROM payments WHERE id = ?").get(id) as { r: number }).r;
    const oldRowid = rowidOf("pay-old");
    const newRowid = rowidOf("pay-new");
    expect(oldRowid).toBeLessThan(newRowid);

    const warnSpy = spyOn(logger, "warn");
    runWith(db, () => runMigrations());

    // Exactly one of the duplicate pair remains, and it is the older row.
    const dupRows = db.query("SELECT id FROM payments WHERE reference = 'ref-dup'").all() as {
      id: string;
    }[];
    expect(dupRows.length).toBe(1);
    expect(dupRows[0].id).toBe("pay-old");

    // The control row is untouched.
    const control = db.query("SELECT id FROM payments WHERE id = 'pay-control'").get() as {
      id: string;
    } | null;
    expect(control?.id).toBe("pay-control");

    // Both NULL-reference rows survive untouched.
    const nullRows = db.query("SELECT id FROM payments WHERE reference IS NULL").all() as {
      id: string;
    }[];
    expect(nullRows.map((r) => r.id).sort()).toEqual(["pay-null-a", "pay-null-b"]);

    // The unique index is (re-)created.
    const idx = db
      .query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get("ux_payments_invoice_reference") as { name: string } | null;
    expect(idx?.name).toBe("ux_payments_invoice_reference");

    // The migration logged the removal with the correct count.
    expect(warnSpy).toHaveBeenCalledWith(
      { removed: 1 },
      "Removed duplicate payment rows before adding the reference index",
    );
    warnSpy.mockRestore();
  });

  test("migration 30 recalculates amount_paid for an invoice whose dedupe destroyed a genuine partial payment", () => {
    // Two GENUINE partial payments on the same invoice, both tagged with the
    // same free text reference ("cash") because that is all the user typed
    // into the manual payment endpoint. The dedupe cannot tell this apart
    // from a retried webhook and still has to remove one to satisfy the
    // unique index, but afterwards invoices.amount_paid must reflect the rows
    // that actually survived, not the stale pre-dedupe total.
    runWith(db, () => runMigrations());
    db.exec("DROP INDEX IF EXISTS ux_payments_invoice_reference");
    db.exec("DELETE FROM schema_migrations WHERE version >= 30");

    db.exec(`
      INSERT INTO customers (id, name) VALUES ('cust2', 'Recalc Co');
      INSERT INTO invoices (id, invoice_number, customer_id, issue_date, status, total, amount_paid)
        VALUES ('inv2', 'INV-0002', 'cust2', '2026-01-01', 'partially_paid', 300, 120);
    `);

    // pay-cash-1 (50) and pay-cash-2 (70) are two real payments, correctly
    // summed into the invoice's seeded amount_paid of 120 before migration.
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-cash-1', 'inv2', 50, '2026-01-01', 'cash')
    `).run();
    db.query(`
      INSERT INTO payments (id, invoice_id, amount, payment_date, reference)
      VALUES ('pay-cash-2', 'inv2', 70, '2026-01-05', 'cash')
    `).run();

    const warnSpy = spyOn(logger, "warn");
    runWith(db, () => runMigrations());

    // The dedupe kept the older row and removed the newer one, exactly like
    // the existing dedupe test, even though both were genuine payments.
    const remaining = db.query("SELECT id FROM payments WHERE invoice_id = 'inv2'").all() as {
      id: string;
    }[];
    expect(remaining.map((r) => r.id)).toEqual(["pay-cash-1"]);

    // amount_paid must now match the SUM of the surviving rows (50), not the
    // stale pre-dedupe value (120) the invoice was seeded with, and status
    // must be recalculated the same way the app would.
    const invoice = db
      .query("SELECT amount_paid, status FROM invoices WHERE id = 'inv2'")
      .get() as { amount_paid: number; status: string };
    expect(invoice.amount_paid).toBe(50);
    expect(invoice.status).toBe("partially_paid");

    // The removed row's invoice_id, reference and amount are logged, not just
    // a count, so an operator can reconcile a genuine payment the dedupe had
    // to remove.
    expect(warnSpy).toHaveBeenCalledWith(
      { removedRows: [{ invoice_id: "inv2", reference: "cash", amount: 70 }] },
      "Duplicate payment rows removed by migration 30, reconcile manually if any were genuine partial payments",
    );
    warnSpy.mockRestore();
  });
});
