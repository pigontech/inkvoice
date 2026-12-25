import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { required, useFormValidation } from "@/hooks/use-form-validation";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { serverTime, todayIso, toLocalIsoDate } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { getCurrentLocale } from "@/lib/utils";
import { type TtProject, type TtTimeEntry, ttApi } from "./api";
import { formatDurationInput, parseDuration } from "./duration";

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

/** One time entry. A new one can start with a day and a project, as in the week view. */
export function EntryDialog({
  open,
  entry,
  day,
  project,
  projects,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  entry: TtTimeEntry | null;
  day?: string;
  project?: string;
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
          projectId: project ?? projects[0]?.id ?? "",
          description: "",
          date: day ?? todayIso(),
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
  }, [open, entry, day, project, projects, markSaved, clearErrors]);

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
        await ttApi.createEntry({
          project_id: projectId,
          description: description || null,
          // Without a start time it has only its day.
          ...(startTime
            ? { started_at: localStart(date, startTime, new Date()).toISOString() }
            : { entry_day: date }),
          duration_seconds: duration,
        });
      }
      toast.success(isEdit ? t("time_tracker.entry_saved") : t("time_tracker.saved"));
      onOpenChange(false);
      onSaved();
    } catch (e) {
      toast.error(formatApiError(e, t));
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
