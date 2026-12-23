import { ApiError, type BackupImportRefusal } from "@/api/client";
import type { TFunction } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatFileSize } from "@/lib/receipt-file";
import { formatNumber } from "@/lib/utils";

export interface BackupLimits {
  backup_import_bytes: number;
  backup_import_database_bytes: number;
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
