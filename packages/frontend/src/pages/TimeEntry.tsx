import { Pause, Play, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, type TimeMonthOverview } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { formatDate } from "@/lib/utils";

const TIMER_KEY = "inkvoice-time-timer";
const CUSTOMER_KEY = "inkvoice-time-customer";

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

function formatMinutes(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")} h`;
}

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function TimeEntry() {
  const { t } = useTranslation();
  const [customers, setCustomers] = useState<Array<{ customer_id: string; name: string }> | null>(
    null,
  );
  const [customerId, setCustomerId] = useState(() => readStorage(CUSTOMER_KEY) ?? "");
  const [workDate, setWorkDate] = useState(todayIso());
  const [minutes, setMinutes] = useState(0);
  const [description, setDescription] = useState("");
  const [startedAt, setStartedAt] = useState<number | null>(() => {
    const stored = Number(readStorage(TIMER_KEY));
    return stored > 0 ? stored : null;
  });
  const [now, setNow] = useState(Date.now());
  const [overview, setOverview] = useState<TimeMonthOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const month = workDate.slice(0, 7);

  useEffect(() => {
    api.listTimeCustomers().then((r) => {
      setCustomers(r.data);
      setCustomerId((current) =>
        r.data.some((c) => c.customer_id === current) ? current : (r.data[0]?.customer_id ?? ""),
      );
    });
  }, []);

  useEffect(() => {
    if (!customerId) return;
    writeStorage(CUSTOMER_KEY, customerId);
    let current = true;
    setOverview(null);
    api.getTimeMonth(customerId, month).then((r) => {
      if (current) setOverview(r.data);
    });
    return () => {
      current = false;
    };
  }, [customerId, month]);

  useEffect(() => {
    if (startedAt === null) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [startedAt]);

  const startTimer = () => {
    const start = Date.now();
    writeStorage(TIMER_KEY, String(start));
    setNow(start);
    setStartedAt(start);
  };

  const stopTimer = () => {
    if (startedAt === null) return;
    const elapsed = Math.max(1, Math.ceil((Date.now() - startedAt) / 60000));
    setMinutes((m) => m + elapsed);
    writeStorage(TIMER_KEY, null);
    setStartedAt(null);
  };

  const save = async () => {
    setBusy(true);
    try {
      await api.createTimeEntry(customerId, {
        work_date: workDate,
        minutes,
        description: description.trim(),
      });
      setMinutes(0);
      setDescription("");
      toast.success(t("time_tracking.saved"));
      const r = await api.getTimeMonth(customerId, month);
      setOverview(r.data);
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  if (customers === null) return null;

  if (customers.length === 0) {
    return (
      <div className="mx-auto max-w-md space-y-3 py-6">
        <h1 className="text-xl font-semibold">{t("time_tracking.quick_title")}</h1>
        <p className="text-sm text-muted-foreground">{t("time_tracking.quick_no_customers")}</p>
        <Link className="text-sm underline" to="/customers">
          {t("nav.customers")}
        </Link>
      </div>
    );
  }

  const canSave =
    !busy && !!customerId && minutes > 0 && !!description.trim() && overview?.open !== false;

  return (
    <div className="mx-auto max-w-md space-y-4 pb-10">
      <h1 className="text-xl font-semibold">{t("time_tracking.quick_title")}</h1>

      <div className="space-y-1">
        <Label htmlFor="time-customer">{t("time_tracking.customer")}</Label>
        <select
          id="time-customer"
          className="h-11 w-full rounded-lg border border-input bg-transparent px-3 text-base dark:bg-input/30"
          value={customerId}
          onChange={(e) => setCustomerId(e.target.value)}
        >
          {customers.map((c) => (
            <option key={c.customer_id} value={c.customer_id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <Card>
        <CardContent className="flex items-center justify-between gap-4 py-4">
          <div>
            <p className="text-xs text-muted-foreground">{t("time_tracking.stopwatch")}</p>
            <p className="text-2xl font-semibold tabular-nums">
              {startedAt === null ? "0:00:00" : formatElapsed(now - startedAt)}
            </p>
          </div>
          {startedAt === null ? (
            <Button size="lg" className="h-12 px-5" onClick={startTimer}>
              <Play className="h-5 w-5" />
              {t("time_tracking.start")}
            </Button>
          ) : (
            <Button size="lg" variant="outline" className="h-12 px-5" onClick={stopTimer}>
              <Pause className="h-5 w-5" />
              {t("time_tracking.stop")}
            </Button>
          )}
        </CardContent>
      </Card>

      <div className="space-y-1">
        <Label htmlFor="time-minutes">{t("time_tracking.minutes")}</Label>
        <div className="flex gap-2">
          <Input
            id="time-minutes"
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            className="h-11 flex-1 text-base tabular-nums"
            value={minutes || ""}
            onChange={(e) => setMinutes(Math.max(0, Math.floor(Number(e.target.value))))}
          />
          {[5, 15, 30].map((step) => (
            <Button
              key={step}
              variant="outline"
              className="h-11 px-3"
              onClick={() => setMinutes((m) => m + step)}
            >
              +{step}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="time-description">{t("time_tracking.description")}</Label>
        <Input
          id="time-description"
          className="h-11 text-base"
          maxLength={200}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="time-date">{t("time_tracking.date")}</Label>
        <Input
          id="time-date"
          type="date"
          className="h-11 text-base"
          value={workDate}
          max={todayIso()}
          onChange={(e) => e.target.value && setWorkDate(e.target.value)}
        />
      </div>

      {overview && !overview.open && (
        <p className="text-sm text-muted-foreground">{t("time_tracking.quick_month_closed")}</p>
      )}

      <Button className="h-12 w-full text-base" disabled={!canSave} onClick={save}>
        <Plus className="h-5 w-5" />
        {t("time_tracking.add_entry")}
      </Button>

      {overview && (
        <Card>
          <CardContent className="space-y-3 py-4 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("time_tracking.worked")}</span>
              <span className="tabular-nums">{formatMinutes(overview.balance.worked_minutes)}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">{t("time_tracking.credit_after")}</span>
              <span className="tabular-nums">
                {formatMinutes(overview.balance.credit_after_minutes)}
              </span>
            </div>
            {overview.balance.billed_minutes > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">{t("time_tracking.billable")}</span>
                <span className="tabular-nums">
                  {formatMinutes(overview.balance.billed_minutes)}
                </span>
              </div>
            )}
            {overview.entries.length > 0 && (
              <ul className="divide-y border-t pt-1">
                {overview.entries
                  .slice()
                  .reverse()
                  .map((e) => (
                    <li key={e.id} className="flex gap-3 py-2">
                      <span className="w-20 shrink-0 text-muted-foreground">
                        {formatDate(e.work_date)}
                      </span>
                      <span className="w-14 shrink-0 tabular-nums">{formatMinutes(e.minutes)}</span>
                      <span className="flex-1 break-words">{e.description}</span>
                    </li>
                  ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
