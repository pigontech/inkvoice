import {
  Download,
  Eye,
  FileText,
  Globe,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  SearchX,
  Trash2,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, type InvoiceCounts, type InvoiceStatus } from "@/api/client";
import { BatchActionToolbar } from "@/components/shared/BatchActionToolbar";
import {
  ColumnVisibilityMenu,
  useColumnVisibility,
} from "@/components/shared/ColumnVisibilityMenu";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { DateRangeFilter, useDateRangeLabel } from "@/components/shared/DateRangeFilter";
import { EmptyState } from "@/components/shared/EmptyState";
import { FilterChip } from "@/components/shared/FilterChip";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { type CurrentFilters, SavedFiltersMenu } from "@/components/shared/SavedFiltersMenu";
import {
  SortableColumnHeader,
  type SortState,
  sortData,
} from "@/components/shared/SortableColumnHeader";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { TagsFilter } from "@/components/shared/TagsFilter";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useNewEntityShortcut } from "@/hooks/use-new-entity-shortcut";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { consumeRowHighlight } from "@/lib/highlight-row";
import { isRecordId } from "@/lib/record-id";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

const InvoiceForm = lazy(() => import("@/pages/InvoiceForm"));
const InvoiceView = lazy(() => import("@/pages/InvoiceView"));

const InvoicePageFallback = () => (
  <div className="flex items-center justify-center py-20" role="status">
    <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
    <span className="sr-only">Loading...</span>
  </div>
);

// The status tabs. When the row runs short, Overdue keeps its place first,
// so a phone still shows what needs chasing.
const STATUS_TABS: { value: InvoiceStatus | "all"; labelKey: string; priority: number }[] = [
  { value: "all", labelKey: "invoices.tab_all", priority: 0 },
  { value: "draft", labelKey: "invoices.tab_draft", priority: 2 },
  { value: "sent", labelKey: "invoices.tab_sent", priority: 3 },
  { value: "paid", labelKey: "invoices.tab_paid", priority: 4 },
  { value: "partially_paid", labelKey: "invoices.tab_partial", priority: 5 },
  { value: "overdue", labelKey: "invoices.tab_overdue", priority: 1 },
  { value: "voided", labelKey: "invoices.tab_voided", priority: 6 },
  { value: "complete", labelKey: "invoices.tab_complete", priority: 7 },
];

/** The list filters other than status, as query parameters. */
function filterParams(filters: {
  search: string;
  customerId: string | null;
  dateRange: { from?: string; to?: string };
  tags: string[];
}): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.search) params.search = filters.search;
  if (filters.customerId) params.customer_id = filters.customerId;
  if (filters.dateRange.from) params.from = filters.dateRange.from;
  if (filters.dateRange.to) params.to = filters.dateRange.to;
  if (filters.tags.length > 0) params.tags = filters.tags.join(",");
  return params;
}

const INVOICE_LIST_SEGMENTS = new Set([
  "all",
  "draft",
  "sent",
  "paid",
  "partially_paid",
  "overdue",
  "voided",
  "complete",
  "credit_notes",
  "trash",
]);

