// Time Tracker page: live timer, projects manager, manual entries, entries
// table, and "create invoice from unbilled time". Wrapped in PluginGuard by the
// route registration, so it only renders when the plugin is enabled.

import {
  Archive,
  ArchiveRestore,
  Clock,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CsvImportDialog } from "@/components/shared/CsvImportDialog";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { DatePicker } from "@/components/shared/DatePicker";
import { DateRangeFilter } from "@/components/shared/DateRangeFilter";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { canUser } from "@/hooks/use-can";
import { required, useFormValidation } from "@/hooks/use-form-validation";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { serverTime, todayIso, toLocalIsoDate } from "@/lib/date";
import type { DateRange, DateRangePreset } from "@/lib/date-range";
import { formatCurrency, formatDate, getCurrentLocale } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";
import { useSettingsStore } from "@/stores/settings.store";
import {
  type TtInvoiceLines,
  type TtProject,
  type TtSummaryRow,
  type TtTimeEntry,
  ttApi,
} from "./api";
import { formatDurationInput, parseDuration } from "./duration";

function formatDuration(seconds: number | null): string {
  if (!seconds || seconds < 0) return "0m";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/** A time as HH:MM in local time, as a time input takes it. */
function clockISO(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The start of an entry from a local date and an optional HH:MM time. */
function localStart(date: string, time: string, fallback: Date): Date {
  const [y, m, d] = date.split("-").map(Number);
  if (time) {
    const [hh, mm] = time.split(":").map(Number);
    return new Date(y, m - 1, d, hh, mm);
  }
  return new Date(y, m - 1, d, fallback.getHours(), fallback.getMinutes(), fallback.getSeconds());
}

/**
 * A range of local calendar days as the UTC timestamps entries start at, so
 * "to" takes in the whole last day (a bare date would stop at its midnight).
 */
function rangeBounds(range: DateRange): { from?: string; to?: string } {
  return {
    from: range.from ? new Date(`${range.from}T00:00:00`).toISOString() : undefined,
    to: range.to ? new Date(`${range.to}T23:59:59.999`).toISOString() : undefined,
  };
}

/** Time is tracked in weeks and billed in months. */
const PERIOD_PRESETS: DateRangePreset[] = ["this-week", "last-week", "this-month", "last-month"];

// Mirrors the backend summary formula: running entries are excluded, unbilled
// amount is hours times the entry rate (falling back to the project default).
// Projects of customers with another currency have an amount of their own.
function computeTotals(entries: TtTimeEntry[], projects: TtProject[]) {
  const projectOf = new Map(projects.map((p) => [p.id, p]));
  let total = 0;
  let billable = 0;
  let unbilled = 0;
  const amounts = new Map<string, number>();
  for (const e of entries) {
    if (e.duration_seconds == null) continue;
    const secs = e.duration_seconds;
    total += secs;
    if (e.billable) {
      billable += secs;
      if (!e.is_billed) {
        unbilled += secs;
        const project = projectOf.get(e.project_id);
        const amount = (secs / 3600) * (e.rate ?? project?.default_rate ?? 0);
        if (project && amount)
          amounts.set(project.currency, (amounts.get(project.currency) ?? 0) + amount);
      }
    }
  }
  return { total, billable, unbilled, amounts };
}

// Remembers the last project + description used for the timer so starting again
// after stopping (or reloading the page) is one click.
const LAST_USED_KEY = "inkvoice-tt-last-used";

function readLastUsed(): { project_id: string; description: string } | null {
  try {
    const raw = localStorage.getItem(LAST_USED_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { project_id?: string; description?: string };
    if (typeof v.project_id === "string")
      return { project_id: v.project_id, description: v.description ?? "" };
  } catch {
    // ignore corrupt storage
  }
  return null;
}

function saveLastUsed(v: { project_id: string; description: string }) {
  try {
    localStorage.setItem(LAST_USED_KEY, JSON.stringify(v));
  } catch {
    // ignore storage errors (e.g. private mode)
  }
}

// Projects carry an optional hex color; fall back to a stable hash of the name
// so projects stay distinguishable even when no color is configured.
const COLOR_PALETTE = [
  "#f59e0b",
  "#10b981",
  "#6366f1",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#8b5cf6",
  "#ef4444",
];

function hashColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return COLOR_PALETTE[Math.abs(h) % COLOR_PALETTE.length];
}

/** The currency of rates and amounts that belong to no customer with one of their own. */
function useTtCurrency(): string {
  return useSettingsStore((s) => s.settings.currency) || "USD";
}

function ProjectDot({ color, name }: { color: string | null; name: string }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color ?? hashColor(name) }}
    />
  );
}

