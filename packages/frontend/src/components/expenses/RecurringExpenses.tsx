import { Pause, Pencil, Play, Repeat, SearchX, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, type RecurringExpense } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { ListToolbar, SearchField } from "@/components/shared/ListPage";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY, WRAPPED } from "@/components/shared/PhoneRow";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useCan } from "@/hooks/use-can";
import { useFrequencyLabel } from "@/hooks/use-frequency-label";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { toastResumed } from "@/lib/resumed-toast";
import { matchesSearch } from "@/lib/search-text";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

interface Props {
  /** Null until they are loaded. */
  schedules: RecurringExpense[] | null;
  /** Something changed: the schedules, and maybe the expenses, need a new look. */
  onChanged: () => void;
}

/** What names a schedule, as an expense is named by its vendor. */
const nameOf = (s: RecurringExpense) => s.vendor || s.description || s.category || "-";

/** The schedules behind expenses that come back, on the Recurring tab of the expenses. */
export function RecurringExpenses({ schedules, onChanged }: Props) {
  const { t } = useTranslation();
  const frequencyLabel = useFrequencyLabel();
  const navigate = useNavigate();
  const can = useCan();
  const canCreate = can("expenses", "create");
  const canEdit = can("expenses", "update");
  const canDelete = can("expenses", "delete");
  const [search, setSearch] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const act = async <T,>(action: () => Promise<T>, done: string | ((result: T) => void)) => {
    setBusy(true);
    try {
      const result = await action();
      if (typeof done === "string") toast.success(t(done));
      else done(result);
      onChanged();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
      setDeleteId(null);
    }
  };

  const query = search.trim();
  const shown = (schedules ?? []).filter((s) =>
    [s.vendor, s.category, s.description, s.customer_name].some((text) =>
      matchesSearch(text, query),
    ),
  );
  const statusBadge = (s: RecurringExpense) => (
    <StatusBadge status={s.status}>{t(`recurring.status_${s.status}`)}</StatusBadge>
  );
  const head = "font-medium text-sm text-muted-foreground";

  return (
    <div className="table-panel">
      <ListToolbar>
        <SearchField
          placeholder={t("expenses.search_placeholder")}
          value={search}
          onChange={setSearch}
        />
      </ListToolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableCell className={cn(MAIN_COLUMN, head)}>{t("expenses.vendor")}</TableCell>
            <TableCell className={cn(WIDE_ONLY, head)}>{t("recurring.frequency")}</TableCell>
            <TableCell className={cn(WIDE_ONLY, head)}>{t("expenses.next_expense")}</TableCell>
            <TableCell className={cn(WIDE_ONLY, head)}>{t("recurring.status")}</TableCell>
            <TableCell className={cn(head, "text-right")}>{t("expenses.amount")}</TableCell>
            {(canEdit || canDelete) && (
              <TableCell className={cn(head, "w-[132px]")}>{t("common.actions")}</TableCell>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {schedules && shown.length === 0 && (
            <TableRow>
              <TableCell colSpan={canEdit || canDelete ? 6 : 5} className="p-0">
                {query ? (
                  <EmptyState
                    icon={SearchX}
                    title={t("recurring.no_matches_title")}
                    description={t("recurring.no_matches_filters")}
                    actionLabel={t("common.clear_all")}
                    onAction={() => setSearch("")}
                  />
                ) : (
                  <EmptyState
                    icon={Repeat}
                    title={t("expenses.recurring_empty_title")}
                    description={t("expenses.recurring_empty_description")}
                    actionLabel={t("expenses.add_recurring")}
                    onAction={canCreate ? () => navigate("/expenses/new?repeat=1") : undefined}
                  />
                )}
              </TableCell>
            </TableRow>
          )}
          {shown.map((s) => {
            const over = s.status === "completed";
            const open = canEdit && !over ? () => navigate(`/expenses/recurring/${s.id}`) : null;
            return (
              <TableRow
                key={s.id}
                className={cn(open && "cursor-pointer hover:bg-accent/50 transition-colors")}
                onClick={open ?? undefined}
              >
                <TableCell className={cn(MAIN_COLUMN, WRAPPED)}>
                  <span className="font-medium">{nameOf(s)}</span>
                  <span className="block text-xs text-muted-foreground max-sm:hidden">
                    {[s.category, s.customer_name].filter(Boolean).join(" · ")}
                  </span>
                  <PhoneLine>
                    {[
                      frequencyLabel(s),
                      !over && `${t("expenses.next_expense")}: ${formatDate(s.next_run_date)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </PhoneLine>
                  <PhoneLine>{statusBadge(s)}</PhoneLine>
                </TableCell>
                <TableCell className={WIDE_ONLY}>{frequencyLabel(s)}</TableCell>
                <TableCell className={cn(WIDE_ONLY, "text-muted-foreground tabular-nums")}>
                  {over ? "-" : formatDate(s.next_run_date)}
                </TableCell>
                <TableCell className={WIDE_ONLY}>{statusBadge(s)}</TableCell>
                <TableCell className="text-right tabular-nums font-medium">
                  {formatCurrency(s.total, s.currency)}
                </TableCell>
                {(canEdit || canDelete) && (
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <div className="flex gap-1">
                      {open && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 max-sm:hidden"
                          onClick={open}
                          title={t("common.edit")}
                          aria-label={t("common.edit")}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {s.status === "active" && canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          disabled={busy}
                          onClick={() =>
                            act(() => api.pauseRecurringExpense(s.id), "recurring.schedule_paused")
                          }
                          title={t("recurring.pause")}
                          aria-label={t("recurring.pause")}
                        >
                          <Pause className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {s.status === "paused" && canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          disabled={busy}
                          onClick={() =>
                            act(
                              () => api.resumeRecurringExpense(s.id),
                              (res) => toastResumed(res.data.status, t),
                            )
                          }
                          title={t("recurring.resume")}
                          aria-label={t("recurring.resume")}
                        >
                          <Play className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => setDeleteId(s.id)}
                          title={t("common.delete")}
                          aria-label={t("common.delete")}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null);
        }}
        title={t("recurring.delete_title")}
        description={t("expenses.recurring_delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={() => {
          if (deleteId)
            act(() => api.deleteRecurringExpense(deleteId), "recurring.schedule_deleted");
        }}
        loading={busy}
      />
    </div>
  );
}
