// The week as a timesheet: a row per project, a column per day, and hours typed
// into the cells. It is always the signed-in user's own time. A cell is saved
// when it is left; one that isn't saved stays red, with its text.

import { ChevronLeft, ChevronRight, Clock, Copy, List, Lock, X } from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useWeekStart } from "@/components/shared/DateRangeFilter";
import { UnsavedChangesPrompt } from "@/components/shared/UnsavedChangesPrompt";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { useTranslation } from "@/i18n";
import { addDaysIso, todayIso } from "@/lib/date";
import { formatDateSpan } from "@/lib/date-range";
import { formatApiError } from "@/lib/format-api-error";
import { cn, getCurrentLocale } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";
import { type TtProject, type TtTimeEntry, ttApi } from "./api";
import { CellDialog } from "./CellDialog";
import { formatDurationInput, parseDuration } from "./duration";
import { IconAction, ProjectDot, ViewTabs, WEEK_PATH } from "./shared";
import { byCell, cellKey, dayOfEntry, isTypable, rangeBounds, sumSeconds, weekDays } from "./week";

const DAY_SECONDS = 24 * 3600;

/** What is typed into a cell and not saved. */
interface Draft {
  projectId: string;
  day: string;
  text: string;
  state: "typing" | "saving" | "failed";
  /** Why it isn't saved. */
  error?: string;
  /** Saving it again can work, as after a lost connection. */
  retry?: boolean;
}

interface Cell {
  projectId: string;
  day: string;
}

/** How many weeks keep the rows that were added and have no time yet. */
const KEPT_WEEKS = 8;

const cellText = (entries: TtTimeEntry[]) =>
  entries.length === 0 ? "" : formatDurationInput(sumSeconds(entries));

