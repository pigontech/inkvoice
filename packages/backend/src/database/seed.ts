import crypto from "node:crypto";
import { BUNDLED_TEMPLATE_HISTORY } from "../services/builtin-template-history";
import {
  BUILTIN_TEMPLATES,
  hashTemplateHtml,
  readTemplateFile,
} from "../services/builtin-templates";
import { updateSettings } from "../services/settings.service";
import { allowsDevDefaults, DEFAULT_ADMIN_PASS, getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import { hashPassword, verifyPassword } from "../utils/password";
import { getDb } from "./connection";
import { seedDemoData } from "./demo-data";

export { seedDemoData };

/**
 * Company profile for a public demo instance. A visitor signing in should land
 * on a populated dashboard, not the first-run wizard, so onboarding is marked
 * done and every field the dashboard, invoice list and PDFs render is filled
 * in with a plausible business.
 *
 * Currency and locale are pinned rather than left to the defaults because the
 * demo invoices in `seedDemoData` are USD.
 */
const DEMO_SETTINGS: Record<string, string> = {
  onboarding_completed: "true",
  company_name: "Northwind Studio",
  company_email: "billing@northwindstudio.com",
  company_phone: "+1-555-0142",
  // Empty, so documents print the address fields below.
  company_address: "",
  company_street: "1200 Harbor View Drive, Suite 300",
  company_city: "Seattle",
  company_state: "WA",
  company_postal_code: "98101",
  company_country: "US",
  company_tax_id: "88-1234567",
  // A US account has no IBAN, so its bank block is typed text.
  company_bank_details: "Cascade Bank\nAccount: 0042 1188 0031\nSWIFT: CASCUS33",
  // EUR account for European clients. The standard documentation IBAN, so
  // e-invoices and EPC QR codes have bank details without naming a real account.
  company_iban: "DE89370400440532013000",
  company_bic: "COBADEFFXXX",
  currency: "USD",
  base_currency: "USD",
  locale: "en-US",
  default_notes: "Thank you for your business. Payment is due within 30 days.",
  // E-invoices for the EU customers that ask for them (XRechnung, ZUGFeRD/Factur-X, PEPPOL).
  einvoice_enabled: "true",
  // Lists and bold text in the notes, and trips at the US rate for business miles.
  markdown_enabled: "true",
  mileage_unit: "mi",
  mileage_rate: "0.725",
};

/** Whether `html` is exactly a version of built-in `name` that some release bundled. */
function isBundledVersion(name: string, html: string): boolean {
  const hash = hashTemplateHtml(html);
  if (BUNDLED_TEMPLATE_HISTORY[name]?.includes(hash)) return true;
  return !!getDb()
    .query("SELECT 1 FROM builtin_template_versions WHERE name = ? AND sha256 = ?")
    .get(name, hash);
}

/**
 * Brings the built-in templates in line with the bundled files on every boot.
 * Missing ones are inserted. An existing one moves to the bundled HTML only
 * while its HTML is a version some release bundled: the template editor saves
 * edits to built-ins, and an edit must survive upgrades. "Reset to default"
 * saves the bundled HTML, so a reset template counts as unedited again.
 */
function seedBuiltinTemplates(): void {
  const db = getDb();

  for (const tmpl of BUILTIN_TEMPLATES) {
    const html = readTemplateFile(tmpl.file);
    // Recorded even when the edit below is kept: a user who later resets the
    // template gets this HTML, and the next release must still recognize it.
    db.run("INSERT OR IGNORE INTO builtin_template_versions (name, sha256) VALUES (?, ?)", [
      tmpl.name,
      hashTemplateHtml(html),
    ]);
    const existing = db
      .query("SELECT id, html_content FROM templates WHERE type = 'builtin' AND name = ?")
      .get(tmpl.name) as { id: string; html_content: string } | null;

    if (existing) {
      if (existing.html_content !== html) {
        if (isBundledVersion(tmpl.name, existing.html_content)) {
          db.run(
            "UPDATE templates SET html_content = ?, updated_at = datetime('now') WHERE id = ?",
            [html, existing.id],
          );
          logger.info({ template: tmpl.name }, "Updated builtin template");
        } else {
          logger.info({ template: tmpl.name }, "Kept edited builtin template");
        }
      }
    } else {
      const id = crypto.randomBytes(16).toString("hex");
      db.run(
        "INSERT INTO templates (id, name, description, html_content, css_content, type, is_default) VALUES (?, ?, ?, ?, ?, 'builtin', ?)",
        [id, tmpl.name, tmpl.description, html, "", tmpl.isDefault ? 1 : 0],
      );
      logger.info({ template: tmpl.name }, "Created builtin template");
    }
  }

  // Remove old "Default" builtin template if it exists, reassigning any references
  const oldDefault = db
    .query("SELECT id FROM templates WHERE type = 'builtin' AND name = 'Default'")
    .get() as { id: string } | null;
  if (oldDefault) {
    const inkvoice = db
      .query("SELECT id FROM templates WHERE type = 'builtin' AND name = 'Inkvoice'")
      .get() as { id: string } | null;
    if (inkvoice) {
      db.run("UPDATE invoices SET template_id = ? WHERE template_id = ?", [
        inkvoice.id,
        oldDefault.id,
      ]);
      db.run("UPDATE quotes SET template_id = ? WHERE template_id = ?", [
        inkvoice.id,
        oldDefault.id,
      ]);
    }
    db.run("DELETE FROM templates WHERE id = ?", [oldDefault.id]);
    logger.info("Removed old 'Default' builtin template.");
  }

  // Ensure at least one template is default
  const hasDefault = db
    .query("SELECT COUNT(*) as count FROM templates WHERE is_default = 1")
    .get() as { count: number };
  if (hasDefault.count === 0) {
    const inkvoice = db
      .query("SELECT id FROM templates WHERE type = 'builtin' AND name = 'Inkvoice'")
      .get() as { id: string } | null;
    if (inkvoice) {
      db.run("UPDATE templates SET is_default = 1 WHERE id = ?", [inkvoice.id]);
    }
  }
}

/**
 * An install created before the first-boot check may still have an admin who
 * signs in with the default password. Say so loudly at every boot; changing
 * it is one visit to the Users page.
 */
async function warnAboutDefaultAdminPassword(): Promise<void> {
  const admins = getDb()
    .query("SELECT username, password_hash FROM users WHERE is_admin = 1 AND is_active = 1")
    .all() as { username: string; password_hash: string }[];
  for (const admin of admins) {
    if (await verifyPassword(DEFAULT_ADMIN_PASS, admin.password_hash)) {
      logger.error(
        { username: admin.username },
        "SECURITY: this admin account still uses the default password. Change it under Users now.",
      );
    }
  }
}

export async function seed(): Promise<void> {
  const db = getDb();
  const env = getEnv();

  // Seed admin user if no users exist
  const userCount = db.query("SELECT COUNT(*) as count FROM users").get() as { count: number };
  const devDefaults = env.DEMO_MODE || allowsDevDefaults();
  if (userCount.count === 0) {
    // A published compose file or a bare `docker run` that leaves ADMIN_PASS
    // empty would otherwise hand the Owner account to anyone who tries the
    // documented default. Refuse to boot instead, like a missing JWT_SECRET.
    if (!devDefaults && env.ADMIN_PASS === DEFAULT_ADMIN_PASS) {
      throw new Error(
        "FATAL: set ADMIN_PASS to the password the first admin account should have (it is only read when the database is created)",
      );
    }
    const id = crypto.randomBytes(16).toString("hex");
    const passwordHash = await hashPassword(env.ADMIN_PASS);
    // Explicit role: the user_role migration upgrades pre-existing admins to
    // Owner, but on a fresh DB it runs before this seed — without this the
    // admin would fall back to the column default ('Viewer').
    db.run(
      "INSERT INTO users (id, username, password_hash, is_admin, is_active, role) VALUES (?, ?, ?, 1, 1, 'Owner')",
      [id, env.ADMIN_USER, passwordHash],
    );
    logger.info({ username: env.ADMIN_USER }, "Admin user created");
  } else if (!devDefaults) {
    await warnAboutDefaultAdminPassword();
  }

  // Seed default settings
  const settingsCount = db.query("SELECT COUNT(*) as count FROM settings").get() as {
    count: number;
  };
  if (settingsCount.count === 0) {
    const defaults: [string, string][] = [
      ["company_name", "My Company"],
      ["company_email", ""],
      ["company_phone", ""],
      ["company_address", ""],
      ["company_tax_id", ""],
      ["company_logo", ""],
      ["currency", "USD"],
      // Empty: reports use the default currency until one is chosen.
      ["base_currency", ""],
      ["exchange_rate_auto_fetch", "false"],
      ["tax_label", "Tax"],
      ["invoice_number_pattern", "INV-{YYYY}-{SEQ4}"],
      ["quote_number_pattern", "QT-{YYYY}-{SEQ4}"],
      ["proforma_number_pattern", "PRO-{YYYY}-{SEQ4}"],
      ["credit_note_number_pattern", "CN-{YYYY}-{SEQ4}"],
      ["default_payment_terms", "Net 30"],
      ["default_notes", ""],
      ["locale", "en-US"],
      ["date_format", "YYYY-MM-DD"],
      ["number_format", "1,000.00"],
      ["fiscal_year_start_month", "1"],
      ["public_url", ""],
      ["pdf_qr_code_enabled", "false"],
      ["pdf_epc_qr_enabled", "false"],
      ["company_country", ""],
      ["einvoice_format", "zugferd"],
      ["einvoice_enabled", "false"],
      ["einvoice_attach_pdf", "true"],
      ["einvoice_kleinunternehmer", "false"],
      ["company_peppol_scheme", "0208"],
    ];
    const stmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
    for (const [key, value] of defaults) {
      stmt.run(key, value);
    }
    logger.info("Default settings created.");
  } else {
    // Backfill any newly-added default keys for existing installs.
    const newDefaults: [string, string][] = [
      ["public_url", ""],
      ["pdf_qr_code_enabled", "false"],
      ["pdf_epc_qr_enabled", "false"],
      ["company_country", ""],
      ["einvoice_format", "zugferd"],
      ["einvoice_enabled", "false"],
      ["einvoice_attach_pdf", "true"],
      ["einvoice_kleinunternehmer", "false"],
      ["company_peppol_scheme", "0208"],
      ["quote_number_pattern", "QT-{YYYY}-{SEQ4}"],
      ["proforma_number_pattern", "PRO-{YYYY}-{SEQ4}"],
      ["credit_note_number_pattern", "CN-{YYYY}-{SEQ4}"],
    ];
    const stmt = db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)");
    for (const [key, value] of newDefaults) stmt.run(key, value);
  }

  // Overlay the demo company profile. Applied on every seed rather than only on
  // a fresh database so that a restart always restores the showcase, including
  // on a demo that was first provisioned before this existed. Runs ahead of the
  // tax seeding below so that step sees `company_country`. Never reached by a
  // self-hosted install.
  if (env.DEMO_MODE) {
    updateSettings(DEMO_SETTINGS);
    logger.info({ company: DEMO_SETTINGS.company_name }, "Demo company profile applied");
  }

  // Seed default tax definition
  const taxCount = db.query("SELECT COUNT(*) as count FROM tax_definitions").get() as {
    count: number;
  };
  if (taxCount.count === 0) {
    // Prefer German VAT presets when the locale/country points at Germany,
    // otherwise fall back to a generic "No Tax" definition (existing behavior).
    const country = (
      (
        db.query("SELECT value FROM settings WHERE key = 'company_country'").get() as {
          value: string;
        } | null
      )?.value || ""
    ).toUpperCase();
    const locale = (
      (
        db.query("SELECT value FROM settings WHERE key = 'locale'").get() as {
          value: string;
        } | null
      )?.value || ""
    ).toLowerCase();
    const german = country === "DE" || locale.startsWith("de");

    if (german) {
      const presets: [string, number, string, string, number][] = [
        ["Umsatzsteuer 19% (Standard)", 19, "S", "Umsatzsteuer regelsatz", 1],
        ["Umsatzsteuer 7 % (ermäßigt)", 7, "S", "Ermäßigter Steuersatz (z. B. Lebensmittel)", 0],
        ["Umsatzsteuer 0 %", 0, "Z", "Steuerfreie Lieferungen (z. B. innergemeinschaftlich)", 0],
        ["Steuerbefreit (§ 4 UStG)", 0, "E", "Steuerbefreite Leistungen", 0],
      ];
      const stmt = db.prepare(
        "INSERT INTO tax_definitions (id, name, rate, description, category_code, is_default, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
      );
      for (const [name, rate, code, desc, isDefault] of presets) {
        stmt.run(crypto.randomBytes(16).toString("hex"), name, rate, desc, code, isDefault);
      }
      logger.info("German VAT presets created (19 %/7 %/0 %/exempt).");
    } else {
      const id = crypto.randomBytes(16).toString("hex");
      db.run(
        "INSERT INTO tax_definitions (id, name, rate, description, is_default, is_active) VALUES (?, ?, ?, ?, 1, 1)",
        [id, "No Tax", 0, "No tax applied"],
      );
      logger.info("Default tax definition created.");
    }
  }

  // Seed product categories
  for (const name of ["service", "goods", "subscription", "other"]) {
    db.run(
      "INSERT OR IGNORE INTO product_categories (id, name, is_builtin) VALUES (lower(hex(randomblob(16))), ?, 1)",
      [name],
    );
  }

  // Seed product units
  for (const [name, symbol] of [
    ["piece", "pc"],
    ["hour", "hr"],
    ["day", "d"],
    ["kg", "kg"],
    ["meter", "m"],
    ["lump_sum", "ls"],
  ] as const) {
    db.run(
      "INSERT OR IGNORE INTO product_units (id, name, symbol, is_builtin) VALUES (lower(hex(randomblob(16))), ?, ?, 1)",
      [name, symbol],
    );
  }

  // Seed/sync builtin templates (runs every startup to keep templates up-to-date)
  seedBuiltinTemplates();
}

/**
 * Seed the demo dataset at boot when there is nothing to show yet. Without this
 * a freshly provisioned demo container has the admin user but no invoices until
 * the first scheduled reset fires (24h by default).
 *
 * Guarded on an empty database so a restart never duplicates or clobbers what a
 * visitor has been doing, and on DEMO_MODE so self-hosted installs are
 * untouched. Returns whether it seeded.
 */
export function seedDemoDataIfEmpty(): boolean {
  if (!getEnv().DEMO_MODE) return false;

  const db = getDb();
  const { count } = db
    .query("SELECT (SELECT COUNT(*) FROM invoices) + (SELECT COUNT(*) FROM customers) AS count")
    .get() as { count: number };
  if (count > 0) return false;

  seedDemoData();
  return true;
}
