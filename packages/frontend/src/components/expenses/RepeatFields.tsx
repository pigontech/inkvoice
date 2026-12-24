import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { RepeatEvery } from "@/components/shared/RepeatEvery";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { dueRuns, todayIso, upcomingRuns } from "@/lib/date";
import { formatDate } from "@/lib/utils";

export interface Repeat {
  frequency: string;
  interval_value: number;
  end_date: string;
}

interface Props {
  value: Repeat;
  onChange: (value: Repeat) => void;
  /** The day the schedule adds its next expense. */
  next: string;
  /** The day of the month it started on. */
  runDay: number;
}

/** How often an expense comes back and until when, with the dates that gives. */
export function RepeatFields({ value, onChange, next, runDay }: Props) {
  const { t } = useTranslation();
  const plural = usePlural();
  const { frequency, interval_value, end_date } = value;
  const over = !!end_date && end_date < next;
  const upcoming = upcomingRuns(next, frequency, interval_value, end_date, 3, runDay);
  const due = over ? 0 : dueRuns(next, frequency, interval_value, end_date, todayIso(), runDay);

  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <RepeatEvery
          interval={interval_value}
          frequency={frequency}
          onIntervalChange={(interval) => onChange({ ...value, interval_value: interval })}
          onFrequencyChange={(f) => onChange({ ...value, frequency: f })}
        />
        <FormField
          label={t("recurring.end_date")}
          hint={t("common.optional")}
          error={over ? t("expenses.repeat_end_too_early") : undefined}
        >
          <DatePicker
            value={end_date}
            min={next || undefined}
            clearable
            onChange={(day) => onChange({ ...value, end_date: day })}
            aria-invalid={over}
          />
        </FormField>
      </div>
      {!over && upcoming.dates.length > 0 && (
        <p
          className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
          aria-live="polite"
        >
          {plural("expenses.next_expenses", upcoming.dates.length, {
            dates: upcoming.dates.map((day) => formatDate(day)).join(", "),
          })}
          {upcoming.ends && ` ${t("recurring.then_ends")}`}
          {due > 0 && ` ${plural("expenses.repeat_due", due)}`}
        </p>
      )}
    </>
  );
}