export default function Invoices() {
  const { t, language } = useTranslation();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  // The view (status tab, credit notes or trash) the rows on screen belong to.
  const [loadedView, setLoadedView] = useState<string | null>(null);
  const [counts, setCounts] = useState<InvoiceCounts | null>(null);
  const [countsVersion, setCountsVersion] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortState | null>(null);
  const [dateRange, setDateRange] = useState<{ from?: string; to?: string }>({});
  const [tags, setTags] = useState<string[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [batchAction, setBatchAction] = useState<{ action: string; label: string } | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const can = useCan();
  const canCreate = can("invoices", "create");

  const isNew = location.pathname === "/invoices/new";
  const isEdit = location.pathname.endsWith("/edit");
  const isView = Boolean(id && isRecordId(id) && !isNew && !isEdit);
  const isList = !isNew && !isEdit && !isView;
  const statusFilter = id && INVOICE_LIST_SEGMENTS.has(id) ? id : "all";
  const isTrash = statusFilter === "trash";
  const isCreditNotes = statusFilter === "credit_notes";

  const customerIdFilter = searchParams.get("customer_id");
  const customerNameFilter = searchParams.get("customer_name");

  // Typing in the search sends a request per key; only the latest one may land.
  const listRequest = useRef(0);
  const fetchInvoices = useCallback(async () => {
    const request = ++listRequest.current;
    let res: Awaited<ReturnType<typeof api.listInvoices>>;
    if (isTrash) {
      res = await api.listTrashedInvoices({ page: String(page), limit: "20" });
    } else {
      const params: Record<string, string> = {
        page: String(page),
        limit: "20",
        ...filterParams({ search, customerId: customerIdFilter, dateRange, tags }),
      };
      if (isCreditNotes) {
        params.type = "credit_note";
      } else if (statusFilter !== "all") {
        params.status = statusFilter;
      }
      res = await api.listInvoices(params);
    }
    if (request !== listRequest.current) return;
    setInvoices(res.data.items);
    setTotal(res.data.total);
    setLoadedView(statusFilter);
  }, [page, search, statusFilter, customerIdFilter, isTrash, isCreditNotes, dateRange, tags]);

  // Fetch whenever the list comes into view, so it is fresh after an invoice
  // was opened and changed.
  useEffect(() => {
    if (isList) fetchInvoices();
  }, [fetchInvoices, isList]);

  // The status tab numbers follow the other filters, not the tab itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: countsVersion asks for a refetch after a batch action
  useEffect(() => {
    if (!isList) return;
    let cancelled = false;
    api
      .getInvoiceCounts(filterParams({ search, customerId: customerIdFilter, dateRange, tags }))
      .then((res) => {
        if (!cancelled) setCounts(res.data);
      })
      .catch(() => {
        // The tabs work without numbers.
      });
    return () => {
      cancelled = true;
    };
  }, [isList, search, customerIdFilter, dateRange, tags, countsVersion]);
  useEffect(() => {
    api.listTags().then((r) => setTagSuggestions(r.data.map((t) => t.name)));
  }, []);
  useEffect(() => {
    setSelected(new Set());
  }, []);
  // Reset to page 1 whenever the route segment (status filter) changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: id triggers the effect intentionally
  useEffect(() => {
    setPage(1);
  }, [id]);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (isNew || isEdit || isView) return;
    const hid = consumeRowHighlight("invoice");
    if (hid) {
      setHighlightId(hid);
      const timer = setTimeout(() => setHighlightId(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [isNew, isEdit, isView]);
  useEffect(() => {
    if (isNew || isEdit || isView) return;
    if (id && !INVOICE_LIST_SEGMENTS.has(id) && !isRecordId(id)) {
      navigate("/invoices/all", { replace: true });
    }
  }, [id, isNew, isEdit, isView, navigate]);

  useNewEntityShortcut(
    () => navigate("/invoices/new"),
    canCreate && !isNew && !isEdit && !isView && !isTrash,
  );

  const { label: dateLabel, active: dateActive } = useDateRangeLabel(dateRange);

  const invoiceColumns = [
    { key: "invoice_number", label: t("invoices.invoice_number"), required: true },
    { key: "customer_name", label: t("invoices.customer") },
    { key: "issue_date", label: t("invoices.issue_date") },
    { key: "due_date", label: t("invoices.due_date") },
    { key: "total", label: t("common.total") },
    { key: "status", label: t("invoices.status") },
  ];
  const { isVisible: isColVisible } = useColumnVisibility("inkvoice-cols-invoices");
  // Rows are only selectable when the user may run at least one batch action.
  const canBatch = isTrash
    ? can("invoices", "delete")
    : can("invoices", "update") || can("invoices", "void") || can("invoices", "delete");
  const visibleColCount =
    (canBatch ? 1 : 0) + invoiceColumns.filter((c) => isColVisible(c.key)).length;

  if (isNew || isEdit) {
    return (
      <Suspense fallback={<InvoicePageFallback />}>
        <InvoiceForm
          onSave={(invId) => {
            navigate(`/invoices/${invId}`);
          }}
        />
      </Suspense>
    );
  }

  if (isView) {
    return (
      <Suspense fallback={<InvoicePageFallback />}>
        <InvoiceView onBack={() => navigate("/invoices/all")} />
      </Suspense>
    );
  }

  const sorted = sortData(invoices, sort);
  const allIds = sorted.map((inv: any) => inv.id);
  const allSelected = allIds.length > 0 && allIds.every((id: string) => selected.has(id));
  const someSelected = allIds.some((id: string) => selected.has(id));
  const totalPages = Math.ceil(total / 20);

  const toggleSelect = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const toggleAll = () => {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(allIds));
  };

  const handleSort = (key: string, direction: "asc" | "desc" | null) => {
    setSort(direction ? { key, direction } : null);
  };

  const executeBatch = async () => {
    if (!batchAction) return;
    setBatchLoading(true);
    try {
      if (isTrash) {
        const res = await api.batchTrashInvoices(Array.from(selected), batchAction.action);
        if (res.data.succeeded > 0)
          toast.success(
            t("invoices.batch_success", {
              count: res.data.succeeded,
              action: batchAction.action === "restore" ? "restored" : "permanently deleted",
            }),
          );
        if (res.data.failed > 0)
          toast.error(t("invoices.batch_failed", { count: res.data.failed }));
      } else {
        const res = await api.batchInvoices(Array.from(selected), batchAction.action);
        if (res.data.succeeded > 0)
          toast.success(
            t("invoices.batch_success", {
              count: res.data.succeeded,
              action: batchAction.action === "delete" ? "moved to trash" : "updated",
            }),
          );
        if (res.data.failed > 0)
          toast.error(t("invoices.batch_failed", { count: res.data.failed }));
      }
      setSelected(new Set());
      fetchInvoices();
      setCountsVersion((v) => v + 1);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setBatchLoading(false);
      setBatchAction(null);
    }
  };

  // Changing the view keeps the filters, the customer one included.
  const toSegment = (segment: string) => ({
    pathname: `/invoices/${segment}`,
    search: location.search,
  });
  const hasFilters = !!customerIdFilter || dateActive || tags.length > 0 || !!search;
  // Until this view's rows arrive, the totals on screen are the last view's.
  const loaded = loadedView === statusFilter;
  const clearFilters = () => {
    setSearch("");
    setDateRange({});
    setTags([]);
    setPage(1);
    if (customerIdFilter || customerNameFilter) navigate(`/invoices/${statusFilter}`);
  };
  // French counts zero as singular, so ask the language rather than test for 1.
  const plural = (key: string, count: number) =>
    t(`${key}_${new Intl.PluralRules(language).select(count) === "one" ? "one" : "other"}`, {
      count: String(count),
    });
  const collectionTotal = counts
    ? isCreditNotes
      ? counts.totals.credit_notes
      : counts.totals.invoices
    : null;
  const collectionLabel = (count: number) =>
    plural(isCreditNotes ? "invoices.credit_note_count" : "invoices.invoice_count", count);
  const headerCount = isTrash
    ? loaded
      ? plural("invoices.trash_count", total)
      : null
    : collectionTotal === null
      ? null
      : collectionLabel(collectionTotal);
  const statusTabs = STATUS_TABS.map((tab) => {
    const count =
      tab.value === "all"
        ? counts && Object.values(counts.by_status).reduce((sum, n) => sum + n, 0)
        : counts?.by_status[tab.value];
    return {
      value: tab.value,
      label: t(tab.labelKey),
      count: count ?? undefined,
      tone: tab.value === "overdue" ? ("danger" as const) : undefined,
      priority: tab.priority,
    };
  });
  const viewLinkClass = (active: boolean) =>
    cn(
      buttonVariants({ variant: "ghost" }),
      "h-[30px] text-muted-foreground",
      active && "bg-accent font-semibold text-foreground",
    );

  return (
    <div className="space-y-4">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h1 className="truncate text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
            {isTrash
              ? t("invoices.trash")
              : isCreditNotes
                ? t("invoices.tab_credit_notes")
                : t("invoices.title")}
          </h1>
          {headerCount && (
            <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
              {headerCount}
            </span>
          )}
        </div>
        {!isTrash && (
          <div className="flex shrink-0 items-center gap-2">
            {can("invoices", "export") && (
              <Button
                variant="outline"
                title={t("common.export_csv")}
                onClick={() => {
                  const params = filterParams({
                    search,
                    customerId: customerIdFilter,
                    dateRange,
                    tags,
                  });
                  if (isCreditNotes) params.type = "credit_note";
                  else if (statusFilter !== "all") params.status = statusFilter;
                  window.open(api.exportCsvUrl("invoices", params), "_blank");
                }}
              >
                <Download className="h-4 w-4" />
                <span className="max-sm:sr-only">{t("common.export_csv")}</span>
              </Button>
            )}
            {canCreate && (
              <Button
                onClick={() => navigate("/invoices/new")}
                title={`${t("invoices.new_invoice")} (N)`}
              >
                <Plus className="h-4 w-4" />
                <span className="max-sm:sr-only">{t("invoices.new_invoice")}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3">
        <Tabs
          value={statusFilter}
          onValueChange={(v) => navigate(toSegment(String(v)))}
          className="min-w-0 flex-1"
        >
          <OverflowTabsList
            tabs={statusTabs}
            value={statusFilter}
            onValueChange={(v) => navigate(toSegment(v))}
            moreLabel={t("common.more")}
          />
        </Tabs>
        <div className="flex shrink-0 items-center gap-0.5">
          <Link
            to={toSegment("credit_notes")}
            aria-current={isCreditNotes ? "page" : undefined}
            title={t("invoices.tab_credit_notes")}
            className={viewLinkClass(isCreditNotes)}
          >
            <ReceiptText className="h-4 w-4" />
            <span className="max-sm:sr-only">{t("invoices.tab_credit_notes")}</span>
          </Link>
          <Link
            to={toSegment("trash")}
            aria-current={isTrash ? "page" : undefined}
            title={t("invoices.tab_trash")}
            className={viewLinkClass(isTrash)}
          >
            <Trash2 className="h-4 w-4" />
            <span className="max-sm:sr-only">{t("invoices.tab_trash")}</span>
          </Link>
        </div>
      </div>

      {isTrash ? (
        <BatchActionToolbar selectedCount={selected.size} onClear={() => setSelected(new Set())}>
          <Button
            size="xs"
            variant="outline"
            onClick={() => setBatchAction({ action: "restore", label: t("invoices.restore") })}
          >
            <RotateCcw className="h-3.5 w-3.5 mr-1" /> {t("invoices.restore")}
          </Button>
          <Button
            size="xs"
            variant="destructive"
            onClick={() =>
              setBatchAction({
                action: "permanent-delete",
                label: t("invoices.delete_permanently"),
              })
            }
          >
            {t("invoices.delete_permanently")}
          </Button>
        </BatchActionToolbar>
      ) : (
        <BatchActionToolbar selectedCount={selected.size} onClear={() => setSelected(new Set())}>
          {can("invoices", "update") && (
            <>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setBatchAction({ action: "mark-sent", label: t("invoices.mark_sent") })
                }
              >
                {t("invoices.mark_sent")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setBatchAction({ action: "mark-paid", label: t("invoices.mark_paid") })
                }
              >
                {t("invoices.mark_paid")}
              </Button>
            </>
          )}
          {can("invoices", "void") && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => setBatchAction({ action: "void", label: t("invoices.void") })}
            >
              {t("invoices.void")}
            </Button>
          )}
          {can("invoices", "delete") && (
            <Button
              size="xs"
              variant="destructive"
              onClick={() => setBatchAction({ action: "delete", label: t("common.delete") })}
            >
              <Trash2 className="h-3.5 w-3.5 mr-1" /> {t("common.delete")}
            </Button>
          )}
        </BatchActionToolbar>
      )}

      <div className="table-panel">
        {!isTrash && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
            <div className="relative min-w-0 flex-[1_1_15rem] max-sm:basis-full sm:max-w-[21rem]">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                placeholder={t("invoices.search_placeholder")}
                aria-label={t("common.search")}
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                className="pl-8"
              />
            </div>
            <DateRangeFilter
              value={dateRange}
              onChange={(r) => {
                setDateRange(r);
                setPage(1);
              }}
              clearInChips
            />
            <TagsFilter
              value={tags}
              onChange={(next) => {
                setTags(next);
                setPage(1);
              }}
              options={tagSuggestions}
            />
            <SavedFiltersMenu
              compact
              storageKey="inkvoice-saved-filters-invoices"
              current={{
                segment: statusFilter,
                date_from: dateRange.from,
                date_to: dateRange.to,
                search: search || undefined,
              }}
              onApply={(preset: CurrentFilters) => {
                setSearch(preset.search ?? "");
                setDateRange({ from: preset.date_from, to: preset.date_to });
                setPage(1);
                if (preset.segment !== statusFilter) {
                  navigate(`/invoices/${preset.segment}`);
                }
              }}
            />
            <div className="ml-auto max-sm:hidden">
              <ColumnVisibilityMenu
                storageKey="inkvoice-cols-invoices"
                columns={invoiceColumns}
                iconOnly
              />
            </div>
          </div>
        )}

        {!isTrash && hasFilters && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted px-3 py-2">
            {customerIdFilter && (
              <FilterChip
                label={t("invoices.customer")}
                value={customerNameFilter || customerIdFilter}
                removeLabel={t("common.remove_filter", { filter: t("invoices.customer") })}
                onRemove={() => navigate(`/invoices/${statusFilter}`)}
              />
            )}
            {dateActive && (
              <FilterChip
                label={t("invoices.issue_date")}
                value={dateLabel}
                removeLabel={t("common.remove_filter", { filter: t("invoices.issue_date") })}
                onRemove={() => {
                  setDateRange({});
                  setPage(1);
                }}
              />
            )}
            {tags.length > 0 && (
              <FilterChip
                label={t("tags.title")}
                value={tags.join(", ")}
                removeLabel={t("common.remove_filter", { filter: t("tags.title") })}
                onRemove={() => {
                  setTags([]);
                  setPage(1);
                }}
              />
            )}
            {search && (
              <FilterChip
                label={t("common.search")}
                value={search}
                removeLabel={t("common.remove_filter", { filter: t("common.search") })}
                onRemove={() => {
                  setSearch("");
                  setPage(1);
                }}
              />
            )}
            <Button variant="ghost" size="xs" onClick={clearFilters}>
              {t("common.clear_all")}
            </Button>
            {collectionTotal !== null && loaded && (
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {t("common.shown_of", {
                  shown: String(total),
                  total: collectionLabel(collectionTotal),
                })}
              </span>
            )}
          </div>
        )}

        <Table stickyFirstColumn>
          <TableHeader>
            <TableRow>
              {canBatch && (
                <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={allSelected}
                    indeterminate={someSelected && !allSelected}
                    onCheckedChange={toggleAll}
                  />
                </TableCell>
              )}
              {isColVisible("invoice_number") && (
                <SortableColumnHeader
                  label={t("invoices.invoice_number")}
                  sortKey="invoice_number"
                  currentSort={sort}
                  onSort={handleSort}
                />
              )}
              {isColVisible("customer_name") && (
                <SortableColumnHeader
                  label={t("invoices.customer")}
                  sortKey="customer_name"
                  currentSort={sort}
                  onSort={handleSort}
                />
              )}
              {isColVisible("issue_date") && (
                <SortableColumnHeader
                  label={t("invoices.issue_date")}
                  sortKey="issue_date"
                  currentSort={sort}
                  onSort={handleSort}
                />
              )}
              {isColVisible("due_date") && (
                <SortableColumnHeader
                  label={t("invoices.due_date")}
                  sortKey="due_date"
                  currentSort={sort}
                  onSort={handleSort}
                />
              )}
              {isColVisible("total") && (
                <SortableColumnHeader
                  label={t("common.total")}
                  sortKey="total"
                  currentSort={sort}
                  onSort={handleSort}
                  className="text-right"
                />
              )}
              {isColVisible("status") && (
                <SortableColumnHeader
                  label={t("invoices.status")}
                  sortKey="status"
                  currentSort={sort}
                  onSort={handleSort}
                />
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loaded && sorted.length === 0 && (
              <TableRow>
                <TableCell colSpan={visibleColCount} className="p-0">
                  {isTrash ? (
                    <EmptyState
                      icon={Trash2}
                      title={t("invoices.trash_empty")}
                      description={t("invoices.trash_empty_description")}
                    />
                  ) : hasFilters ? (
                    <EmptyState
                      icon={SearchX}
                      title={t("invoices.no_matches_title")}
                      description={t("invoices.no_matches_filters")}
                      actionLabel={t("common.clear_all")}
                      onAction={clearFilters}
                    />
                  ) : isCreditNotes ? (
                    <EmptyState
                      icon={ReceiptText}
                      title={t("invoices.credit_notes_empty_title")}
                      description={t("invoices.credit_notes_empty_description")}
                    />
                  ) : statusFilter !== "all" ? (
                    <EmptyState
                      icon={FileText}
                      title={t("invoices.no_matches_title")}
                      description={t("invoices.no_matches_status")}
                    />
                  ) : (
                    <EmptyState
                      icon={FileText}
                      title={t("invoices.empty_title")}
                      description={t("invoices.empty_description")}
                      actionLabel={t("invoices.new_invoice")}
                      onAction={canCreate ? () => navigate("/invoices/new") : undefined}
                    />
                  )}
                </TableCell>
              </TableRow>
            )}
            {sorted.map((inv: any) => {
              const daysOverdue =
                inv.status === "overdue" && inv.due_date
                  ? Math.max(
                      0,
                      Math.floor(
                        (Date.now() - new Date(inv.due_date).getTime()) / (1000 * 60 * 60 * 24),
                      ),
                    )
                  : 0;
              const isOverdue = inv.status === "overdue";
              return (
                <TableRow
                  key={inv.id}
                  data-state={selected.has(inv.id) ? "selected" : undefined}
                  className={cn(
                    isTrash
                      ? "hover:bg-accent/50 transition-colors"
                      : "cursor-pointer hover:bg-accent/50 transition-colors",
                    isOverdue && "row-overdue",
                    highlightId === inv.id && "row-just-created",
                  )}
                  onClick={isTrash ? undefined : () => navigate(`/invoices/${inv.id}`)}
                >
                  {canBatch && (
                    <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(inv.id)}
                        onCheckedChange={() => toggleSelect(inv.id)}
                      />
                    </TableCell>
                  )}
                  {isColVisible("invoice_number") && (
                    <TableCell className="font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        {inv.type === "credit_note" && (
                          <ReceiptText className="h-3.5 w-3.5 text-warning" />
                        )}
                        {inv.invoice_number}
                        {!!inv.is_published && (
                          <Globe className="h-3.5 w-3.5 text-muted-foreground" />
                        )}
                        {inv.first_viewed_at && (
                          <span
                            role="img"
                            title={t("invoices.viewed_on", {
                              date: formatDate(inv.last_viewed_at || inv.first_viewed_at),
                            })}
                            aria-label={t("invoices.viewed")}
                          >
                            <Eye className="h-3.5 w-3.5 text-success" />
                          </span>
                        )}
                        {inv.peppol_status && (
                          <span
                            role="img"
                            title={t(`peppol.status_${inv.peppol_status}`)}
                            aria-label={t(`peppol.status_${inv.peppol_status}`)}
                          >
                            {inv.peppol_status === "delivered" ? (
                              <Globe className="h-3.5 w-3.5 text-success" />
                            ) : inv.peppol_status === "sent" ? (
                              <Globe className="h-3.5 w-3.5 text-warning" />
                            ) : inv.peppol_status === "failed" ||
                              inv.peppol_status === "rejected" ? (
                              <Globe className="h-3.5 w-3.5 text-destructive" />
                            ) : (
                              <Globe className="h-3.5 w-3.5 text-info" />
                            )}
                          </span>
                        )}
                      </span>
                    </TableCell>
                  )}
                  {isColVisible("customer_name") && <TableCell>{inv.customer_name}</TableCell>}
                  {isColVisible("issue_date") && (
                    <TableCell className="text-muted-foreground">
                      {formatDate(inv.issue_date)}
                    </TableCell>
                  )}
                  {isColVisible("due_date") && (
                    <TableCell className="text-muted-foreground">
                      {inv.due_date ? formatDate(inv.due_date) : "-"}
                    </TableCell>
                  )}
                  {isColVisible("total") && (
                    <TableCell className="text-right tabular-nums font-medium">
                      {formatCurrency(inv.total, inv.currency)}
                    </TableCell>
                  )}
                  {isColVisible("status") && (
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={inv.status}>
                          {t(`invoices.status_${inv.status}`)}
                        </StatusBadge>
                        {isOverdue && daysOverdue > 0 && (
                          <span className="text-[11px] text-destructive tabular-nums">
                            {t("invoices.days_overdue", { count: String(daysOverdue) })}
                          </span>
                        )}
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {totalPages > 1 && (
        <div className="flex justify-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            {t("common.previous")}
          </Button>
          <span className="text-sm py-2 text-muted-foreground tabular-nums">
            {t("common.page_of", { page: String(page), total: String(totalPages) })}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => setPage(page + 1)}
          >
            {t("common.next")}
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={!!batchAction}
        onOpenChange={(open) => {
          if (!open) setBatchAction(null);
        }}
        title={`${batchAction?.label} ${selected.size} invoice(s)?`}
        description={
          {
            delete: t("invoices.confirm_delete"),
            "permanent-delete": t("invoices.confirm_permanent_delete"),
            restore: t("invoices.confirm_restore"),
          }[batchAction?.action ?? ""] ??
          t("invoices.confirm_batch", { action: batchAction?.label.toLowerCase() ?? "" })
        }
        confirmLabel={batchAction?.label || t("common.confirm")}
        variant={
          batchAction?.action === "delete" ||
          batchAction?.action === "permanent-delete" ||
          batchAction?.action === "void"
            ? "destructive"
            : "default"
        }
        onConfirm={executeBatch}
        loading={batchLoading}
      />
    </div>
  );
}
