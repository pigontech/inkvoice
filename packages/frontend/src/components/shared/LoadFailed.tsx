import { ApiError, isUnreachable } from "@/api/client";
import { NotFound } from "@/components/shared/NotFound";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";

/** Whether an error says that there is no such record, and not that it could not be read. */
export const isNotFound = (error: unknown) =>
  error instanceof ApiError && error.status === 404 && !isUnreachable(error);

/** In place of a page whose record could not be read. */
export function LoadFailed({ error }: { error?: unknown }) {
  const { t } = useTranslation();
  if (isNotFound(error)) return <NotFound />;
  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4" role="alert">
      <p className="max-w-md text-center text-muted-foreground">{t("common.load_failed")}</p>
      <Button type="button" onClick={() => window.location.reload()}>
        {t("common.retry")}
      </Button>
    </div>
  );
}

/** What a page shows until its record is there. `error` is set once it does not come. */
export function RecordPending({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (error) return <LoadFailed error={error} />;
  return (
    <div className="flex justify-center py-12" role="status">
      <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
      <span className="sr-only">{t("common.loading")}</span>
    </div>
  );
}
