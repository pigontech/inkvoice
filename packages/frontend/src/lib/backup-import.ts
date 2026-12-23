import { ApiError, type BackupImportRefusal } from "@/api/client";
import type { TFunction } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatFileSize } from "@/lib/receipt-file";
import { formatNumber } from "@/lib/utils";

export interface BackupLimits {
  backup_import_bytes: number;
  backup_import_database_bytes: number;
}

// What a proxy in front of the server answers when the upload takes too long
// or the connection is gone.
const BROKEN_OFF = new Set([408, 499, 502, 504]);

/** Whether the backup never got through: fetch throws a TypeError when the connection breaks. */
export function uploadBrokeOff(err: unknown): boolean {
  if (err instanceof ApiError) return !err.code && BROKEN_OFF.has(err.status);
  return err instanceof TypeError;
}

/**
 * Why a backup is not imported: from the check before it is sent, from the
 * preview's refusal, or from an error the server answered.
 */
export function backupProblem(
  problem: BackupImportRefusal | ApiError,
  limits: BackupLimits | null,
  t: TFunction,
  locale: string,
): string {
  const size = (bytes: number) => ({ size: formatFileSize(bytes, locale) });
  if (limits && problem.code === "BACKUP_TOO_LARGE")
    return t("import.backup_too_large", size(limits.backup_import_bytes));
  if (limits && problem.code === "BACKUP_DATABASE_TOO_LARGE")
    return t("import.backup_database_too_large", size(limits.backup_import_database_bytes));
  if (problem instanceof ApiError) return formatApiError(problem, t);
  if (problem.code === "BACKUP_TOO_MANY_DOCUMENTS")
    return t("import.backup_too_many_documents", {
      documents: formatNumber(problem.documents as number),
      limit: formatNumber(problem.limit as number),
    });
  if (problem.code === "BACKUP_TOO_MANY_RECORDS")
    return t("import.backup_too_many_records", {
      records: formatNumber(problem.records as number),
      limit: formatNumber(problem.limit as number),
    });
  return formatApiError(new ApiError(problem.error, 409, undefined, problem.code), t);
}
