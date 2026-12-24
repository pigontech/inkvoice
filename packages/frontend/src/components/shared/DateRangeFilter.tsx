import { CalendarDays, Check, ChevronDown, X } from "lucide-react";
import { type FormEvent, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslation } from "@/i18n";
import {
  DATE_RANGE_PRESETS,
  type DateRange,
  type DateRangePreset,
  formatDateSpan,
  isValidRange,
  matchPreset,
  presetRange,
  weekStartsOn,
} from "@/lib/date-range";
import { parseFiscalYearStartMonth } from "@/lib/fiscal-year";
import { cn, formatDate, getCurrentLocale } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";
import { DatePicker } from "./DatePicker";
import { activeFilterButtonClass } from "./FilterChip";

interface DateRangeFilterProps {
  value: DateRange;
  onChange: (range: DateRange) => void;
  /**
   * The list shows the range as a filter chip that removes it: highlight the
   * button while a range is set and leave out the separate clear button.
   */
  clearInChips?: boolean;
  /** The presets to offer; a list's month, quarter and year ones by default. */
  presets?: readonly DateRangePreset[];
}

const PRESET_LABEL_KEYS: Record<DateRangePreset, string> = {
  "this-week": "date_range.this_week",
  "last-week": "date_range.last_week",
  "this-month": "date_range.this_month",
  "last-month": "date_range.last_month",
  "this-quarter": "date_range.this_quarter",
  "last-quarter": "date_range.last_quarter",
  "this-year": "date_range.this_year",
  "last-year": "date_range.last_year",
};

/** The day weeks start on in the business's region. */
export function useWeekStart() {
  const region = useSettingsStore((s) => s.settings.locale);
  return weekStartsOn(region || getCurrentLocale());
}

/**
 * What a date filter shows for `value`: "This year" for a preset, the dates
 * for a custom range. `active` is false for all time.
 */
export function useDateRangeLabel(value: DateRange): { label: string; active: boolean } {
  const { t } = useTranslation();
  const fiscalStartMonth = useSettingsStore((s) =>
    parseFiscalYearStartMonth(s.settings.fiscal_year_start_month),
  );
  const weekStart = useWeekStart();
  const locale = getCurrentLocale();
  const preset = matchPreset(value, fiscalStartMonth, undefined, weekStart);

  let label: string;
  if (preset === "all") label = t("date_range.all_time");
  else if (preset !== "custom") label = t(PRESET_LABEL_KEYS[preset]);
  else if (value.from && value.to) label = formatDateSpan(value.from, value.to, locale);
  else if (value.from) label = t("date_range.since", { date: formatDate(value.from) });
  else label = t("date_range.until", { date: formatDate(value.to ?? "") });
  return { label, active: preset !== "all" };
}

/**
 * One toolbar control for a date filter: a button that names the range in
 * effect, opening a panel with the presets (each showing the dates it covers)
 * and a custom start and end that apply together. The label is derived from
 * `value`, so a range set elsewhere (a saved filter) shows up here too.
 */
export function DateRangeFilter({
  value,
  onChange,
  clearInChips,
  presets: presetIds = DATE_RANGE_PRESETS,
}: DateRangeFilterProps) {
  const { t } = useTranslation();
  const fiscalStartMonth = useSettingsStore((s) =>
    parseFiscalYearStartMonth(s.settings.fiscal_year_start_month),
  );
  const weekStart = useWeekStart();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange>(value);
  const fromId = useId();
  const toId = useId();

  const locale = getCurrentLocale();
  const presets = useMemo(
    () =>
      presetIds.map((id) => {
        const range = presetRange(id, fiscalStartMonth, undefined, weekStart);
        return {
          id,
          label: t(PRESET_LABEL_KEYS[id]),
          range,
          hint: formatDateSpan(range.from, range.to, locale),
        };
      }),
    [t, presetIds, fiscalStartMonth, weekStart, locale],
  );

  const active = matchPreset(value, fiscalStartMonth, undefined, weekStart);
  const { label, active: hasFilter } = useDateRangeLabel(value);
  const highlight = clearInChips && hasFilter;

  const draftValid = isValidRange(draft);
  const canApply = draftValid && !!(draft.from || draft.to);

  const choose = (range: DateRange) => {
    onChange(range);
    setOpen(false);
  };

  const apply = (e: FormEvent) => {
    e.preventDefault();
    if (canApply) choose({ from: draft.from || undefined, to: draft.to || undefined });
  };

  const options: { id: string; label: string; hint?: string; range: DateRange }[] = [
    { id: "all", label: t("date_range.all_time"), range: {} },
    ...presets,
  ];

  return (
    <div className="flex items-center gap-1">
      <Popover
        open={open}
        onOpenChange={(next) => {
          // Start the custom fields from the range in effect, so a preset
          // can be nudged instead of retyped.
          if (next) setDraft(value);
          setOpen(next);
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              aria-label={`${t("date_range.placeholder")}: ${label}`}
              className={cn("max-w-[18rem]", highlight && activeFilterButtonClass)}
            />
          }
        >
          <CalendarDays className={cn("h-4 w-4", !highlight && "text-muted-foreground")} />
          <span className="truncate">{label}</span>
          <ChevronDown className={cn("h-4 w-4", !highlight && "text-muted-foreground")} />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80 gap-0 p-1">
          <fieldset className="flex flex-col">
            <legend className="sr-only">{t("date_range.placeholder")}</legend>
            {options.map((o) => {
              const selected = o.id === active;
              return (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => choose(o.range)}
                  className={cn(
                    "flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
                    selected && "font-medium",
                  )}
                >
                  <Check
                    aria-hidden="true"
                    className={cn("h-4 w-4 shrink-0 text-primary", !selected && "invisible")}
                  />
                  <span className="flex-1 truncate">{o.label}</span>
                  {o.hint && (
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {o.hint}
                    </span>
                  )}
                </button>
              );
            })}
          </fieldset>

          <div className="mx-1 my-1 h-px bg-border" />

          <form onSubmit={apply} className="flex flex-col gap-2 p-2">
            <span className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Check
                aria-hidden="true"
                className={cn("h-3.5 w-3.5 text-primary", active !== "custom" && "hidden")}
              />
              {t("date_range.custom_range")}
            </span>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={fromId} className="text-xs text-muted-foreground">
                  {t("date_range.from_date")}
                </label>
                <DatePicker
                  id={fromId}
                  value={draft.from ?? ""}
                  max={draft.to || undefined}
                  clearable
                  onChange={(day) => setDraft({ ...draft, from: day || undefined })}
                  aria-invalid={!draftValid || undefined}
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor={toId} className="text-xs text-muted-foreground">
                  {t("date_range.to_date")}
                </label>
                <DatePicker
                  id={toId}
                  value={draft.to ?? ""}
                  min={draft.from || undefined}
                  clearable
                  onChange={(day) => setDraft({ ...draft, to: day || undefined })}
                  aria-invalid={!draftValid || undefined}
                />
              </div>
            </div>
            {!draftValid && (
              <p role="alert" className="text-xs text-destructive">
                {t("date_range.invalid_order")}
              </p>
            )}
            <Button type="submit" disabled={!canApply} className="self-end">
              {t("date_range.apply")}
            </Button>
          </form>
        </PopoverContent>
      </Popover>

      {hasFilter && !clearInChips && (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("date_range.clear_filter")}
          title={t("date_range.clear_filter")}
          onClick={() => onChange({})}
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
