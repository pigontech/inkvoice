import { Eye } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { type SaveStatus, SaveStatusIndicator } from "@/components/shared/SaveStatusIndicator";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";

interface FormToolbarProps {
  title: string;
  /** The document's status, such as Draft. */
  statusLabel: string;
  saveStatus: SaveStatus;
  lastSavedAt: number | null;
  /** The formatted total. */
  total: string;
  onPreview: () => void;
  /** Discard, save and send; shown here from md up, in the bottom bar on phones. */
  actions: ReactNode;
}

/**
 * Title, save state, the total and the actions, in view while the form scrolls
 * (from md up). The negative inset cancels main's padding, which sticky offsets
 * are measured from.
 */
export function FormToolbar({
  title,
  statusLabel,
  saveStatus,
  lastSavedAt,
  total,
  onPreview,
  actions,
}: FormToolbarProps) {
  const { t } = useTranslation();
  return (
    <div className="z-20 -mx-4 -mt-4 mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-background/95 px-4 py-3 backdrop-blur md:sticky md:-top-5 md:-mx-6 md:-mt-5 md:px-6">
      <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">{title}</h1>
      <span className="inline-flex h-[22px] items-center rounded-[4px] bg-muted px-2 text-xs font-medium text-muted-foreground">
        {statusLabel}
      </span>
      <SaveStatusIndicator status={saveStatus} lastSavedAt={lastSavedAt} />
      <div className="ml-auto flex items-center gap-2">
        <span className="hidden text-sm text-muted-foreground md:inline">
          {t("common.total")}{" "}
          <strong className="font-semibold text-foreground tabular-nums">{total}</strong>
        </span>
        <Button
          type="button"
          variant="outline"
          onClick={onPreview}
          aria-label={t("invoice_form.preview")}
          className="@min-[1080px]/page:hidden"
        >
          <Eye className="h-4 w-4" />
          <span className="hidden sm:inline">{t("invoice_form.preview")}</span>
        </Button>
        <div className="hidden items-center gap-2 md:flex">{actions}</div>
      </div>
    </div>
  );
}

/** Phones: the total and the actions stay at the bottom of the screen. */
export function PhoneActionBar({ total, children }: { total: string; children: ReactNode }) {
  const { t } = useTranslation();

  // Floating buttons, such as feedback, move above the bar while it is shown.
  useEffect(() => {
    document.body.dataset.bottomBar = "";
    return () => {
      delete document.body.dataset.bottomBar;
    };
  }, []);

  return (
    <div className="sticky -bottom-6 z-20 -mx-4 -mb-6 mt-6 flex items-center gap-2 border-t border-border bg-card px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden">
      <div className="min-w-0 flex-1">
        <div className="text-xs text-muted-foreground">{t("common.total")}</div>
        <div className="text-lg leading-6 font-bold tabular-nums">{total}</div>
      </div>
      {children}
    </div>
  );
}
