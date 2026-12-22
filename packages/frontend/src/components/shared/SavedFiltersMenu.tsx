import { Bookmark, Check, Plus, Star, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { useTranslation } from "@/i18n";
import { presetRange } from "@/lib/date-range";
import { cn } from "@/lib/utils";

/**
 * A filter preset captures the URL segment / status, optional date range, and
 * optional search term. Customer filter is intentionally excluded — it usually
 * comes from a navigation context, not a saved view.
 */
export interface InvoiceFilterPreset {
  id: string;
  name: string;
  /** URL segment for status: "all", "draft", "sent", "overdue", etc. */
  segment: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  /** Only invoices marked as disputed. */
  disputed?: boolean;
}

export interface CurrentFilters {
  segment: string;
  date_from?: string;
  date_to?: string;
  search?: string;
  disputed?: boolean;
}

interface BuiltinPreset {
  id: string;
  nameKey: string;
  resolve: (now: Date) => CurrentFilters;
}

const BUILTIN_PRESETS: BuiltinPreset[] = [
  {
    id: "_builtin_drafts",
    nameKey: "saved_filters.preset_drafts",
    resolve: () => ({ segment: "draft" }),
  },
  {
    id: "_builtin_outstanding",
    nameKey: "saved_filters.preset_outstanding",
    resolve: () => ({ segment: "sent" }),
  },
  {
    id: "_builtin_overdue",
    nameKey: "saved_filters.preset_overdue",
    resolve: () => ({ segment: "overdue" }),
  },
  {
    id: "_builtin_disputed",
    nameKey: "saved_filters.preset_disputed",
    resolve: () => ({ segment: "all", disputed: true }),
  },
  {
    id: "_builtin_paid_this_month",
    nameKey: "saved_filters.preset_paid_this_month",
    // The same local-date month the date filter offers. (Months ignore the
    // fiscal year, so its start month does not matter here.)
    resolve: (now) => {
      const { from, to } = presetRange("this-month", 1, now);
      return { segment: "paid", date_from: from, date_to: to };
    },
  },
  {
    id: "_builtin_paid_last_month",
    nameKey: "saved_filters.preset_paid_last_month",
    resolve: (now) => {
      const { from, to } = presetRange("last-month", 1, now);
      return { segment: "paid", date_from: from, date_to: to };
    },
  },
];

function presetsMatch(a: CurrentFilters, b: CurrentFilters): boolean {
  return (
    a.segment === b.segment &&
    (a.date_from || "") === (b.date_from || "") &&
    (a.date_to || "") === (b.date_to || "") &&
    (a.search || "") === (b.search || "") &&
    !!a.disputed === !!b.disputed
  );
}

function hasActiveFilters(f: CurrentFilters): boolean {
  return f.segment !== "all" || !!f.date_from || !!f.date_to || !!f.search || !!f.disputed;
}

interface Props {
  /** Storage key — different lists use different keys to keep presets scoped. */
  storageKey: string;
  current: CurrentFilters;
  onApply: (preset: CurrentFilters) => void;
  /** On a phone, show only the icon, so the toolbar keeps to one row. */
  compact?: boolean;
}

export function SavedFiltersMenu({ storageKey, current, onApply, compact }: Props) {
  const { t } = useTranslation();
  const [presets, setPresets] = usePersistentState<InvoiceFilterPreset[]>(storageKey, []);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [nameError, setNameError] = useState("");

  const now = useMemo(() => new Date(), []);
  const builtins = useMemo(
    () => BUILTIN_PRESETS.map((p) => ({ id: p.id, name: t(p.nameKey), filters: p.resolve(now) })),
    [t, now],
  );

  const activeBuiltinId = useMemo(() => {
    return builtins.find((b) => presetsMatch(current, b.filters))?.id ?? null;
  }, [builtins, current]);

  const activeCustomId = useMemo(() => {
    return (
      presets.find((p) =>
        presetsMatch(current, {
          segment: p.segment,
          date_from: p.date_from,
          date_to: p.date_to,
          search: p.search,
          disputed: p.disputed,
        }),
      )?.id ?? null
    );
  }, [presets, current]);

  const handleSave = () => {
    const name = draftName.trim();
    if (!name) {
      setNameError(t("validation.required", { field: t("saved_filters.name_label") }));
      return;
    }
    setPresets((prev) => [
      ...prev,
      {
        id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        name,
        segment: current.segment,
        date_from: current.date_from,
        date_to: current.date_to,
        search: current.search,
        disputed: current.disputed,
      },
    ]);
    setDraftName("");
    setSaveDialogOpen(false);
  };

  const handleDelete = (id: string) => {
    setPresets((prev) => prev.filter((p) => p.id !== id));
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          title={compact ? t("saved_filters.button") : undefined}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 h-8 px-3 rounded-md border border-border-strong bg-card hover:bg-muted text-sm font-medium whitespace-nowrap transition-colors",
            compact && "max-sm:w-8 max-sm:justify-center max-sm:px-0",
          )}
        >
          <Bookmark className="h-3.5 w-3.5" />
          <span className={cn(compact && "max-sm:sr-only")}>{t("saved_filters.button")}</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{t("saved_filters.builtin_label")}</DropdownMenuLabel>
            {builtins.map((b) => (
              <DropdownMenuItem
                key={b.id}
                onClick={() => onApply(b.filters)}
                className="flex items-center gap-2"
              >
                <Star className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="flex-1 truncate">{b.name}</span>
                {activeBuiltinId === b.id && <Check className="h-3.5 w-3.5" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>

          {presets.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("saved_filters.your_label")}</DropdownMenuLabel>
                {presets.map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    onClick={() =>
                      onApply({
                        segment: p.segment,
                        date_from: p.date_from,
                        date_to: p.date_to,
                        search: p.search,
                        disputed: p.disputed,
                      })
                    }
                    className="flex items-center gap-2 group"
                  >
                    <Bookmark className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="flex-1 truncate">{p.name}</span>
                    {activeCustomId === p.id && <Check className="h-3.5 w-3.5 mr-1" />}
                    <button
                      type="button"
                      aria-label={t("saved_filters.delete_preset")}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        handleDelete(p.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 hover:text-destructive transition-opacity"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </>
          )}

          <DropdownMenuSeparator />
          <DropdownMenuItem
            disabled={!hasActiveFilters(current)}
            onClick={() => {
              setNameError("");
              setSaveDialogOpen(true);
            }}
            className="flex items-center gap-2"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("saved_filters.save_current")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("saved_filters.dialog_title")}</DialogTitle>
          </DialogHeader>
          <FormField label={t("saved_filters.name_label")} error={nameError || undefined} required>
            <Input
              autoFocus
              value={draftName}
              onChange={(e) => {
                setDraftName(e.target.value);
                if (e.target.value.trim()) setNameError("");
              }}
              placeholder={t("saved_filters.name_placeholder")}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
              }}
            />
          </FormField>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSave}>{t("common.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
