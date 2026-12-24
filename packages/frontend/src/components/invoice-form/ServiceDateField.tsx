import { useId } from "react";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { Label } from "@/components/ui/label";
import { type TFunction, useTranslation } from "@/i18n";
import { formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

/** The date of supply (Leistungsdatum): one date, or a period from start to end. */
export interface ServiceDates {
  service_date: string;
  service_period_start: string;
  service_period_end: string;
}

/** What is wrong with the dates, if anything: a period needs both ends, in order. */
export function serviceDatesError(dates: ServiceDates, t: TFunction): string | undefined {
  if (!dates.service_period_start !== !dates.service_period_end)
    return t("validation.service_period_incomplete");
  if (dates.service_period_end < dates.service_period_start)
    return t("validation.service_period_order");
  return undefined;
}

/** The dates in a line, for a collapsed section's summary. */
export function serviceDatesSummary(dates: ServiceDates, t: TFunction): string | null {
  if (dates.service_period_start && dates.service_period_end) {
    return t("invoices.service_period_range", {
      start: formatDate(dates.service_period_start),
      end: formatDate(dates.service_period_end),
    });
  }
  if (dates.service_date) return `${t("invoices.service_date")} ${formatDate(dates.service_date)}`;
  return null;
}

interface ServiceDateFieldProps {
  value: ServiceDates;
  onChange: (dates: ServiceDates) => void;
  /** Whether a period is shown instead of one date. */
  period: boolean;
  onPeriodChange: (period: boolean) => void;
  error?: string;
  /** Instead of what an invoice needs the date for. */
  hint?: string;
  /** A period date was picked, so its error may show. */
  onTouch?: () => void;
}

/** The service date of an invoice or quote, as one date or a period. */
export function ServiceDateField({
  value,
  onChange,
  period,
  onPeriodChange,
  error,
  hint,
  onTouch,
}: ServiceDateFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const inGermany = useSettingsStore((s) => s.settings.company_country?.toUpperCase() === "DE");
  // Only the three fields go back, even when `value` is a whole form.
  const dates: ServiceDates = {
    service_date: value.service_date,
    service_period_start: value.service_period_start,
    service_period_end: value.service_period_end,
  };

  // Switching between one date and a period carries the date over.
  const toggle = () => {
    onPeriodChange(!period);
    onChange(
      period
        ? {
            service_date: dates.service_period_start || dates.service_period_end,
            service_period_start: "",
            service_period_end: "",
          }
        : { service_date: "", service_period_start: dates.service_date, service_period_end: "" },
    );
  };

  return (
    <FormField
      label={period ? t("invoices.service_period") : t("invoices.service_date")}
      error={error}
      hint={
        hint ?? t(inGermany ? "invoices.service_date_hint_germany" : "invoices.service_date_hint")
      }
      group
    >
      <div className="space-y-1.5">
        {period ? (
          <div className="grid grid-cols-2 gap-2">
            {(["service_period_start", "service_period_end"] as const).map((key) => (
              <div key={key} className="space-y-1">
                <Label htmlFor={`${id}-${key}`} className="text-xs text-muted-foreground">
                  {t(`invoices.${key}`)}
                </Label>
                <DatePicker
                  id={`${id}-${key}`}
                  value={dates[key]}
                  min={
                    key === "service_period_end"
                      ? dates.service_period_start || undefined
                      : undefined
                  }
                  clearable
                  onChange={(day) => {
                    onTouch?.();
                    onChange({ ...dates, [key]: day });
                  }}
                  aria-invalid={!!error}
                />
              </div>
            ))}
          </div>
        ) : (
          <DatePicker
            aria-label={t("invoices.service_date")}
            value={dates.service_date}
            clearable
            onChange={(day) => onChange({ ...dates, service_date: day })}
          />
        )}
        <button type="button" className="text-xs text-primary hover:underline" onClick={toggle}>
          {period ? t("invoices.service_use_date") : t("invoices.service_use_period")}
        </button>
      </div>
    </FormField>
  );
}