export default function TimeTrackingPage() {
  const { t } = useTranslation();
  const currency = useTtCurrency();
  const { user } = useAuthStore();
  const isAdmin = !!user?.is_admin;
  // Billing time writes an invoice (POST /invoice needs invoices:create).
  const canBill = canUser(user, "invoices", "create");

  const [projects, setProjects] = useState<TtProject[]>([]);
  const [entries, setEntries] = useState<TtTimeEntry[]>([]);
  const [summary, setSummary] = useState<TtSummaryRow[]>([]);
  const [active, setActive] = useState<TtTimeEntry | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [filterProject, setFilterProject] = useState<string>("all");
  const [range, setRange] = useState<DateRange>({});
  const [userIdFilter, setUserIdFilter] = useState("all");
  const [users, setUsers] = useState<
    { id: string; username: string; display_name: string | null }[]
  >([]);

  // Live clock tick for the running timer.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);

  const activeProjects = useMemo(() => projects.filter((p) => !p.is_archived), [projects]);
  const totals = useMemo(() => computeTotals(entries, projects), [entries, projects]);

  const loadProjects = useCallback(async () => {
    setProjects(await ttApi.listProjects(true));
  }, []);

  const loadEntries = useCallback(async () => {
    setEntries(
      await ttApi.listEntries({
        project_id: filterProject === "all" ? undefined : filterProject,
        user_id: isAdmin && userIdFilter !== "all" ? userIdFilter : undefined,
        ...rangeBounds(range),
      }),
    );
  }, [filterProject, userIdFilter, isAdmin, range]);

  const loadSummary = useCallback(async () => {
    setSummary(await ttApi.summary());
  }, []);

  const loadActive = useCallback(async () => {
    setActive(await ttApi.activeTimer());
  }, []);

  useEffect(() => {
    loadProjects();
    loadActive();
    loadSummary();
  }, [loadProjects, loadActive, loadSummary]);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .listUsers()
      .then((res) =>
        setUsers(
          ((res.data as any) ?? []) as {
            id: string;
            username: string;
            display_name: string | null;
          }[],
        ),
      )
      .catch(() => undefined);
  }, [isAdmin]);

  useEffect(() => {
    loadEntries();
  }, [loadEntries]);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Clock className="h-5 w-5 text-primary" />
        <h1 className="text-xl font-semibold">{t("time_tracker.title")}</h1>
        {isAdmin && (
          <Button variant="outline" className="ml-auto" onClick={() => setImportOpen(true)}>
            <Upload className="h-4 w-4" /> {t("import.import_button_invoices")}
          </Button>
        )}
      </div>
      <CsvImportDialog
        resource="time"
        open={importOpen}
        onOpenChange={setImportOpen}
        users={users}
        currentUserId={user?.id}
        onImported={() => {
          loadProjects();
          loadEntries();
          loadSummary();
        }}
      />

      <SummaryStats totals={totals} currency={currency} />

      <TimerWidget
        projects={activeProjects}
        active={active}
        elapsed={active ? (now - serverTime(active.started_at)) / 1000 : 0}
        onChanged={() => {
          loadActive();
          loadEntries();
          loadSummary();
        }}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <ProjectsManager
          projects={projects}
          summary={summary}
          showArchived={showArchived}
          isAdmin={isAdmin}
          onToggleArchived={() => setShowArchived((v) => !v)}
          onChanged={() => {
            loadProjects();
            loadSummary();
          }}
        />
        {canBill && (
          <InvoiceFromUnbilled
            summary={summary}
            onCreated={() => {
              loadEntries();
              loadSummary();
            }}
          />
        )}
      </div>

      <EntriesTable
        entries={entries}
        projects={activeProjects}
        filterProject={filterProject}
        range={range}
        now={now}
        hasActive={!!active}
        isAdmin={isAdmin}
        users={users}
        userIdFilter={userIdFilter}
        onFilterProject={setFilterProject}
        onUserFilter={setUserIdFilter}
        onRange={setRange}
        onResume={() => {
          loadActive();
          loadEntries();
          loadSummary();
        }}
        onChanged={() => {
          loadEntries();
          loadSummary();
        }}
      />
    </div>
  );
}

