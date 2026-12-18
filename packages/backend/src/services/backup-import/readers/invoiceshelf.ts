// InvoiceShelf (InvoiceShelf/InvoiceShelf), the maintained fork of Crater
// 6.0.6. Versions 1.x and 2.x keep Crater's schema; 3.x links payments to
// invoices through a payment_allocations table instead of payments.invoice_id
// (later renamed customer_payments and customer_payment_allocations) and adds
// credit notes to the invoices table.

import type { SourceInfo } from "../model";
import type { ParsedDump } from "../sql-dump";
import { tableName } from "./crater-family";

/** Migrations only InvoiceShelf has: its own version steps and the 3.x rework. */
const INVOICESHELF_MIGRATION =
  /(^|\d_)update_version_\d+$|replace_crater_type|upgrade_to_v3|consolidate_base_schema|replace_payment_invoice_with_allocations|rename_customer_payment_storage/;

export function isInvoiceShelfBackup(migrations: string[]): boolean {
  return migrations.some((m) => INVOICESHELF_MIGRATION.test(m));
}

export function invoiceShelfInfo(
  dump: ParsedDump,
  version: string | null,
  migrations: string[],
): SourceInfo {
  const paymentColumns = dump.tables.get(tableName(dump, "payments"))?.columns ?? [];
  const allocations =
    dump.allTables.has(tableName(dump, "payment_allocations")) &&
    !paymentColumns.includes("invoice_id");
  return {
    app: "invoiceshelf",
    version,
    paymentShape: allocations ? "allocations" : "invoice_column",
    dialect: dump.dialect,
    migrationCount: migrations.length,
  };
}
