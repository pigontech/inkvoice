import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, type StatementScheduleStatus } from "@/api/client";
import { FormField } from "@/components/shared/FormField";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect } from "@/components/ui/native-select";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatDate } from "@/lib/utils";

const FREQUENCIES = ["weekly", "monthly", "quarterly"] as const;
const FILTERS = ["open", "overdue", "activity"] as const;
const DAYS_OF_MONTH = Array.from({ length: 28 }, (_, i) => i + 1);

/** Monday to Sunday in the interface language, such as "Lundi". */
function weekdays(language: string): string[] {
  const format = new Intl.DateTimeFormat(language, { weekday: "long", timeZone: "UTC" });
  // 1 January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, i) => {
    const name = format.format(new Date(Date.UTC(2024, 0, i + 1)));
    return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
  });
}

const period = ({ from, to }: { from: string; to: string }) =>
  `${formatDate(from)} - ${formatDate(to)}`;

const linkClass = "font-medium text-foreground underline-offset-4 hover:underline";

/** Statements that go out on their own. Saved with the rest of the settings. */
export function StatementScheduleCard({
  settings,
  saved,
  onChange,
}: {
  settings: Record<string, string>;
  /** As stored, to tell the choices that still have to be saved. */
  saved: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { t, language } = useTranslation();
  const plural = usePlural();
  const [status, setStatus] = useState<StatementScheduleStatus | null>(null);
  // Only the answer to the latest request is shown.
  const latest = useRef(0);

  const enabled = settings.statement_auto_enabled === "true";
  const frequency = settings.statement_auto_frequency || "monthly";
  const day = settings.statement_auto_day || "1";
  const filter = settings.statement_auto_filter || "open";
  const unsaved = ["enabled", "frequency", "day", "filter"].some((name) => {
    const key = `statement_auto_${name}`;
    return (settings[key] ?? "") !== (saved[key] ?? "");
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: a save can change the answer.
  useEffect(() => {
    const ticket = ++latest.current;
    if (!enabled) return;
    api
      .getStatementSchedule({ frequency, day, filter })
      .then((r) => {
        if (ticket === latest.current) setStatus(r.data);
      })
      .catch(() => {
        if (ticket === latest.current) setStatus(null);
      });
  }, [enabled, frequency, day, filter, saved]);

  const setFrequency = (next: string) =>
    onChange({
      statement_auto_frequency: next,
      // A weekday and a day of the month are not the same number.
      ...((next === "weekly") !== (frequency === "weekly") && { statement_auto_day: "1" }),
    });

  const canEmail = settings.email_configured === "true";
  const run = status?.last_run;

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-sm">{t("statements.auto_title")}</CardTitle>
        <CardDescription>{t("statements.auto_description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={enabled}
            onCheckedChange={(checked) =>
              onChange({ statement_auto_enabled: checked ? "true" : "false" })
            }
          />
          {t("statements.auto_enable")}
        </label>
        {enabled && (
          <>
            {!canEmail && (
              <p className="rounded-md bg-warning-soft p-3 text-xs text-warning">
                {t("statements.auto_no_email_setup")}{" "}
                <Link
                  to="/settings/email"
                  className="font-medium underline underline-offset-4 hover:no-underline"
                >
                  {t("statements.auto_open_email")}
                </Link>
              </p>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label={t("statements.auto_frequency")}>
                <NativeSelect value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                  {FREQUENCIES.map((value) => (
                    <option key={value} value={value}>
                      {t(`statements.auto_${value}`)}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              <FormField
                label={t(
                  frequency === "weekly" ? "statements.auto_weekday" : "statements.auto_month_day",
                )}
                hint={frequency === "quarterly" ? t("statements.auto_quarter_hint") : undefined}
              >
                <NativeSelect
                  value={day}
                  onChange={(e) => onChange({ statement_auto_day: e.target.value })}
                >
                  {frequency === "weekly"
                    ? weekdays(language).map((name, i) => (
                        <option key={name} value={i + 1}>
                          {name}
                        </option>
                      ))
                    : DAYS_OF_MONTH.map((value) => (
                        <option key={value} value={value}>
                          {value}
                        </option>
                      ))}
                </NativeSelect>
              </FormField>
            </div>
            <FormField label={t("statements.auto_filter")} hint={t("statements.auto_filter_hint")}>
              <NativeSelect
                value={filter}
                onChange={(e) => onChange({ statement_auto_filter: e.target.value })}
              >
                {FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {t(`statements.auto_filter_${value}`)}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            {status && (
              <div className="space-y-2 border-t pt-4 text-sm" aria-live="polite">
                {/* A due run without email is waiting, as the warning above says. */}
                {(status.next_run > todayIso() || canEmail) && (
                  <p>
                    {t(
                      unsaved
                        ? "statements.auto_first_run"
                        : status.next_run > todayIso()
                          ? "statements.auto_next_run"
                          : "statements.auto_due",
                      { date: formatDate(status.next_run) },
                    )}
                  </p>
                )}
                <p className="text-muted-foreground">
                  {plural("statements.auto_preview", status.preview.customers, {
                    period: period(status.preview),
                  })}{" "}
                  {status.preview.without_email > 0 &&
                    plural("statements.auto_without_email", status.preview.without_email)}
                </p>
                {run && (
                  <p className="text-muted-foreground">
                    {t("statements.auto_last_run", {
                      date: formatDate(run.date),
                      period: period(run),
                      sent: run.sent,
                      failed: run.failed,
                    })}
                  </p>
                )}
                {run && run.failed > 0 && (
                  <p className="text-warning">
                    {t("statements.auto_failed")}{" "}
                    {run.failed_customers.map((customer, i) => (
                      <span key={customer.id}>
                        {i > 0 && ", "}
                        <Link to={`/customers/${customer.id}`} className={linkClass}>
                          {customer.name}
                        </Link>
                      </span>
                    ))}
                    {run.failed > run.failed_customers.length &&
                      ` +${run.failed - run.failed_customers.length}`}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