function SummaryStats({
  totals,
  currency,
}: {
  totals: { total: number; billable: number; unbilled: number; amounts: Map<string, number> };
  currency: string;
}) {
  const { t } = useTranslation();
  const cells = [
    { label: t("time_tracker.stat_total"), value: formatDuration(totals.total) },
    { label: t("time_tracker.stat_billable"), value: formatDuration(totals.billable) },
    { label: t("time_tracker.stat_unbilled"), value: formatDuration(totals.unbilled) },
    {
      label: t("time_tracker.stat_unbilled_value"),
      value:
        [...totals.amounts].map(([own, amount]) => formatCurrency(amount, own)).join(" + ") ||
        formatCurrency(0, currency),
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {cells.map((c) => (
        <Card key={c.label}>
          <CardContent className="pt-4">
            <div className="text-xs text-muted-foreground">{c.label}</div>
            <div className="text-lg font-semibold tabular-nums">{c.value}</div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function TimerWidget({
  projects,
  active,
  elapsed,
  onChanged,
}: {
  projects: TtProject[];
  active: TtTimeEntry | null;
  elapsed: number;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [projectId, setProjectId] = useState(() => readLastUsed()?.project_id ?? "");
  const [description, setDescription] = useState(() => readLastUsed()?.description ?? "");
  const [todaySeconds, setTodaySeconds] = useState(0);

  // While running, show how much tracked time has accumulated today.
  useEffect(() => {
    if (!active) {
      setTodaySeconds(0);
      return;
    }
    const today = todayIso();
    ttApi
      .summary(rangeBounds({ from: today, to: today }))
      .then((rows) => setTodaySeconds(rows.reduce((s, r) => s + r.total_seconds, 0)))
      .catch(() => setTodaySeconds(0));
  }, [active]);

  const start = async () => {
    if (!projectId) return;
    try {
      await ttApi.startTimer({ project_id: projectId, description: description || null });
      saveLastUsed({ project_id: projectId, description });
      setDescription("");
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const stop = async () => {
    try {
      const stopped = await ttApi.stopTimer();
      if (stopped) {
        // Prefill the start form with the just-stopped entry so resuming is one click.
        setProjectId(stopped.project_id);
        setDescription(stopped.description ?? "");
        saveLastUsed({ project_id: stopped.project_id, description: stopped.description ?? "" });
      }
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("time_tracker.timer")}</CardTitle>
      </CardHeader>
      <CardContent>
        {active ? (
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <div className="text-sm font-medium">{active.project_name}</div>
              {active.description && (
                <div className="text-xs text-muted-foreground whitespace-pre-line">
                  {active.description}
                </div>
              )}
              <div className="text-xs text-muted-foreground mt-1">
                {t("time_tracker.today_total")}:{" "}
                <span className="font-medium tabular-nums">
                  {formatDuration(todaySeconds + elapsed)}
                </span>
              </div>
            </div>
            <div className="font-mono text-2xl tabular-nums">{formatClock(elapsed)}</div>
            <Button onClick={stop} variant="destructive">
              <Square className="h-4 w-4 mr-2" />
              {t("time_tracker.stop")}
            </Button>
          </div>
        ) : projects.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("time_tracker.no_project_hint")}</p>
        ) : (
          // Top-aligned so the labels stay level while the description grows; Start
          // sits at the bottom, next to the description's last line.
          <div className="flex items-start gap-3 flex-wrap">
            <FormField label={t("time_tracker.project")}>
              <Select value={projectId} onValueChange={(v) => setProjectId(v ?? "")}>
                {/* Select puts a hidden input after the trigger, so FormField's
                    space-y gives the trigger a bottom margin: mb-0 removes it. */}
                <SelectTrigger className="w-52 mb-0">
                  <SelectValue placeholder={t("time_tracker.project")}>
                    {projects.find((p) => p.id === projectId)?.name}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </FormField>
            <FormField label={t("time_tracker.description_label")} className="min-w-48 flex-1">
              {/* Starts one line high, like the controls beside it, and grows. */}
              <Textarea
                rows={1}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("time_tracker.description_label")}
                className="min-h-8 max-h-40 py-1.25 leading-5"
              />
            </FormField>
            <Button onClick={start} disabled={!projectId} className="self-end">
              <Play className="h-4 w-4 mr-2" />
              {t("time_tracker.start")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** A small icon button named by its tooltip. */
function IconAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      {children}
    </Button>
  );
}

function ProjectsManager({
  projects,
  summary,
  showArchived,
  isAdmin,
  onToggleArchived,
  onChanged,
}: {
  projects: TtProject[];
  summary: TtSummaryRow[];
  showArchived: boolean;
  isAdmin: boolean;
  onToggleArchived: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const archivedId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TtProject | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TtProject | null>(null);
  const [busy, setBusy] = useState(false);
  const hasArchived = projects.some((p) => p.is_archived);

  const summaryByProject = useMemo(() => new Map(summary.map((r) => [r.project_id, r])), [summary]);

  const visible = projects.filter((p) => showArchived || !p.is_archived);

  const archive = async (p: TtProject) => {
    await ttApi.updateProject(p.id, { is_archived: !p.is_archived });
    onChanged();
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await ttApi.deleteProject(deleteTarget.id);
      onChanged();
      setDeleteTarget(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle className="text-base">{t("time_tracker.projects")}</CardTitle>
        <CardAction className="flex items-center gap-3">
          {hasArchived && (
            <div className="flex items-center gap-2">
              <Switch id={archivedId} checked={showArchived} onCheckedChange={onToggleArchived} />
              <Label htmlFor={archivedId} className="text-xs font-normal text-muted-foreground">
                {t("time_tracker.show_archived")}
              </Label>
            </div>
          )}
          {isAdmin && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditTarget(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="h-4 w-4 mr-1" />
              {t("time_tracker.add_project")}
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent>
        {visible.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("time_tracker.no_project_hint")}</p>
        ) : (
          <div className="space-y-1">
            {visible.map((p) => {
              const row = summaryByProject.get(p.id);
              return (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 text-sm border-b py-1.5 last:border-0"
                >
                  <div className="min-w-0">
                    <span className="inline-flex items-center gap-2">
                      <ProjectDot color={p.color} name={p.name} />
                      <span className={p.is_archived ? "text-muted-foreground line-through" : ""}>
                        {p.name}
                      </span>
                    </span>
                    {p.default_rate != null && (
                      <span className="text-xs text-muted-foreground ml-2">
                        {formatCurrency(p.default_rate, p.currency)}/h
                      </span>
                    )}
                    {row && row.unbilled_seconds > 0 && (
                      <span className="text-xs text-muted-foreground ml-2">
                        {t("time_tracker.unbilled_hint", {
                          hours: formatDuration(row.unbilled_seconds),
                        })}
                      </span>
                    )}
                  </div>
                  {isAdmin && (
                    <div className="flex items-center gap-1 shrink-0">
                      <IconAction
                        label={t("time_tracker.edit_project")}
                        onClick={() => {
                          setEditTarget(p);
                          setDialogOpen(true);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </IconAction>
                      <IconAction
                        label={
                          p.is_archived ? t("time_tracker.unarchive") : t("time_tracker.archive")
                        }
                        onClick={() => archive(p)}
                      >
                        {p.is_archived ? (
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                      </IconAction>
                      <IconAction
                        label={t("time_tracker.delete")}
                        onClick={() => setDeleteTarget(p)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </IconAction>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      <ProjectDialog
        open={dialogOpen}
        project={editTarget}
        onOpenChange={(o) => {
          setDialogOpen(o);
          if (!o) setEditTarget(null);
        }}
        onSaved={onChanged}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={t("time_tracker.confirm_delete_project_title")}
        description={t("time_tracker.confirm_delete_project_desc")}
        variant="destructive"
        onConfirm={remove}
        loading={busy}
      />
    </Card>
  );
}

function ProjectDialog({
  open,
  project,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  project: TtProject | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const defaultCurrency = useTtCurrency();
  const isEdit = !!project;
  const [name, setName] = useState("");
  const [customerId, setCustomerId] = useState("");
  // The rate is in the currency that the customer is billed in.
  const [currency, setCurrency] = useState(defaultCurrency);
  const [rate, setRate] = useState("");
  const [billable, setBillable] = useState(true);
  const [saving, setSaving] = useState(false);
  const { dirty, markSaved } = useDirty({ name, customerId, rate, billable });
  const check = useFormValidation<{ name: string }>({
    name: [required(t("validation.required", { field: t("time_tracker.project_name") }))],
  });
  const { clearErrors } = check;

  useEffect(() => {
    if (!open) return;
    const initial = {
      name: project?.name ?? "",
      customerId: project?.customer_id ?? "",
      rate: project?.default_rate != null ? String(project.default_rate) : "",
      billable: project ? project.billable === 1 : true,
    };
    setName(initial.name);
    setCustomerId(initial.customerId);
    setCurrency(project?.currency ?? defaultCurrency);
    setRate(initial.rate);
    setBillable(initial.billable);
    markSaved(initial);
    clearErrors();
  }, [open, project, defaultCurrency, markSaved, clearErrors]);

  const save = async () => {
    if (!check.validateAll({ name: name.trim() })) return;
    const input = {
      name: name.trim(),
      customer_id: customerId || null,
      default_rate: rate ? Number(rate) : null,
      billable,
    };
    setSaving(true);
    try {
      if (isEdit) {
        await ttApi.updateProject(project!.id, input);
      } else {
        await ttApi.createProject(input);
      }
      toast.success(isEdit ? t("time_tracker.project_saved") : t("time_tracker.saved"));
      onOpenChange(false);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={dirty && !saving}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t("time_tracker.edit_project") : t("time_tracker.add_project")}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <FormField label={t("time_tracker.project_name")} error={check.getError("name")} required>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                check.onChange("name", { name: e.target.value.trim() });
              }}
            />
          </FormField>
          <FormField label={t("time_tracker.customer")}>
            <CustomerCombobox
              value={customerId}
              onChange={(id, customer) => {
                setCustomerId(id);
                setCurrency(customer?.currency || defaultCurrency);
              }}
              noneLabel={t("time_tracker.no_customer")}
              quickAdd
            />
          </FormField>
          <FormField label={t("time_tracker.rate")}>
            <MoneyInput
              currency={currency}
              value={rate}
              min={0}
              onValueChange={(v) => setRate(String(v))}
              onEmpty={() => setRate("")}
            />
          </FormField>
          <label className="flex items-center gap-2 text-sm" htmlFor="tt-billable">
            <Checkbox id="tt-billable" checked={billable} onCheckedChange={setBillable} />
            {t("time_tracker.billable")}
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} disabled={saving}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}

function EntryDialog({
  open,
  entry,
  projects,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  entry: TtTimeEntry | null;
  projects: TtProject[];
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const isEdit = !!entry;
  const [projectId, setProjectId] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState(todayIso());
  const [startTime, setStartTime] = useState("");
  const [hours, setHours] = useState("");
  const [saving, setSaving] = useState(false);
  const { dirty, markSaved } = useDirty({ projectId, description, date, startTime, hours });
  // What the dialog opened with, so an untouched start or duration keeps its
  // seconds instead of being rounded to the minute the fields show.
  const opened = useRef({ date: "", startTime: "", hours: "" });
  const durationLabel = t("time_tracker.duration");
  const check = useFormValidation<{ projectId: string; hours: string }>({
    projectId: [required(t("validation.required", { field: t("time_tracker.project") }))],
    hours: [
      required(t("validation.required", { field: durationLabel })),
      (v) => (parseDuration(v) === null ? t("time_tracker.duration_invalid") : undefined),
      (v) =>
        (parseDuration(v) ?? 1) > 0
          ? undefined
          : t("validation.must_be_positive_field", { field: durationLabel }),
    ],
  });
  const { clearErrors } = check;

  useEffect(() => {
    if (!open) return;
    // Entries are stored in UTC; the dialog shows the day and time they
    // started where the user is.
    const start = entry ? new Date(serverTime(entry.started_at)) : null;
    const initial = entry
      ? {
          projectId: entry.project_id,
          description: entry.description ?? "",
          date: entry.entry_day ?? (start ? toLocalIsoDate(start) : todayIso()),
          startTime: start && !entry.entry_day ? clockISO(start) : "",
          hours: formatDurationInput(entry.duration_seconds ?? 0),
        }
      : {
          projectId: projects[0]?.id ?? "",
          description: "",
          date: todayIso(),
          startTime: "",
          hours: "",
        };
    setProjectId(initial.projectId);
    setDescription(initial.description);
    setDate(initial.date);
    setStartTime(initial.startTime);
    setHours(initial.hours);
    opened.current = initial;
    markSaved(initial);
    clearErrors();
  }, [open, entry, projects, markSaved, clearErrors]);

  const seconds = parseDuration(hours);
  const endsAt =
    startTime && seconds
      ? new Date(localStart(date, startTime, new Date()).getTime() + seconds * 1000)
      : null;

  const save = async () => {
    if (!check.validateAll({ projectId, hours: hours.trim() })) return;
    const untouchedDuration = isEdit && hours === opened.current.hours;
    const duration =
      untouchedDuration && entry?.duration_seconds != null
        ? entry.duration_seconds
        : (seconds ?? 0);
    setSaving(true);
    try {
      if (isEdit) {
        const untouchedStart =
          date === opened.current.date && startTime === opened.current.startTime;
        // A cleared start time keeps the clock time the entry had.
        const started = untouchedStart
          ? entry!.started_at
          : localStart(date, startTime, new Date(serverTime(entry!.started_at))).toISOString();
        await ttApi.updateEntry(entry!.id, {
          project_id: projectId,
          description: description || null,
          // An entry with only a day stays one until it gets a start time.
          ...(entry!.entry_day && !startTime ? { entry_day: date } : { started_at: started }),
          duration_seconds: duration,
        });
      } else {
        // Without a start time a new entry starts at 9:00, as before.
        const nine = new Date();
        nine.setHours(9, 0, 0, 0);
        await ttApi.createEntry({
          project_id: projectId,
          description: description || null,
          started_at: localStart(date, startTime, nine).toISOString(),
          duration_seconds: duration,
        });
      }
      toast.success(isEdit ? t("time_tracker.entry_saved") : t("time_tracker.saved"));
      onOpenChange(false);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={dirty && !saving}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t("time_tracker.edit_entry") : t("time_tracker.add_entry")}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <FormField label={t("time_tracker.project")} error={check.getError("projectId")} required>
            <Select
              value={projectId}
              onValueChange={(v) => {
                setProjectId(v ?? "");
                check.onChange("projectId", { projectId: v ?? "", hours: hours.trim() });
              }}
            >
              <SelectTrigger className="w-full" aria-invalid={!!check.getError("projectId")}>
                <SelectValue placeholder={t("time_tracker.project")}>
                  {projects.find((p) => p.id === projectId)?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormField>
          <FormField label={t("time_tracker.description_label")}>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="max-h-60"
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_8rem]">
            <FormField label={t("time_tracker.started")} className="min-w-0">
              <DatePicker value={date} presets={["today", "yesterday"]} onChange={setDate} />
            </FormField>
            <FormField label={t("time_tracker.start_time")} hint={t("common.optional")}>
              <Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </FormField>
            <FormField
              label={durationLabel}
              hint={
                endsAt
                  ? t("time_tracker.ends_at", {
                      time: endsAt.toLocaleTimeString(getCurrentLocale(), {
                        hour: "2-digit",
                        minute: "2-digit",
                      }),
                    })
                  : t("time_tracker.duration_hint")
              }
              error={check.getError("hours")}
              required
            >
              <Input
                value={hours}
                placeholder="1:30"
                autoComplete="off"
                onChange={(e) => {
                  setHours(e.target.value);
                  check.onChange("hours", { projectId, hours: e.target.value.trim() });
                }}
              />
            </FormField>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} disabled={saving}>
            {t("common.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}

const PAGE_ROWS = 200;

function EntriesTable({
  entries,
  projects,
  filterProject,
  range,
  now,
  hasActive,
  isAdmin,
  users,
  userIdFilter,
  onFilterProject,
  onUserFilter,
  onRange,
  onResume,
  onChanged,
}: {
  entries: TtTimeEntry[];
  projects: TtProject[];
  filterProject: string;
  range: DateRange;
  now: number;
  hasActive: boolean;
  isAdmin: boolean;
  users: { id: string; username: string; display_name: string | null }[];
  userIdFilter: string;
  onFilterProject: (v: string) => void;
  onUserFilter: (v: string) => void;
  onRange: (range: DateRange) => void;
  onResume: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<TtTimeEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TtTimeEntry | null>(null);
  const [busy, setBusy] = useState(false);
  // An import can bring thousands of entries, and a running timer redraws them every second.
  const [limit, setLimit] = useState(PAGE_ROWS);
  const visible = entries.slice(0, limit);

  const totalSeconds = useMemo(
    () => entries.reduce((s, e) => s + (e.duration_seconds ?? 0), 0),
    [entries],
  );

  const duration = (e: TtTimeEntry) =>
    e.ended_at ? (
      formatDuration(e.duration_seconds)
    ) : (
      <span className="font-mono">{formatClock((now - serverTime(e.started_at)) / 1000)}</span>
    );

  const status = (e: TtTimeEntry): ReactNode =>
    !e.ended_at ? (
      <Badge variant="secondary">{t("time_tracker.running")}</Badge>
    ) : e.is_billed ? (
      t("time_tracker.billed")
    ) : e.billable ? (
      t("time_tracker.unbilled")
    ) : null;

  const actions = (e: TtTimeEntry) => (
    <div className="flex shrink-0 items-center justify-end gap-1">
      {!e.is_billed && e.ended_at && (
        <>
          <IconAction
            label={t("time_tracker.resume")}
            onClick={() => resume(e)}
            disabled={hasActive}
          >
            <Play className="h-3.5 w-3.5" />
          </IconAction>
          <IconAction
            label={t("time_tracker.edit")}
            onClick={() => {
              setEditTarget(e);
              setDialogOpen(true);
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </IconAction>
          <IconAction label={t("time_tracker.delete")} onClick={() => setDeleteTarget(e)}>
            <Trash2 className="h-3.5 w-3.5 text-destructive" />
          </IconAction>
        </>
      )}
    </div>
  );

  const resume = async (e: TtTimeEntry) => {
    try {
      await ttApi.startTimer({ project_id: e.project_id, description: e.description });
      onResume();
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await ttApi.deleteEntry(deleteTarget.id);
      onChanged();
      toast.success(t("time_tracker.deleted"));
      setDeleteTarget(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <CardTitle className="text-base">{t("time_tracker.entries")}</CardTitle>
            <Button
              size="sm"
              onClick={() => {
                setEditTarget(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="h-4 w-4 mr-1" />
              {t("time_tracker.add_entry")}
            </Button>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Select value={filterProject} onValueChange={(v) => onFilterProject(v ?? "all")}>
              <SelectTrigger className="w-44" aria-label={t("time_tracker.project")}>
                <SelectValue>
                  {filterProject === "all"
                    ? t("time_tracker.all_projects")
                    : projects.find((p) => p.id === filterProject)?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t("time_tracker.all_projects")}</SelectItem>
                {projects.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isAdmin && (
              <Select
                value={userIdFilter}
                onValueChange={(v) => onUserFilter(v ?? "all")}
                // The trigger shows the user's name, not the raw id.
                items={[
                  { value: "all", label: t("time_tracker.all_users") },
                  ...users.map((u) => ({ value: u.id, label: u.display_name || u.username })),
                ]}
              >
                <SelectTrigger className="w-44" aria-label={t("time_tracker.user")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("time_tracker.all_users")}</SelectItem>
                  {users.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.display_name || u.username}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <DateRangeFilter value={range} onChange={onRange} presets={PERIOD_PRESETS} />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("time_tracker.no_entries")}</p>
        ) : (
          <>
            {/* On phones each entry is a card: the table would cut off its columns. */}
            <ul aria-label={t("time_tracker.entries")} className="divide-y divide-border sm:hidden">
              {visible.map((e) => (
                <li key={e.id} className="flex items-start gap-3 py-3 first:pt-0">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center justify-between gap-3">
                      <span className="inline-flex min-w-0 items-center gap-2 font-medium">
                        <ProjectDot
                          color={projects.find((p) => p.id === e.project_id)?.color ?? null}
                          name={e.project_name}
                        />
                        <span className="truncate">{e.project_name}</span>
                      </span>
                      <span className="shrink-0 font-medium tabular-nums">{duration(e)}</span>
                    </div>
                    {e.description && (
                      <p className="truncate text-sm text-muted-foreground">{e.description}</p>
                    )}
                    {/* The status is a pill, so it reads alone when it wraps. */}
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                      <span>{formatDate(e.entry_day ?? e.started_at)}</span>
                      {e.ended_at && status(e) && (
                        <Badge variant="outline" className="font-normal text-muted-foreground">
                          {status(e)}
                        </Badge>
                      )}
                      {!e.ended_at && status(e)}
                    </p>
                  </div>
                  {actions(e)}
                </li>
              ))}
              <li className="flex items-center justify-between pt-3 font-medium">
                <span>{t("time_tracker.entries_total")}</span>
                <span className="tabular-nums">{formatDuration(totalSeconds)}</span>
              </li>
            </ul>
            <Table className="max-sm:hidden">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("time_tracker.project")}</TableHead>
                  <TableHead>{t("time_tracker.description_label")}</TableHead>
                  <TableHead>{t("time_tracker.started")}</TableHead>
                  <TableHead className="text-right">{t("time_tracker.duration")}</TableHead>
                  <TableHead>{t("time_tracker.status")}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell className="font-medium">
                      <span className="inline-flex items-center gap-2">
                        <ProjectDot
                          color={projects.find((p) => p.id === e.project_id)?.color ?? null}
                          name={e.project_name}
                        />
                        {e.project_name}
                      </span>
                    </TableCell>
                    {/* Wraps and keeps line breaks, so long text can't widen the table. */}
                    <TableCell className="min-w-48 text-muted-foreground whitespace-pre-line wrap-anywhere">
                      {e.description || "-"}
                    </TableCell>
                    <TableCell>{formatDate(e.entry_day ?? e.started_at)}</TableCell>
                    <TableCell className="text-right tabular-nums">{duration(e)}</TableCell>
                    <TableCell>{status(e) ?? "-"}</TableCell>
                    <TableCell className="text-right">{actions(e)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={3} className="text-right font-medium">
                    {t("time_tracker.entries_total")}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {formatDuration(totalSeconds)}
                  </TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              </TableFooter>
            </Table>
            {entries.length > limit && (
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => setLimit((n) => n + PAGE_ROWS)}
              >
                {t("time_tracker.show_more", {
                  shown: String(limit),
                  total: String(entries.length),
                })}
              </Button>
            )}
          </>
        )}
      </CardContent>

      <EntryDialog
        open={dialogOpen}
        entry={editTarget}
        projects={projects}
        onOpenChange={(o) => {
          setDialogOpen(o);
          if (!o) setEditTarget(null);
        }}
        onSaved={onChanged}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        onOpenChange={(o) => !o && setDeleteTarget(null)}
        title={t("time_tracker.confirm_delete_entry_title")}
        description={t("time_tracker.confirm_delete_entry_desc")}
        variant="destructive"
        onConfirm={remove}
        loading={busy}
      />
    </Card>
  );
}

function InvoiceFromUnbilled({
  summary,
  onCreated,
}: {
  summary: TtSummaryRow[];
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [customerId, setCustomerId] = useState("");
  const [range, setRange] = useState<DateRange>({});
  // The totals for the period; the page's summary covers all time.
  const [periodSummary, setPeriodSummary] = useState<TtSummaryRow[] | null>(null);
  const [lines, setLines] = usePersistentState<TtInvoiceLines>(
    "inkvoice.time-tracker.invoice-lines",
    "project",
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!range.from && !range.to) {
      setPeriodSummary(null);
      return;
    }
    let stale = false;
    ttApi
      .summary(rangeBounds(range))
      .then((rows) => !stale && setPeriodSummary(rows))
      .catch(() => !stale && setPeriodSummary([]));
    return () => {
      stale = true;
    };
    // The page's summary changes after time is billed: refresh with it.
  }, [range, summary]);

  const preview = useMemo(() => {
    const rows = (periodSummary ?? summary).filter((r) => r.customer_id === customerId);
    return {
      unbilled: rows.reduce((s, r) => s + r.unbilled_seconds, 0),
      amount: rows.reduce((s, r) => s + r.unbilled_amount, 0),
      currency: rows[0]?.currency ?? "USD",
    };
  }, [periodSummary, summary, customerId]);

  const create = async () => {
    if (!customerId) return;
    setBusy(true);
    try {
      const res = await ttApi.createInvoice({
        customer_id: customerId,
        ...rangeBounds(range),
        // The user's calendar day. The server only knows the UTC date, which
        // is already tomorrow in the evening west of UTC.
        issue_date: todayIso(),
        lines,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      toast.success(t("time_tracker.invoice_created", { count: res.entry_count }));
      onCreated();
      navigate(`/invoices/${res.invoice.id}`);
    } catch (e) {
      const msg = (e as Error).message;
      toast.error(msg.includes("No unbilled") ? t("time_tracker.no_unbilled") : msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("time_tracker.invoice_unbilled")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <FormField label={t("time_tracker.customer")}>
          <CustomerCombobox value={customerId} onChange={(id) => setCustomerId(id)} />
        </FormField>
        {customerId && (
          <p className="text-xs text-muted-foreground">
            {preview.unbilled > 0
              ? t("time_tracker.unbilled_preview", {
                  hours: formatDuration(preview.unbilled),
                  amount: formatCurrency(preview.amount, preview.currency),
                })
              : t("time_tracker.no_unbilled")}
          </p>
        )}
        <FormField label={t("time_tracker.period")} group>
          <DateRangeFilter value={range} onChange={setRange} presets={PERIOD_PRESETS} />
        </FormField>
        <FormField label={t("time_tracker.invoice_lines")}>
          <Select value={lines} onValueChange={(v) => setLines(v ?? "project")}>
            <SelectTrigger className="w-full mb-0">
              <SelectValue>{t(`time_tracker.invoice_lines_${lines}`)}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="project">{t("time_tracker.invoice_lines_project")}</SelectItem>
              <SelectItem value="entry">{t("time_tracker.invoice_lines_entry")}</SelectItem>
            </SelectContent>
          </Select>
        </FormField>
        <Button
          onClick={create}
          disabled={!customerId || preview.unbilled <= 0 || busy}
          className="w-full"
        >
          {t("time_tracker.create_invoice")}
        </Button>
      </CardContent>
    </Card>
  );
}
