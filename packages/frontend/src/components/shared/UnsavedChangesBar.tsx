import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBottomBar } from "@/hooks/use-bottom-bar";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface UnsavedChangesBarProps {
  /** Shown only while there is something to save. */
  show: boolean;
  saving: boolean;
  onDiscard: () => void;
  onSave: () => void;
  /** In a full-height flex column, "mt-auto" keeps the bar at the bottom of a short page. */
  className?: string;
}

/**
 * The bar at the bottom of a page whose fields save together: it appears once
 * a field changes and offers Discard and Save. The negative insets cancel
 * main's padding, which sticky offsets are measured from.
 */
export function UnsavedChangesBar({
  show,
  saving,
  onDiscard,
  onSave,
  className = "mt-6",
}: UnsavedChangesBarProps) {
  const { t } = useTranslation();
  useBottomBar(show);
  if (!show) return null;
  return (
    <div
      className={cn(
        "sticky -bottom-6 z-20 -mx-4 -mb-6 flex items-center gap-3 border-t border-border bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:-bottom-20 md:-mx-6 md:-mb-20 md:px-6",
        className,
      )}
    >
      <p role="status" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-warning" />
        <span className="truncate">{t("common.unsaved_changes")}</span>
      </p>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button type="button" variant="outline" onClick={onDiscard} disabled={saving}>
          {t("common.discard")}
        </Button>
        <Button type="button" onClick={onSave} disabled={saving}>
          {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {saving ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </div>
  );
}
