import { ChevronLeft, ChevronRight } from "lucide-react";
import { type KeyboardEvent, type Ref, useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { addDaysIso, todayIso } from "@/lib/date";
import { addMonthsIso, daysInMonth } from "@/lib/date-format";
import { cn } from "@/lib/utils";

interface CalendarProps {
  /** The chosen day as YYYY-MM-DD, or empty. */
  value: string;
  onSelect: (iso: string) => void;
  /** Days before `min` or after `max` cannot be picked. */
  min?: string;
  max?: string;
  /** Locale for month and weekday names. */
  locale: string;
  /** 0 for Sunday, 1 for Monday, 6 for Saturday. */
  weekStartsOn: 0 | 1 | 6;
  /** Receives the day button that takes focus, for a popup to focus first. */
  activeDayRef?: Ref<HTMLButtonElement>;
}

function monthOf(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function weekday(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function asDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * A month of days to pick one from. Arrow keys move by day and week, Home and
 * End go to the start and end of the week, Page Up and Page Down change the
 * month (with Shift, the year).
 */
export function Calendar({
  value,
  onSelect,
  min,
  max,
  locale,
  weekStartsOn,
  activeDayRef,
}: CalendarProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const today = todayIso();
  const [focused, setFocused] = useState(value || today);
  const month = monthOf(focused);
  const gridRef = useRef<HTMLTableElement>(null);
  // Set when the keyboard moves the focused day, so the new day takes focus.
  const moved = useRef(false);

  useEffect(() => {
    if (value) setFocused(value);
  }, [value]);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`)?.focus();
  }, [focused]);

  const names = useMemo(() => {
    const title = new Intl.DateTimeFormat(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    const short = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    const long = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
    const full = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    return { title, short, long, full };
  }, [locale]);

  // Six weeks from the week holding the 1st, so the grid never changes height.
  const start = addDaysIso(month, -((weekday(month) - weekStartsOn + 7) % 7));
  const days = Array.from({ length: 42 }, (_, i) => addDaysIso(start, i));
  const weeks = Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7));
  const [y, m] = month.split("-").map(Number);
  const lastOfMonth = `${month.slice(0, 8)}${String(daysInMonth(y, m)).padStart(2, "0")}`;
  const outOfRange = (iso: string) => (!!min && iso < min) || (!!max && iso > max);

  const move = (to: string) => {
    moved.current = true;
    setFocused(to);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTableElement>) => {
    const offset = (weekday(focused) - weekStartsOn + 7) % 7;
    const steps: Record<string, () => string> = {
      ArrowLeft: () => addDaysIso(focused, -1),
      ArrowRight: () => addDaysIso(focused, 1),
      ArrowUp: () => addDaysIso(focused, -7),
      ArrowDown: () => addDaysIso(focused, 7),
      Home: () => addDaysIso(focused, -offset),
      End: () => addDaysIso(focused, 6 - offset),
      PageUp: () => addMonthsIso(focused, e.shiftKey ? -12 : -1),
      PageDown: () => addMonthsIso(focused, e.shiftKey ? 12 : 1),
    };
    const step = steps[e.key];
    if (!step) return;
    e.preventDefault();
    move(step());
  };

  return (
    <div className="p-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("date_picker.previous_month")}
          onClick={() => setFocused(addMonthsIso(focused, -1))}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span id={titleId} aria-live="polite" className="text-sm font-medium">
          {names.title.format(asDate(month))}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("date_picker.next_month")}
          onClick={() => setFocused(addMonthsIso(focused, 1))}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      <table
        ref={gridRef}
        aria-labelledby={titleId}
        className="border-collapse"
        onKeyDown={onKeyDown}
      >
        <thead>
          <tr>
            {weeks[0].map((iso) => (
              <th
                key={iso}
                scope="col"
                abbr={names.long.format(asDate(iso))}
                className="h-7 w-8 text-center text-[0.7rem] font-medium text-muted-foreground"
              >
                {names.short.format(asDate(iso))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((iso) => {
                const inMonth = iso >= month && iso <= lastOfMonth;
                const selected = iso === value;
                const active = iso === focused;
                return (
                  <td key={iso} className="p-0">
                    <button
                      type="button"
                      data-day={iso}
                      ref={active ? activeDayRef : undefined}
                      tabIndex={active ? 0 : -1}
                      disabled={outOfRange(iso)}
                      aria-label={names.full.format(asDate(iso))}
                      aria-pressed={selected}
                      aria-current={iso === today ? "date" : undefined}
                      onClick={() => onSelect(iso)}
                      onFocus={() => setFocused(iso)}
                      className={cn(
                        "flex size-8 items-center justify-center rounded-md text-sm tabular-nums outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35",
                        !inMonth && "text-muted-foreground/60",
                        iso === today && !selected && "font-semibold text-primary",
                        selected &&
                          "bg-primary font-medium text-primary-foreground hover:bg-primary/90",
                      )}
                    >
                      {Number(iso.slice(8))}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
