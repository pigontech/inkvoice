// Crater (crater-invoice-inc/crater), 5.x and 6.x. Its last release is 6.0.6.
// Version 5.0 moved customers out of the users table; older backups are refused.

import type { SourceInfo } from "../model";
import type { ParsedDump } from "../sql-dump";

/** Crater's own version migrations ("update_crater_version_606", and one typo). */
const CRATER_MIGRATION = /(update_)?(crater|creater)_version_\d+$/;

export function isCraterBackup(migrations: string[]): boolean {
  return migrations.some((m) => CRATER_MIGRATION.test(m));
}

export function craterInfo(
  dump: ParsedDump,
  version: string | null,
  migrations: string[],
): SourceInfo {
  return {
    app: "crater",
    version,
    paymentShape: "invoice_column",
    dialect: dump.dialect,
    migrationCount: migrations.length,
  };
}