export default function WeekPage() {
  const { t } = useTranslation();
  const userId = useAuthStore((s) => s.user?.id);
  const weekStart = useWeekStart();
  const oneDay = useMediaQuery("(max-width: 899px)");
  const [params, setParams] = useSearchParams();
  const asked = params.get("day") ?? "";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(asked) && Date.parse(asked) ? asked : todayIso();
  const days = useMemo(() => weekDays(day, weekStart), [day, weekStart]);
  const week = days[0];

  const [projects, setProjects] = useState<TtProject[] | null>(null);
  // The entries of every week that was opened, so a cell that is saved again
  // after the week was turned still finds its entry. The ref is what a save
  // that is running reads.
  const [entries, setEntries] = useState<TtTimeEntry[]>([]);
  const latest = useRef<TtTimeEntry[]>([]);
  const [loadedWeek, setLoadedWeek] = useState("");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [added, setAdded] = usePersistentState<Record<string, string[]>>(
    "inkvoice.time-tracker.week-rows",
    {},
  );
  const [saves, setSaves] = useState(0);
  const [open, setOpen] = useState<Cell | null>(null);
  const [clearing, setClearing] = useState<Draft | null>(null);
  const [copying, setCopying] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  const mounted = useRef(true);
  const failuresId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const store = useCallback((next: TtTimeEntry[]) => {
    latest.current = next;
    setEntries(next);
  }, []);

  // Counts what was saved, so an answer from before a save isn't shown after it.
  const changes = useRef(0);
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    const before = changes.current;
    try {
      const loaded = await ttApi.listEntries({
        user_id: userId,
        ...rangeBounds({ from: days[0], to: days[6] }),
      });
      if (id !== request.current) return;
      if (before !== changes.current) return void load();
      store([...latest.current.filter((e) => !days.includes(dayOfEntry(e))), ...loaded]);
      setLoadedWeek(days[0]);
      setLoadError(null);
    } catch (e) {
      if (id === request.current) setLoadError(e);
    }
  }, [userId, days, store]);

  useEffect(() => {
    load();
  }, [load]);

  const loadProjects = useCallback(
    () => ttApi.listProjects(true).then(setProjects).catch(setLoadError),
    [],
  );
  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const cells = useMemo(() => byCell(entries), [entries]);
  const at = (projectId: string, on: string) => cells.get(cellKey(projectId, on)) ?? [];
  const inWeek = useMemo(
    () => entries.filter((e) => days.includes(dayOfEntry(e))),
    [entries, days],
  );
  const rows = useMemo(() => {
    const extra = new Set(added[week] ?? []);
    const used = new Set(inWeek.map((e) => e.project_id));
    return (projects ?? []).filter((p) => used.has(p.id) || (extra.has(p.id) && !p.is_archived));
  }, [projects, inWeek, added, week]);
  const others = (projects ?? []).filter((p) => !p.is_archived && !rows.includes(p));
  const dayTotal = (on: string) => sumSeconds(inWeek.filter((e) => dayOfEntry(e) === on));

  const locale = getCurrentLocale();
  const dayName = useMemo(() => {
    const names = (options: Intl.DateTimeFormatOptions) => {
      const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
      return (on: string) => format.format(new Date(`${on}T00:00:00Z`));
    };
    return {
      short: names({ weekday: "short" }),
      number: names({ day: "numeric" }),
      full: names({ weekday: "long", day: "numeric", month: "long" }),
    };
  }, [locale]);
  const projectName = (id: string) => projects?.find((p) => p.id === id)?.name ?? "";
  const nameOf = (cell: Cell) => `${projectName(cell.projectId)}, ${dayName.full(cell.day)}`;

  // --- Saving ---------------------------------------------------------------

  const setDraft = (key: string, change: (draft: Draft | undefined) => Draft | undefined) =>
    setDrafts((all) => {
      const { [key]: before, ...rest } = all;
      const after = change(before);
      return after ? { ...rest, [key]: after } : rest;
    });

  // One at a time per cell: the second change of a new cell updates the entry
  // that the first one makes.
  const queue = useRef(new Map<string, Promise<void>>());
  const save = (draft: Draft) => {
    const { projectId, day: on, text } = draft;
    const key = cellKey(projectId, on);
    const seconds = text.trim() ? (parseDuration(text) ?? 0) : 0;
    setDraft(key, () => ({ projectId, day: on, text, state: "saving" }));
    const run = async () => {
      const entry = byCell(latest.current).get(key)?.[0];
      try {
        let saved: Partial<TtTimeEntry> | null = null;
        if (entry && seconds === 0) await ttApi.deleteEntry(entry.id);
        else if (entry) saved = await ttApi.updateEntry(entry.id, { duration_seconds: seconds });
        else if (seconds > 0) {
          saved = await ttApi.createEntry({
            project_id: projectId,
            entry_day: on,
            duration_seconds: seconds,
          });
        }
        changes.current++;
        store([
          ...latest.current.filter((e) => e !== entry),
          ...(saved
            ? [{ project_name: projectName(projectId), ...entry, ...saved } as TtTimeEntry]
            : []),
        ]);
        // What was typed in the meantime stays.
        setDraft(key, (d) => (d?.state === "saving" && d.text === text ? undefined : d));
        setSaves((n) => n + 1);
      } catch (e) {
        const error = formatApiError(e, t);
        if (!mounted.current) {
          toast.error(t("time_tracker.week_not_saved", { cell: nameOf(draft), error }));
          return;
        }
        setDraft(key, (d) =>
          d?.state === "saving" && d.text === text
            ? { ...d, state: "failed", error, retry: true }
            : d,
        );
        // It may have been changed or billed somewhere else.
        load();
      }
    };
    queue.current.set(key, (queue.current.get(key) ?? Promise.resolve()).then(run));
  };

  const leave = (cell: Cell) => {
    const key = cellKey(cell.projectId, cell.day);
    const draft = drafts[key];
    if (!draft || draft.state === "saving") return;
    const there = at(cell.projectId, cell.day);
    const text = draft.text.trim();
    const seconds = text ? parseDuration(text) : 0;
    if (seconds === null || seconds > DAY_SECONDS) {
      const error = t(`time_tracker.${seconds === null ? "duration_invalid" : "week_over_day"}`);
      return setDraft(key, (d) => d && { ...d, state: "failed", error, retry: false });
    }
    const unchanged = seconds ? formatDurationInput(seconds) === cellText(there) : !there.length;
    if (unchanged) return setDraft(key, () => undefined);
    // Only hours can be typed here, so what else the entry has is asked about.
    if (!seconds && there.some((e) => e.description || !e.entry_day)) return setClearing(draft);
    save(draft);
  };

  const failed = Object.values(drafts).filter((d) => d.state === "failed");
  const typing = Object.values(drafts).some((d) => d.state === "typing");
  const saving = Object.values(drafts).some((d) => d.state === "saving");

  // --- Moving around ----------------------------------------------------------

  const turnTo = (on: string) => setParams(on === todayIso() ? {} : { day: on }, { replace: true });
  const shown = oneDay ? [day] : days;

  const focusCell = (row: number, column: number) => {
    const found = grid.current?.querySelector<HTMLElement>(`[data-cell="${row}:${column}"]`);
    found?.focus();
    return !!found;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, row: number, column: number, cell: Cell) => {
    const input = e.currentTarget instanceof HTMLInputElement ? e.currentTarget : null;
    const { key } = e;
    if (key === "Enter" && e.shiftKey) {
      e.preventDefault();
      leave(cell);
      setOpen(cell);
    } else if (key === "Enter" && input) {
      e.preventDefault();
      if (!focusCell(row + 1, column)) leave(cell);
    } else if (key === "ArrowUp" || key === "ArrowDown") {
      e.preventDefault();
      focusCell(row + (key === "ArrowUp" ? -1 : 1), column);
    } else if (key === "ArrowLeft" || key === "ArrowRight") {
      const [step, edge] = key === "ArrowLeft" ? [-1, 0] : [1, input?.value.length ?? 0];
      const all = input?.selectionStart === 0 && input.selectionEnd === input.value.length;
      // Inside a text the arrows move the caret.
      if (input && !all && !(input.selectionStart === edge && input.selectionEnd === edge)) return;
      if (focusCell(row, column + step)) e.preventDefault();
    } else if (key === "Escape" && input) {
      setDraft(cellKey(cell.projectId, cell.day), () => undefined);
      requestAnimationFrame(() => input.select());
    }
  };

  // A row that was just added gets the cursor, on today if it is in this week.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once the new row is drawn
  useLayoutEffect(() => {
    const row = rows.findIndex((p) => p.id === focusNext.current);
    if (row < 0) return;
    focusNext.current = null;
    // The list it was picked from takes the focus back while it closes.
    setTimeout(() => focusCell(row, Math.max(0, shown.indexOf(todayIso()))), 60);
  }, [rows]);

  const addRows = (ids: string[]) => {
    setAdded((all) => {
      const next = { ...all, [week]: [...new Set([...(all[week] ?? []), ...ids])] };
      const kept = Object.keys(next).sort().slice(-KEPT_WEEKS);
      return Object.fromEntries([...new Set([...kept, week])].map((k) => [k, next[k]]));
    });
    focusNext.current = ids[0];
  };

  const copyLastWeek = async () => {
    setCopying(true);
    try {
      const last = await ttApi.listEntries({
        user_id: userId,
        ...rangeBounds({ from: addDaysIso(week, -7), to: addDaysIso(week, -1) }),
      });
      const there = new Set(last.map((e) => e.project_id));
      const missing = others.filter((p) => there.has(p.id));
      if (missing.length) addRows(missing.map((p) => p.id));
      else toast.info(t("time_tracker.week_copy_none"));
    } catch (e) {
      toast.error(formatApiError(e, t));
    } finally {
      setCopying(false);
    }
  };

  // --- Drawing ------------------------------------------------------------------

  const cellOf = (project: TtProject, row: number, on: string, column: number) => {
    const cell = { projectId: project.id, day: on };
    const key = cellKey(project.id, on);
    const there = at(project.id, on);
    const draft = drafts[key];
    const shared = {
      "data-cell": `${row}:${column}`,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, row, column, cell),
    };
    if (!isTypable(there)) {
      const running = there.some((e) => !e.ended_at);
      const about = running
        ? t("time_tracker.running")
        : there.length > 1
          ? t("time_tracker.week_entries", { count: there.length })
          : t("time_tracker.billed");
      return (
        <button
          type="button"
          {...shared}
          onClick={() => setOpen(cell)}
          title={about}
          aria-label={`${nameOf(cell)}: ${cellText(there)}, ${about}`}
          className="relative h-8 w-full rounded-md border border-transparent bg-muted px-2 text-right text-sm tabular-nums outline-none hover:border-border-strong focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <span className="absolute inset-y-0 left-1.5 flex items-center text-[10px] text-muted-foreground">
            {running ? (
              <Clock className="size-3" />
            ) : there.length > 1 ? (
              there.length
            ) : (
              <Lock className="size-3" />
            )}
          </span>
          {cellText(there)}
        </button>
      );
    }
    return (
      <div className="group relative">
        <Input
          {...shared}
          value={draft?.text ?? cellText(there)}
          onChange={(e) => {
            const { value } = e.target;
            setDraft(key, () => ({ ...cell, text: value, state: "typing" }));
          }}
          onFocus={(e) => e.target.select()}
          onBlur={() => leave(cell)}
          autoComplete="off"
          aria-label={nameOf(cell)}
          aria-invalid={draft?.state === "failed" || undefined}
          aria-describedby={draft?.state === "failed" ? failuresId : undefined}
          className={cn(
            "px-2 text-right tabular-nums",
            draft?.state === "failed" && "bg-destructive-soft",
          )}
        />
        {/* For the mouse; the keyboard has Shift+Enter. */}
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setOpen(cell)}
          aria-label={`${t("time_tracker.entries")}: ${nameOf(cell)}`}
          title={t("time_tracker.entries")}
          className="absolute inset-y-0 left-0 flex w-6 items-center justify-center rounded-l-md text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground pointer-coarse:opacity-100"
        >
          {there[0]?.description || there[0] || oneDay ? <List className="size-3" /> : null}
        </button>
      </div>
    );
  };

  const removeRow = (project: TtProject) =>
    !inWeek.some((e) => e.project_id === project.id) && (
      <IconAction
        label={t("time_tracker.week_remove_row")}
        onClick={() =>
          setAdded((all) => ({
            ...all,
            [week]: (all[week] ?? []).filter((id) => id !== project.id),
          }))
        }
      >
        <X className="size-3.5" />
      </IconAction>
    );

  const total = (seconds: number) => (seconds ? formatDurationInput(seconds) : "0:00");
  const ready = projects !== null && loadedWeek === week;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Clock className="h-5 w-5 text-primary" />
        <h1 className="text-xl font-semibold">{t("time_tracker.title")}</h1>
      </div>
      <ViewTabs value="week" />

      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <IconAction
                label={t("time_tracker.week_previous")}
                onClick={() => turnTo(addDaysIso(day, -7))}
              >
                <ChevronLeft className="size-4" />
              </IconAction>
              <h2 className="min-w-40 text-center text-sm font-medium tabular-nums">
                {formatDateSpan(days[0], days[6], locale)}
              </h2>
              <IconAction
                label={t("time_tracker.week_next")}
                onClick={() => turnTo(addDaysIso(day, 7))}
              >
                <ChevronRight className="size-4" />
              </IconAction>
            </div>
            {!days.includes(todayIso()) && (
              <Button variant="outline" size="sm" onClick={() => turnTo(todayIso())}>
                {t("date_range.this_week")}
              </Button>
            )}
            <p role="status" className="ml-auto text-xs text-muted-foreground">
              {saving
                ? t("time_tracker.week_saving")
                : saves > 0 && !failed.length && !typing
                  ? t("time_tracker.week_saved")
                  : ""}
            </p>
          </div>

          {failed.length > 0 && (
            <ul
              id={failuresId}
              role="alert"
              className="space-y-1 rounded-md bg-destructive-soft px-3 py-2 text-sm text-destructive"
            >
              {failed.map((d) => (
                <li
                  key={cellKey(d.projectId, d.day)}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1"
                >
                  <span className="min-w-0 flex-1 basis-56">
                    {t("time_tracker.week_not_saved", { cell: nameOf(d), error: d.error ?? "" })}
                  </span>
                  {d.retry && (
                    <Button variant="outline" size="xs" onClick={() => save(d)}>
                      {t("common.retry")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setDraft(cellKey(d.projectId, d.day), () => undefined)}
                  >
                    {t("common.discard")}
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {loadError && !ready ? (
            <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
              {formatApiError(loadError, t)}
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  loadProjects();
                  load();
                }}
              >
                {t("common.retry")}
              </Button>
            </div>
          ) : !ready ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : (
            <div ref={grid} className="space-y-4">
              {oneDay && (
                <div className="grid grid-cols-7 gap-1">
                  {days.map((on) => (
                    <button
                      key={on}
                      type="button"
                      onClick={() => turnTo(on)}
                      aria-label={`${dayName.full(on)}: ${total(dayTotal(on))}`}
                      aria-current={on === day ? "date" : undefined}
                      className={cn(
                        "flex flex-col items-center gap-0.5 rounded-md border py-1.5 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                        on === day
                          ? "border-transparent bg-brand text-brand-foreground"
                          : "border-border",
                        on === todayIso() && on !== day && "border-border-strong font-semibold",
                      )}
                    >
                      <span>{dayName.short(on)}</span>
                      <span className="text-sm font-semibold tabular-nums">
                        {dayName.number(on)}
                      </span>
                      <span className={cn("tabular-nums", on !== day && "text-muted-foreground")}>
                        {dayTotal(on) ? total(dayTotal(on)) : "-"}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {rows.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">
                  {t(others.length ? "time_tracker.week_empty" : "time_tracker.no_project_hint")}
                </p>
              ) : oneDay ? (
                <ul aria-label={dayName.full(day)} className="divide-y divide-border">
                  {rows.map((p, row) => (
                    <li key={p.id} className="flex items-center gap-3 py-2">
                      <span className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
                        <ProjectDot color={p.color} name={p.name} />
                        <span className="line-clamp-2 wrap-anywhere">{p.name}</span>
                        {removeRow(p)}
                      </span>
                      <div className="w-28 shrink-0">{cellOf(p, row, day, 0)}</div>
                    </li>
                  ))}
                  <li className="flex items-center justify-between py-3 text-sm font-medium">
                    <span>{dayName.full(day)}</span>
                    <span className="pr-2 tabular-nums">{total(dayTotal(day))}</span>
                  </li>
                  <li className="flex items-center justify-between pt-3 text-sm font-medium">
                    <span>{t("time_tracker.week_total")}</span>
                    <span className="pr-2 tabular-nums">{total(sumSeconds(inWeek))}</span>
                  </li>
                </ul>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] table-fixed text-sm">
                    <thead>
                      <tr className="border-b text-xs text-muted-foreground">
                        <th scope="col" className="w-auto py-2 pr-2 text-left font-medium">
                          {t("time_tracker.project")}
                        </th>
                        {days.map((on) => (
                          <th
                            key={on}
                            scope="col"
                            aria-current={on === todayIso() ? "date" : undefined}
                            className={cn(
                              "w-[10.5%] px-1 py-2 text-right font-medium",
                              on === todayIso() && "font-semibold text-foreground",
                            )}
                          >
                            <span className="pr-2">
                              {dayName.short(on)} {dayName.number(on)}
                            </span>
                          </th>
                        ))}
                        <th scope="col" className="w-[9%] py-2 pr-1 text-right font-medium">
                          {t("time_tracker.entries_total")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((p, row) => (
                        <tr key={p.id} className="border-b">
                          <th scope="row" className="py-1.5 pr-2 text-left font-medium">
                            <span className="flex min-w-0 items-center gap-2">
                              <ProjectDot color={p.color} name={p.name} />
                              <span className="line-clamp-2 wrap-anywhere" title={p.name}>
                                {p.name}
                              </span>
                              {removeRow(p)}
                            </span>
                          </th>
                          {days.map((on, column) => (
                            <td key={on} className="px-1 py-1.5">
                              {cellOf(p, row, on, column)}
                            </td>
                          ))}
                          <td className="py-1.5 pr-1 text-right font-medium tabular-nums">
                            {total(sumSeconds(inWeek.filter((e) => e.project_id === p.id)))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="font-medium">
                        <th scope="row" className="py-2 pr-2 text-left font-medium">
                          {t("time_tracker.entries_total")}
                        </th>
                        {days.map((on) => (
                          <td key={on} className="px-1 py-2 text-right tabular-nums">
                            <span className="pr-2">{total(dayTotal(on))}</span>
                          </td>
                        ))}
                        <td className="py-2 pr-1 text-right tabular-nums">
                          {total(sumSeconds(inWeek))}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {others.length > 0 && (
                  <Select value="" onValueChange={(id) => id && addRows([String(id)])}>
                    <SelectTrigger className="w-52" aria-label={t("time_tracker.week_add_row")}>
                      <SelectValue>{t("time_tracker.week_add_row")}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {others.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {others.length > 0 && (
                  <Button variant="outline" onClick={copyLastWeek} disabled={copying}>
                    <Copy className="size-4" />
                    {t("time_tracker.week_copy")}
                  </Button>
                )}
              </div>
              {rows.length > 0 && !oneDay && (
                <p className="text-xs text-muted-foreground">{t("time_tracker.week_hint")}</p>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {open && (
        <CellDialog
          title={nameOf(open)}
          cell={open}
          entries={at(open.projectId, open.day)}
          projects={(projects ?? []).filter((p) => !p.is_archived || p.id === open.projectId)}
          onClose={() => setOpen(null)}
          onChanged={() => {
            changes.current++;
            load();
          }}
        />
      )}
      <ConfirmDialog
        open={!!clearing}
        onOpenChange={(o) => {
          if (o || !clearing) return;
          setDraft(cellKey(clearing.projectId, clearing.day), () => undefined);
          setClearing(null);
        }}
        title={t("time_tracker.confirm_delete_entry_title")}
        description={t("time_tracker.week_clear_desc")}
        variant="destructive"
        onConfirm={() => {
          if (clearing) save(clearing);
          setClearing(null);
        }}
      />
      {/* What is being saved goes on after the page is left, and says so if it fails. */}
      <UnsavedChangesPrompt
        when={failed.length > 0 || typing}
        allow={(to) => to.pathname === WEEK_PATH}
      />
    </div>
  );
}
