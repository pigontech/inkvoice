import { Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, type TimeMonthOverview } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

function formatMinutes(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")} h`;
}

function formatMonth(month: string, language: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(language, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, m - 1, 1)));
}

interface Props {
  customerId: string;
  canEdit: boolean;
}

export function CustomerTimeCard({ customerId, canEdit }: Props) {
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const currency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "EUR",
  );
  const currentMonth = todayIso().slice(0, 7);

  const [month, setMonth] = useState(currentMonth);
  const [overview, setOverview] = useState<TimeMonthOverview | null>(null);
  const [loadedFor, setLoadedFor] = useState("");
  const [editingTerms, setEditingTerms] = useState(false);
  const [terms, setTerms] = useState({
    hourly_rate: 0,
    included_minutes_per_month: 0,
    included_from: currentMonth,
  });
  const [entry, setEntry] = useState({ work_date: todayIso(), minutes: 0, description: "" });
  const [busy, setBusy] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const load = () => setReloadCount((n) => n + 1);

  useEffect(() => {
    let current = true;
    api.getTimeMonth(customerId, month).then((r) => {
      if (!current) return;
      setOverview(r.data);
      setLoadedFor(`${customerId}:${month}`);
      if (r.data.terms) {
        setTerms({
          hourly_rate: r.data.terms.hourly_rate,
          included_minutes_per_month: r.data.terms.included_minutes_per_month,
          included_from: r.data.terms.included_from ?? currentMonth,
        });
      }
    });
    return () => {
      current = false;
    };
  }, [customerId, month, currentMonth, reloadCount]);

  useEffect(() => {
    const date = month === currentMonth ? todayIso() : `${month}-01`;
    setEntry((e) => ({ ...e, work_date: date }));
  }, [month, currentMonth]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      load();
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  }

  const saveTerms = () =>
    run(async () => {
      await api.saveTimeTerms(customerId, terms);
      setEditingTerms(false);
      toast.success(t("time_tracking.saved"));
    });

  const addEntry = () =>
    run(async () => {
      await api.createTimeEntry(customerId, entry);
      setEntry((e) => ({ ...e, minutes: 0, description: "" }));
    });

  const settle = () =>
    run(async () => {
      const r = await api.settleTimeMonth(customerId, month);
      if (r.data.invoice_id) navigate(`/invoices/${r.data.invoice_id}`);
    });

  if (!overview) return null;
  const { balance, settlement, expired } = overview;
  const blocked = busy || loadedFor !== `${customerId}:${month}`;
  const editable = canEdit && overview.open;
  const monthOver = month < currentMonth;

  const releaseExpired = (year: string, minutes: number) =>
    run(() => api.releaseExpiredCredit(customerId, { month, expired_year: year, minutes }));

  const balanceRows: Array<[string, string]> = [
    [t("time_tracking.worked"), formatMinutes(balance.worked_minutes)],
    ...(balance.released_minutes > 0
      ? [[t("time_tracking.released"), formatMinutes(balance.released_minutes)] as [string, string]]
      : []),
    [t("time_tracking.credit_before"), formatMinutes(balance.credit_before_minutes)],
    [t("time_tracking.credit_used"), formatMinutes(balance.credit_used_minutes)],
    [t("time_tracking.billable"), formatMinutes(balance.billed_minutes)],
    [t("time_tracking.amount"), formatCurrency(balance.amount, currency)],
    [t("time_tracking.credit_after"), formatMinutes(balance.credit_after_minutes)],
  ];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-4">
        <CardTitle className="text-sm">{t("time_tracking.title")}</CardTitle>
        <Input
          type="month"
          aria-label={t("time_tracking.month")}
          className="w-40"
          value={month}
          min="2000-01"
          max={currentMonth}
          onChange={(e) =>
            /^20\d{2}-(0[1-9]|1[0-2])$/.test(e.target.value) && setMonth(e.target.value)
          }
        />
      </CardHeader>
      <CardContent className="space-y-5">
        <section className="space-y-2 text-sm">
          {editingTerms ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <Label>{t("time_tracking.hourly_rate")}</Label>
                  <NumberInput
                    value={terms.hourly_rate}
                    min={0}
                    decimals={2}
                    onValueChange={(v) => setTerms({ ...terms, hourly_rate: v })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t("time_tracking.included_minutes")}</Label>
                  <NumberInput
                    value={terms.included_minutes_per_month}
                    min={0}
                    integer
                    onValueChange={(v) => setTerms({ ...terms, included_minutes_per_month: v })}
                  />
                </div>
                <div className="space-y-1">
                  <Label>{t("time_tracking.included_from")}</Label>
                  <Input
                    type="month"
                    value={terms.included_from}
                    onChange={(e) => setTerms({ ...terms, included_from: e.target.value })}
                  />
                </div>
              </div>
              <p className="text-muted-foreground">{t("time_tracking.terms_hint")}</p>
              <div className="flex gap-2">
                <Button size="sm" onClick={saveTerms} disabled={blocked}>
                  {t("common.save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditingTerms(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-4">
              <span className="text-muted-foreground">
                {overview.terms
                  ? t("time_tracking.terms_summary", {
                      rate: formatCurrency(overview.terms.hourly_rate, currency),
                      minutes: String(overview.terms.included_minutes_per_month),
                      from: overview.terms.included_from
                        ? formatMonth(overview.terms.included_from, language)
                        : "-",
                    })
                  : t("time_tracking.no_terms")}
              </span>
              {canEdit && (
                <Button size="sm" variant="outline" onClick={() => setEditingTerms(true)}>
                  {t("time_tracking.edit_terms")}
                </Button>
              )}
            </div>
          )}
        </section>

        <section className="space-y-2">
          {overview.entries.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("time_tracking.no_entries")}</p>
          ) : (
            <ul className="divide-y text-sm">
              {overview.entries.map((e) => (
                <li key={e.id} className="flex items-center gap-3 py-2">
                  <span className="w-24 shrink-0 text-muted-foreground">
                    {formatDate(e.work_date)}
                  </span>
                  <span className="w-16 shrink-0 tabular-nums">{formatMinutes(e.minutes)}</span>
                  <span className="flex-1 break-words">{e.description}</span>
                  {editable && (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t("common.delete")}
                      disabled={blocked}
                      onClick={() => run(() => api.deleteTimeEntry(customerId, e.id))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {editable && (
            <div className="grid grid-cols-[8.5rem_5rem_1fr] gap-2 items-end">
              <Input
                className="col-span-3"
                aria-label={t("time_tracking.description")}
                placeholder={t("time_tracking.description")}
                value={entry.description}
                onChange={(e) => setEntry({ ...entry, description: e.target.value })}
              />
              <Input
                type="date"
                aria-label={t("time_tracking.date")}
                value={entry.work_date}
                min={`${month}-01`}
                max={`${month}-31`}
                onChange={(e) => setEntry({ ...entry, work_date: e.target.value })}
              />
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                className="tabular-nums"
                aria-label={t("time_tracking.minutes")}
                placeholder={t("time_tracking.minutes")}
                value={entry.minutes || ""}
                onChange={(e) =>
                  setEntry({ ...entry, minutes: Math.max(0, Math.floor(Number(e.target.value))) })
                }
              />
              <Button
                size="sm"
                className="justify-self-end"
                onClick={addEntry}
                disabled={blocked || entry.minutes <= 0 || !entry.description.trim()}
              >
                <Plus className="h-4 w-4" />
                {t("time_tracking.add_entry")}
              </Button>
            </div>
          )}
        </section>

        {expired.map((e) => {
          const releasable = e.minutes - e.released_minutes;
          return (
            <section
              key={e.year}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <span className="text-muted-foreground">
                {t("time_tracking.expired", { year: e.year, minutes: formatMinutes(e.minutes) })}
                {e.released_minutes > 0 &&
                  ` ${t("time_tracking.expired_released", {
                    minutes: formatMinutes(e.released_minutes),
                  })}`}
              </span>
              {editable && releasable > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={blocked}
                  onClick={() => releaseExpired(e.year, releasable)}
                >
                  {t("time_tracking.release", { minutes: formatMinutes(releasable) })}
                </Button>
              )}
            </section>
          );
        })}

        {overview.releases.length > 0 && (
          <ul className="divide-y text-sm">
            {overview.releases.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2">
                <span className="flex-1 text-muted-foreground">
                  {t("time_tracking.release_entry", {
                    minutes: formatMinutes(r.minutes),
                    year: r.expired_year,
                  })}
                </span>
                {editable && (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("time_tracking.undo_release")}
                    disabled={blocked}
                    onClick={() => run(() => api.deleteCreditRelease(customerId, r.id))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        <section className="space-y-1 text-sm">
          {balanceRows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4">
              <span className="text-muted-foreground">{label}</span>
              <span className="tabular-nums">{value}</span>
            </div>
          ))}
        </section>

        {canEdit && (
          <section className="space-y-2 text-sm">
            {settlement ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {settlement.invoice_id
                    ? t("time_tracking.settled_with_invoice")
                    : t("time_tracking.settled_without_invoice")}
                </span>
                <div className="flex gap-2">
                  {settlement.invoice_id && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={blocked}
                      onClick={() => navigate(`/invoices/${settlement.invoice_id}`)}
                    >
                      {t("time_tracking.open_invoice")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={blocked}
                    onClick={() => run(() => api.reopenTimeMonth(customerId, month))}
                  >
                    {t("time_tracking.reopen")}
                  </Button>
                </div>
              </div>
            ) : monthOver && overview.open ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground">{t("time_tracking.settle_hint")}</span>
                <Button size="sm" onClick={settle} disabled={blocked}>
                  {t("time_tracking.settle")}
                </Button>
              </div>
            ) : (
              <p className="text-muted-foreground">
                {overview.open
                  ? t("time_tracking.month_not_over")
                  : t("time_tracking.month_locked")}
              </p>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
