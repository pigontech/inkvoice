import { CalendarDays } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Calendar } from "@/components/shared/Calendar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslation } from "@/i18n";
import {
  type DatePreset,
  DEFAULT_DATE_FORMAT,
  fieldDateFormat,
  formatIsoDate,
  parseDateText,
  presetDate,
  weekStart,
} from "@/lib/date-format";
import { getCurrentLocale } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface DatePickerProps {
  /** YYYY-MM-DD, or empty. */
  value: string;
  /** Receives YYYY-MM-DD, or "" when an optional date is cleared. */
  onChange: (iso: string) => void;
  /** Days before `min` or after `max` cannot be picked from the calendar. */
  min?: string;
  max?: string;
  /** Shortcuts above the calendar, such as today. */
  presets?: DatePreset[];
  /** An optional date: the field may be left empty and the calendar offers Clear. */
  clearable?: boolean;
  placeholder?: string;
  disabled?: boolean;
  onBlur?: () => void;
  id?: string;
  className?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}

/**
 * A date field that shows and reads dates in the business date format from
 * Settings, in digits, with a calendar to pick from. Typed dates are read on Enter or
 * when the field loses focus; text that is not a date goes back to the value,
 * and a line below the field says so.
 */
export function DatePicker({
  value,
  onChange,
  min,
  max,
  presets,
  clearable,
  placeholder,
  disabled,
  onBlur,
  id,
  className,
  ...aria
}: DatePickerProps) {
  const { t, language } = useTranslation();
  const dateFormat = useSettingsStore((s) => s.settings.date_format) || DEFAULT_DATE_FORMAT;
  const businessLocale = useSettingsStore((s) => s.settings.locale);
  const pattern = fieldDateFormat(dateFormat, businessLocale, language);
  const locale = getCurrentLocale();
  const [text, setText] = useState(() => formatIsoDate(value, pattern));
  const [open, setOpen] = useState(false);
  /** What was typed last, if it was no date. */
  const [rejected, setRejected] = useState("");
  const dayRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setRejected("");
    setText(formatIsoDate(value, pattern));
  }, [value, pattern]);

  const commit = () => {
    if (!text.trim()) {
      if (clearable) {
        if (value) onChange("");
      } else setText(formatIsoDate(value, pattern));
      return;
    }
    const parsed = parseDateText(text, pattern);
    if (!parsed) {
      setRejected(text.trim());
      setText(formatIsoDate(value, pattern));
      return;
    }
    setText(formatIsoDate(parsed, pattern));
    if (parsed !== value) onChange(parsed);
  };

  const choose = (iso: string) => {
    setRejected("");
    setText(formatIsoDate(iso, pattern));
    if (iso !== value) onChange(iso);
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      // Read the date without submitting the form around the field.
      e.preventDefault();
      commit();
    } else if (e.key === "ArrowDown" && e.altKey) {
      e.preventDefault();
      setOpen(true);
    }
  };

  return (
    <div className={className}>
      <div className="relative">
        <Input
          id={id}
          value={text}
          disabled={disabled}
          placeholder={placeholder ?? pattern.toUpperCase()}
          autoComplete="off"
          onChange={(e) => {
            setRejected("");
            setText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => {
            commit();
            onBlur?.();
          }}
          className="pr-9 tabular-nums"
          {...aria}
        />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            disabled={disabled}
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t("date_picker.open_calendar")}
                className="absolute top-1/2 right-0.5 -translate-y-1/2 text-muted-foreground"
              />
            }
          >
            <CalendarDays className="h-4 w-4" />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-auto gap-0 p-0" initialFocus={dayRef}>
            {presets && presets.length > 0 && (
              <div className="flex flex-wrap gap-1 border-b p-2">
                {presets.map((preset) => {
                  const iso = presetDate(preset);
                  const blocked = (!!min && iso < min) || (!!max && iso > max);
                  return (
                    <Button
                      key={preset}
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={blocked}
                      aria-pressed={iso === value}
                      onClick={() => choose(iso)}
                    >
                      {t(`date_picker.presets.${preset}`)}
                    </Button>
                  );
                })}
              </div>
            )}
            <Calendar
              value={value}
              onSelect={choose}
              min={min}
              max={max}
              locale={locale}
              weekStartsOn={weekStart(businessLocale || locale)}
              activeDayRef={dayRef}
            />
            {clearable && value && (
              <div className="border-t p-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() => choose("")}
                >
                  {t("date_picker.clear")}
                </Button>
              </div>
            )}
          </PopoverContent>
        </Popover>
      </div>
      {rejected && (
        <p role="alert" className="mt-1 break-words text-xs text-destructive">
          {t("date_picker.not_a_date", { text: rejected, format: pattern.toUpperCase() })}
        </p>
      )}
    </div>
  );
}
