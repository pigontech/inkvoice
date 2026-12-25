// The entries of one project on one day, for what the week view can't take in
// its cells: several entries, descriptions and start times.

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { serverTime } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { getCurrentLocale } from "@/lib/utils";
import { type TtProject, type TtTimeEntry, ttApi } from "./api";
import { formatDuration } from "./duration";
import { EntryDialog } from "./EntryDialog";
import { IconAction } from "./shared";

export function CellDialog({
  title,
  cell,
  entries,
  projects,
  onClose,
  onChanged,
}: {
  title: string;
  cell: { projectId: string; day: string };
  entries: TtTimeEntry[];
  projects: TtProject[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  // "new" for an entry that is added.
  const [editing, setEditing] = useState<TtTimeEntry | "new" | null>(null);
  const [deleting, setDeleting] = useState<TtTimeEntry | null>(null);
  const [busy, setBusy] = useState(false);

  const clock = (time: string) =>
    new Date(serverTime(time)).toLocaleTimeString(getCurrentLocale(), {
      hour: "2-digit",
      minute: "2-digit",
    });
  const times = (e: TtTimeEntry) => {
    if (e.entry_day) return t("time_tracker.no_start_time");
    return e.ended_at ? `${clock(e.started_at)} - ${clock(e.ended_at)}` : clock(e.started_at);
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await ttApi.deleteEntry(deleting.id);
      setDeleting(null);
      onChanged();
    } catch (e) {
      toast.error(formatApiError(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="pr-6 leading-snug">{title}</DialogTitle>
        </DialogHeader>
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("time_tracker.no_entries")}</p>
        ) : (
          <ul className="max-h-[50vh] divide-y divide-border overflow-y-auto">
            {entries.map((e) => (
              <li key={e.id} className="flex items-start gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-line wrap-anywhere">{e.description || "-"}</p>
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {times(e)}
                    {(!e.ended_at || !!e.is_billed) && (
                      <Badge variant="outline" className="font-normal text-muted-foreground">
                        {t(e.ended_at ? "time_tracker.billed" : "time_tracker.running")}
                      </Badge>
                    )}
                  </p>
                </div>
                <span className="font-medium tabular-nums">
                  {e.ended_at && formatDuration(e.duration_seconds)}
                </span>
                {e.ended_at && !e.is_billed && (
                  <div className="flex gap-1">
                    <IconAction label={t("time_tracker.edit")} onClick={() => setEditing(e)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </IconAction>
                    <IconAction label={t("time_tracker.delete")} onClick={() => setDeleting(e)}>
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </IconAction>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button onClick={() => setEditing("new")}>
            <Plus className="h-4 w-4" />
            {t("time_tracker.add_entry")}
          </Button>
        </DialogFooter>
        <EntryDialog
          open={!!editing}
          entry={editing === "new" ? null : editing}
          day={cell.day}
          project={cell.projectId}
          projects={projects}
          onOpenChange={(o) => !o && setEditing(null)}
          onSaved={onChanged}
        />
        <ConfirmDialog
          open={!!deleting}
          onOpenChange={(o) => !o && setDeleting(null)}
          title={t("time_tracker.confirm_delete_entry_title")}
          description={t("time_tracker.confirm_delete_entry_desc")}
          variant="destructive"
          onConfirm={remove}
          loading={busy}
        />
      </DialogContent>
    </Dialog>
  );
}
