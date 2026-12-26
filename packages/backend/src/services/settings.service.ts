import { getDb } from "../database/connection";

// Internal catalog bookkeeping (cache blobs and fetch timestamps) lives in the
// settings table but is not user-facing; handing it to the frontend would have
// browsers cache potentially large JSON blobs, and exports have no use for it.
// plugin_catalog_url is a real setting and stays visible.
const INTERNAL_SETTINGS = new Set([
  "plugin_catalog_cache",
  "plugin_catalog_synced_at",
  "plugin_catalog_votes",
  "plugin_catalog_votes_at",
  // Install-local secret behind the opaque vote identity. Never leaves the
  // server; handing it to a browser would let anyone mint another install's
  // vote identities.
  "plugin_vote_secret",
  // Update-check bookkeeping (see update-check.service.ts).
  "update_check_cache",
  // Release notes for the What's new panel (see release-notes.service.ts).
  "release_notes_cache",
  // The latest run of the statement schedule (see statement-schedule.service.ts).
  "statement_last_run",
  // The last day the invoice reminders ran (see reminder.service.ts).
  "reminder_last_run",
]);

export function isInternalSetting(key: string): boolean {
  return INTERNAL_SETTINGS.has(key);
}

export function stripInternalSettings(data: Record<string, string>): Record<string, string> {
  const visible: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!INTERNAL_SETTINGS.has(key)) visible[key] = value;
  }
  return visible;
}

export function getAllSettings(): Record<string, string> {
  const db = getDb();
  const rows = db.query("SELECT key, value FROM settings").all() as {
    key: string;
    value: string;
  }[];
  const result: Record<string, string> = {};
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result;
}

// What everyone who works in the app needs from Settings: the currency, the
// formats, what a new invoice, quote or mileage expense starts with, whether a recorded payment
// emails the customer unless they say otherwise, and the country the invoice
// form goes by. GET /settings is for owners and Admins, so the other roles read
// these. Documents print most of them anyway; never add a credential or
// anything only an admin should see.
const WORKSPACE_DEFAULTS = [
  "currency",
  "base_currency",
  "exchange_rate_auto_fetch",
  "locale",
  "date_format",
  "number_format",
  "fiscal_year_start_month",
  "prices_include_tax",
  "default_payment_terms",
  "default_notes",
  "default_quote_validity_days",
  "default_quote_notes",
  "markdown_enabled",
  "payment_confirmation_enabled",
  "company_country",
  "mileage_unit",
  "french_operation_kind",
  "mileage_rate",
] as const;

/** The settings every signed-in user may read, as stored. */
export function getWorkspaceDefaults(): Record<string, string> {
  const all = getAllSettings();
  return Object.fromEntries(
    WORKSPACE_DEFAULTS.flatMap((key) => (all[key] === undefined ? [] : [[key, all[key]]])),
  );
}

export function updateSettings(settings: Record<string, string>): void {
  const db = getDb();
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))",
  );
  for (const [key, value] of Object.entries(settings)) {
    stmt.run(key, value);
  }
}

export function getSetting(key: string): string | null {
  const db = getDb();
  const row = db.query("SELECT value FROM settings WHERE key = ?").get(key) as {
    value: string;
  } | null;
  return row?.value ?? null;
}

// The color themes of the web app. Code says "palette" because "theme" already
// means light or dark. The ids are shared with the frontend
// (hooks/use-palette.ts) and published before sign-in, so never rename one.
export const PALETTES = ["classic", "highlighter", "classic-high-contrast"] as const;
export type Palette = (typeof PALETTES)[number];

/** What an install shows until an admin picks something else: the blue look. */
export const BUILT_IN_PALETTE: Palette = "classic";

/** The palette this install gives everyone who has not picked their own. */
export function getDefaultPalette(): Palette {
  const stored = getSetting("default_palette");
  return PALETTES.find((id) => id === stored) ?? BUILT_IN_PALETTE;
}
