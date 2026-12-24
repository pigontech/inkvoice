import { Pause, Pencil, Play, Plus, RefreshCw, Repeat, SearchX, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { FilterChip } from "@/components/shared/FilterChip";
import {
  FilterChipsBar,
  ListToolbar,
  PageAction,
  PageHeader,
  SearchField,
} from "@/components/shared/ListPage";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY, WRAPPED } from "@/components/shared/PhoneRow";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { cn, formatDate } from "@/lib/utils";

const STATUS_TABS = [
  { value: "all", labelKey: "recurring.tab_all" },
  { value: "active", labelKey: "recurring.tab_active" },
  { value: "paused", labelKey: "recurring.tab_paused" },
  { value: "completed", labelKey: "recurring.tab_completed" },
];
const RECURRING_TAB_SEGMENTS = new Set(STATUS_TABS.map((tab) => tab.value));

// The unit an "every N ..." schedule counts in, per frequency.
const INTERVAL_UNITS: Record<string, string> = {
  daily: "days",
  weekly: "weeks",
  monthly: "months",
  yearly: "years",
};

export default function RecurringInvoices() {
  const { t } = useTranslation();
  const plural = usePlural();
  const formatCount = useFormatCount();
  // Recurring schedules are covered by the invoices permission.
  const can = useCan();
  const canEdit = can("invoices", "update");
  const canGenerate = can("invoices", "create");
  const canDelete = can("invoices", "delete");
  const hasActions = canEdit || canGenerate || canDelete;
  // Every schedule: there are few enough that the tabs and the search work on
  // them here, which also keeps every tab's number in step.
  const [items, setItems] = useState<any[] | null>(null);
  const [search, setSearch] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const navigate = useNavigate();

  const FREQ_LABELS: Record<string, string> = {
    daily: t("recurring.freq_daily"),
    weekly: t("recurring.freq_weekly"),
    monthly: t("recurring.freq_monthly"),
    yearly: t("recurring.freq_yearly"),
  };
  const { tab } = useParams<{ tab: string }>();
  const statusFilter = tab && RECURRING_TAB_SEGMENTS.has(tab) ? tab : "all";

  const fetchItems = useCallback(async () => {
    const res = await api.listRecurring();
    setItems(res.data);
  }, []);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    if (tab && !RECURRING_TAB_SEGMENTS.has(tab)) {
      navigate("/recurring/all", { replace: true });
    }
  }, [tab, navigate]);

  const handlePause = async (id: string) => {
    try {
      await api.pauseRecurring(id);
      toast.success(t("recurring.schedule_paused"));
      fetchItems();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleResume = async (id: string) => {
    try {
      await api.resumeRecurring(id);
      toast.success(t("recurring.schedule_resumed"));
      fetchItems();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleGenerateNow = async (id: string) => {
    try {
      const res = await api.generateRecurringNow(id);
      toast.success(t("recurring.invoice_generated"));
      navigate(`/invoices/${res.data.invoice_id}`);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    setActionLoading(true);
    try {
      await api.deleteRecurring(deleteId);
      toast.success(t("recurring.schedule_deleted"));
      setDeleteId(null);
      fetchItems();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
    }
  };

  const query = search.trim().toLowerCase();
  const matching = (items ?? []).filter(
    (item) =>
      !query ||
      String(item.customer_name ?? "")
        .toLowerCase()
        .includes(query),
  );
  const inTab = (status: string) =>
    status === "all" ? matching : matching.filter((item) => item.status === status);
  const shown = inTab(statusFilter);
  const statusTabs = STATUS_TABS.map((s) => ({
    value: s.value,
    label: t(s.labelKey),
    count: items ? inTab(s.value).length : undefined,
  }));
  const frequencyLabel = (item: any) =>
    item.interval_value > 1 && INTERVAL_UNITS[item.frequency]
      ? t(`recurring.every_${INTERVAL_UNITS[item.frequency]}`, {
          count: formatCount(item.interval_value),
        })
      : FREQ_LABELS[item.frequency] || item.frequency;
  const colCount = hasActions ? 7 : 6;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("recurring.title")}
        count={items ? plural("recurring.schedule_count", items.length) : null}
      >
        {canGenerate && (
          <PageAction
            icon={Plus}
            label={t("recurring.new_schedule")}
            onClick={() => navigate("/recurring/new")}
          />
        )}
      </PageHeader>

      <Tabs value={statusFilter} onValueChange={(v) => navigate(`/recurring/${v}`)}>
        <OverflowTabsList
          tabs={statusTabs}
          value={statusFilter}
          onValueChange={(v) => navigate(`/recurring/${v}`)}
          moreLabel={t("common.more")}
        />
      </Tabs>

      <div className="table-panel">
        <ListToolbar>
          <SearchField
            placeholder={t("recurring.search_placeholder")}
            value={search}
            onChange={setSearch}
          />
        </ListToolbar>

        {query && items && (
          <FilterChipsBar
            onClearAll={() => setSearch("")}
            summary={t("common.shown_of", {
              shown: formatCount(shown.length),
              total: plural("recurring.schedule_count", items.length),
            })}
          >
            <FilterChip
              label={t("common.search")}
              value={search}
              removeLabel={t("common.remove_filter", { filter: t("common.search") })}
              onRemove={() => setSearch("")}
            />
          </FilterChipsBar>
        )}

        <Table>
          <TableHeader>
            <TableRow>
              <TableCell className={cn(MAIN_COLUMN, "font-medium text-sm text-muted-foreground")}>
                {t("recurring.customer")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("recurring.frequency")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("recurring.next_run")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("recurring.last_generated")}
              </TableCell>
              <TableCell
                className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground text-right")}
              >
                {t("recurring.generated")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("recurring.status")}
              </TableCell>
              {hasActions && (
                <TableCell className="font-medium text-sm text-muted-foreground">
                  {t("common.actions")}
                </TableCell>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items && shown.length === 0 && (
              <TableRow>
                <TableCell colSpan={colCount} className="p-0">
                  {query ? (
                    <EmptyState
                      icon={SearchX}
                      title={t("recurring.no_matches_title")}
                      description={t("recurring.no_matches_filters")}
                      actionLabel={t("common.clear_all")}
                      onAction={() => setSearch("")}
                    />
                  ) : statusFilter !== "all" ? (
                    <EmptyState
                      icon={Repeat}
                      title={t("recurring.no_matches_title")}
                      description={t("recurring.no_matches_status")}
                    />
                  ) : (
                    <EmptyState
                      icon={Repeat}
                      title={t("recurring.empty_title")}
                      description={t("recurring.empty_description")}
                      actionLabel={t("recurring.new_schedule")}
                      onAction={canGenerate ? () => navigate("/recurring/new") : undefined}
                    />
                  )}
                </TableCell>
              </TableRow>
            )}
            {shown.map((item: any) => (
              <TableRow key={item.id}>
                <TableCell className={cn(MAIN_COLUMN, WRAPPED)}>
                  <span className="font-medium">{item.customer_name}</span>
                  <PhoneLine>
                    {frequencyLabel(item)}
                    {item.status !== "completed" &&
                      ` · ${t("recurring.next_run")}: ${formatDate(item.next_run_date)}`}
                  </PhoneLine>
                  <PhoneLine>
                    <StatusBadge status={item.status}>
                      {RECURRING_TAB_SEGMENTS.has(item.status)
                        ? t(`recurring.status_${item.status}`)
                        : item.status}
                    </StatusBadge>
                  </PhoneLine>
                  {item.status !== "completed" && item.files?.length > 0 && (
                    <Link
                      to={`/invoices/${item.template_invoice_id}`}
                      title={item.files.join(", ")}
                      className="mt-0.5 line-clamp-3 max-w-72 text-xs sm:min-w-56 [overflow-wrap:anywhere] whitespace-normal text-muted-foreground underline-offset-4 hover:underline"
                    >
                      {plural("recurring.files", item.files.length, {
                        files: item.files.join(", "),
                      })}
                    </Link>
                  )}
                </TableCell>
                <TableCell className={WIDE_ONLY}>{frequencyLabel(item)}</TableCell>
                <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                  {item.status === "completed" ? "-" : formatDate(item.next_run_date)}
                </TableCell>
                <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                  {item.last_generated_at ? formatDate(item.last_generated_at) : "-"}
                </TableCell>
                <TableCell className={cn(WIDE_ONLY, "text-right tabular-nums")}>
                  {item.total_generated}
                </TableCell>
                <TableCell className={WIDE_ONLY}>
                  <StatusBadge status={item.status}>
                    {RECURRING_TAB_SEGMENTS.has(item.status)
                      ? t(`recurring.status_${item.status}`)
                      : item.status}
                  </StatusBadge>
                </TableCell>
                {hasActions && (
                  <TableCell>
                    <div className="flex gap-1">
                      {item.status !== "completed" && canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => navigate(`/recurring/${item.id}/edit`)}
                          title={t("common.edit")}
                          aria-label={t("common.edit")}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {item.status === "active" && canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => handlePause(item.id)}
                          title={t("recurring.pause")}
                          aria-label={t("recurring.pause")}
                        >
                          <Pause className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {item.status === "active" && canGenerate && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => handleGenerateNow(item.id)}
                          title={t("recurring.generate_now")}
                          aria-label={t("recurring.generate_now")}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {item.status === "paused" && canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          onClick={() => handleResume(item.id)}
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
                          onClick={() => setDeleteId(item.id)}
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
            ))}
          </TableBody>
        </Table>
      </div>

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null);
        }}
        title={t("recurring.delete_title")}
        description={t("recurring.delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={actionLoading}
      />
    </div>
  );
}
