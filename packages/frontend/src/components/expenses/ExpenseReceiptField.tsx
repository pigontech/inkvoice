import { Download, Loader2, Paperclip, Trash2, Upload } from "lucide-react";
import { useRef } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { formatFileSize, RECEIPT_ACCEPT } from "@/lib/receipt-file";
import { cn, getCurrentLocale } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  /** The attached file: one the server holds, or one chosen for an expense not saved yet. */
  file: { name: string; size: number } | null;
  /** Where the stored file opens and downloads; a file not uploaded yet has neither. */
  viewUrl?: string;
  downloadUrl?: string;
  /** May the user attach, replace and remove? Viewing needs no more than seeing the expense. */
  canEdit: boolean;
  busy?: boolean;
  onPick: (file: File) => void;
  onRemove: () => void;
}

/** The receipt file of an expense: its name to open it, download, replace and remove. */
export function ExpenseReceiptField({
  file,
  viewUrl,
  downloadUrl,
  canEdit,
  busy = false,
  onPick,
  onRemove,
}: Props) {
  const { t } = useTranslation();
  const isDemo = useSettingsStore((s) => s.settings.demo_mode === "true");
  const input = useRef<HTMLInputElement>(null);

  const picker = canEdit && !isDemo && (
    <input
      ref={input}
      type="file"
      accept={RECEIPT_ACCEPT}
      className="hidden"
      onChange={(e) => {
        const picked = e.target.files?.[0];
        // Cleared so choosing the same file again still fires.
        e.target.value = "";
        if (picked) onPick(picked);
      }}
    />
  );

  if (!file) {
    if (!canEdit)
      return <p className="text-sm text-muted-foreground">{t("expenses.no_receipt")}</p>;
    if (isDemo)
      return <p className="text-sm text-muted-foreground">{t("common.error_demo_uploads")}</p>;
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {picker}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Upload />}
          {t("expenses.receipt_upload")}
        </Button>
        <span className="text-xs text-muted-foreground">{t("expenses.receipt_hint")}</span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border px-3 py-2">
      {picker}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" />
        {viewUrl ? (
          <a
            href={viewUrl}
            target="_blank"
            rel="noreferrer"
            className="truncate text-sm font-medium underline-offset-4 hover:underline"
          >
            {file.name}
          </a>
        ) : (
          <span className="truncate text-sm font-medium">{file.name}</span>
        )}
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatFileSize(file.size, getCurrentLocale())}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {downloadUrl && (
          <a
            href={downloadUrl}
            className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}
            aria-label={t("expenses.receipt_download")}
            title={t("expenses.receipt_download")}
          >
            <Download />
          </a>
        )}
        {canEdit && (
          <>
            {!isDemo && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => input.current?.click()}
              >
                {busy ? <Loader2 className="animate-spin" /> : <Upload />}
                {t("expenses.receipt_replace")}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={onRemove}
              aria-label={t("expenses.receipt_remove")}
              title={t("expenses.receipt_remove")}
            >
              <Trash2 />
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
