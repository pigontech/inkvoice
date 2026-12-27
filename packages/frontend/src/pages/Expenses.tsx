import {
  Download,
  Paperclip,
  Pencil,
  Plus,
  Receipt,
  Repeat,
  SearchX,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api, type ExpenseCounts, type RecurringExpense } from "@/api/client";
import { RecurringExpenses } from "@/components/expenses/RecurringExpenses";
import { BatchActionToolbar } from "@/components/shared/BatchActionToolbar";
import {
  ColumnVisibilityMenu,
  useColumnVisibility,
} from "@/components/shared/ColumnVisibilityMenu";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CsvImportDialog } from "@/components/shared/CsvImportDialog";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { DateRangeFilter, useDateRangeLabel } from "@/components/shared/DateRangeFilter";
import { EmptyState } from "@/components/shared/EmptyState";
import { activeFilterButtonClass, FilterChip } from "@/components/shared/FilterChip";
import {
  FilterChipsBar,
  ListToolbar,
  PageAction,
  PageHeader,
  SearchField,
} from "@/components/shared/ListPage";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY, WRAPPED } from "@/components/shared/PhoneRow";
import {
  SortableColumnHeader,
  type SortState,
  sortData,
} from "@/components/shared/SortableColumnHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useNewEntityShortcut } from "@/hooks/use-new-entity-shortcut";
import { useOwnForm } from "@/hooks/use-own-form";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { consumeRowHighlight } from "@/lib/highlight-row";
import { pageWithRows } from "@/lib/list-page";
import { formatMileage } from "@/lib/mileage";
import { isRecordId } from "@/lib/record-id";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import ExpenseForm from "@/pages/ExpenseForm";

// Billable holds every expense to re-bill to a customer; Unbilled the ones not
// yet on an invoice.
type BillableFilter = "all" | "billable" | "unbilled";
const BILLING_TABS: { value: BillableFilter; labelKey: string }[] = [
  { value: "all", labelKey: "expenses.tab_all" },
  { value: "billable", labelKey: "expenses.tab_billable" },
  { value: "unbilled", labelKey: "expenses.tab_unbilled" },
];
// The schedules, a list of its own beside the expenses.
const RECURRING = "recurring";
const RECURRING_PATH = "/expenses/recurring";

/** The list filters other than the tab, as query parameters. */
function filterParams(
  search: string,
  dateRange: { from?: string; to?: string },
  customerId?: string,
) {
  const params: Record<string, string> = {};
  if (search) params.search = search;
  if (dateRange.from) params.date_from = dateRange.from;
  if (dateRange.to) params.date_to = dateRange.to;
  if (customerId) params.customer_id = customerId;
  return params;
}

/** The tab, as query parameters. */
function tabParams(tab: BillableFilter): Record<string, string> {
  if (tab === "billable") return { billable: "true" };
  if (tab === "unbilled") return { billable: "true", billed: "false" };
  return {};
}

export default function Expenses() {
  const { t } = useTranslation();
  const plural = usePlural();
  const formatCount = useFormatCount();
  const [expenses, setExpenses] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  // The tab the rows on screen belong to.
  const [loadedView, setLoadedView] = useState<BillableFilter | null>(null);
  const [counts, setCounts] = useState<ExpenseCounts | null>(null);
  const [countsVersion, setCountsVersion] = useState(0);
  const [schedules, setSchedules] = useState<RecurringExpense[] | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<{ from?: string; to?: string }>({});
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const customerId = customer?.id;
  const [billable, setBillable] = useState<BillableFilter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortState | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; id: string | null }>({
    open: false,
    id: null,
  });
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { id } = useParams<{ id?: string }>();
  const can = useCan();
  const canCreate = can("expenses", "create");
  const canEdit = can("expenses", "update");
  const canDelete = can("expenses", "delete");
  // Re-billing updates the expense and writes an invoice, so it needs both.
  const canRebill = canEdit && can("invoices", "create");
  // The check boxes are there for either of the two buttons for ticked rows.
  const canSelect = canDelete || canRebill;
  const isNew = location.pathname === "/expenses/new";
  const onRecurring = location.pathname === RECURRING_PATH;
  const isSchedule = !!id && location.pathname === `${RECURRING_PATH}/${id}`;
  const isForm = isNew || (!!id && isRecordId(id));
  const { key: formKey, onCreated } = useOwnForm(id);

  // Typing in the search sends a request per key; only the latest one may land.
  const listRequest = useRef(0);
  const fetchExpenses = useCallback(async () => {
    const request = ++listRequest.current;
    const res = await api.listExpenses({
      page: String(page),
      limit: "20",
      ...filterParams(search, dateRange, customerId),
      ...tabParams(billable),
    });
    if (request !== listRequest.current) return;
    const shownPage = pageWithRows(page, res.data);
    if (shownPage !== page) return setPage(shownPage);
    setExpenses(res.data.items);
    setTotal(res.data.total);
    setLoadedView(billable);
  }, [page, search, dateRange, customerId, billable]);

  useEffect(() => {
    if (!isForm) fetchExpenses();
  }, [fetchExpenses, isForm]);

  // The tab numbers follow the other filters, not the tab itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: countsVersion asks for a refetch after a change
  useEffect(() => {
    if (isForm) return;
    let cancelled = false;
    api
      .getExpenseCounts(filterParams(search, dateRange, customerId))
      .then((res) => {
        if (!cancelled) setCounts(res.data);
      })
      .catch(() => {
        // The tabs work without numbers.
      });
    return () => {
      cancelled = true;
    };
  }, [isForm, search, dateRange, customerId, countsVersion]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: countsVersion asks for a refetch after a change
  useEffect(() => {
    if (isForm) return;
    let cancelled = false;
    api
      .listRecurringExpenses()
      .then((res) => {
        if (!cancelled) setSchedules(res.data);
      })
      .catch(() => {
        if (!cancelled) setSchedules([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isForm, countsVersion]);
  // After a change, the rows and the numbers both need a new look.
  const refresh = () => {
    fetchExpenses();
    setCountsVersion((v) => v + 1);
  };

  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (isForm) return;
    const hid = consumeRowHighlight("expense");
    if (hid) {
      setHighlightId(hid);
      const tmr = setTimeout(() => setHighlightId(null), 5000);
      return () => clearTimeout(tmr);
    }
  }, [isForm]);

  const openNew = () => navigate(onRecurring ? "/expenses/new?repeat=1" : "/expenses/new");
  useNewEntityShortcut(openNew, canCreate && !isForm);

  const { label: dateLabel, active: dateActive } = useDateRangeLabel(dateRange);

  const expenseColumns = [
    { key: "expense_date", label: t("expenses.date"), required: true },
    { key: "vendor", label: t("expenses.vendor") },
    { key: "category", label: t("expenses.category") },
    { key: "customer", label: t("expenses.customer") },
    { key: "total", label: t("expenses.amount") },
    { key: "billable", label: t("expenses.billable") },
  ];
  const { isVisible: isColVisible } = useColumnVisibility("inkvoice-cols-expenses");
  const visibleColCount =
    (canSelect ? 1 : 0) + // checkbox
    expenseColumns.filter((c) => isColVisible(c.key)).length +
    (canEdit || canDelete ? 1 : 0); // actions

  if (isForm) {
    return (
      <ExpenseForm
        key={`${isSchedule ? "schedule" : "expense"} ${formKey}`}
        onCreated={onCreated}
        schedule={isSchedule}
        onSave={(path = "/expenses") => {
          navigate(path);
          fetchExpenses();
        }}
      />
    );
  }

  const sorted = sortData(expenses, sort);
  const allIds = sorted.map((e: any) => e.id);
  const allSelected = allIds.length > 0 && allIds.every((x: string) => selected.has(x));
  const someSelected = allIds.some((x: string) => selected.has(x));
  const totalPages = Math.ceil(total / 20);

  const toggleSelect = (rowId: string) => {
    const next = new Set(selected);
    if (next.has(rowId)) next.delete(rowId);
    else next.add(rowId);
    setSelected(next);
  };
  const toggleAll = () => {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(allIds));
  };
  const handleSort = (key: string, direction: "asc" | "desc" | null) => {
    setSort(direction ? { key, direction } : null);
  };

  const handleDelete = async () => {
    if (!deleteConfirm.id) return;
    setActionLoading(true);
    try {
      await api.deleteExpense(deleteConfirm.id);
      toast.success(t("expenses.expense_deleted"));
      // A tick on it would stop the others from being re-billed.
      setSelected((ids) => new Set([...ids].filter((x) => x !== deleteConfirm.id)));
      refresh();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setDeleteConfirm({ open: false, id: null });
    }
  };

  const handleBatchDelete = async () => {
    setActionLoading(true);
    try {
      const res = await api.batchExpenses(Array.from(selected), "delete");
      if (res.data.succeeded > 0)
        toast.success(plural("expenses.batch_deleted", res.data.succeeded));
      if (res.data.failed > 0) toast.error(plural("expenses.batch_delete_failed", res.data.failed));
      setSelected(new Set());
      refresh();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setBatchDeleteOpen(false);
    }
  };

  const handleRebill = async () => {
    setActionLoading(true);
    try {
      const { invoice_ids } = (await api.rebillExpenses(Array.from(selected))).data;
      toast.success(plural("expenses.rebill_drafts", invoice_ids.length));
      setSelected(new Set());
      if (invoice_ids.length === 1) navigate(`/invoices/${invoice_ids[0]}`);
      else refresh();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
    }
  };

  const hasFilters = dateActive || !!customer || !!search;
  // Until this tab's rows arrive, the total on screen is the last tab's.
  const loaded = loadedView === billable;
  const clearFilters = () => {
    setSearch("");
    setDateRange({});
    setCustomer(null);
    setPage(1);
  };
  const tabCount = (tab: BillableFilter) => {
    if (!counts) return undefined;
    const { not_billable, unbilled, billed } = counts.by_billing;
    if (tab === "billable") return unbilled + billed;
    if (tab === "unbilled") return unbilled;
    return not_billable + unbilled + billed;
  };
  const billingTabs = [
    ...BILLING_TABS.map((tab) => ({
      value: tab.value as string,
      label: t(tab.labelKey),
      count: tabCount(tab.value),
    })),
    { value: RECURRING, label: t("expenses.tab_recurring"), count: schedules?.length },
  ];
  const currentTab = onRecurring ? RECURRING : billable;
  const selectTab = (value: string) => {
    if (value === RECURRING) {
      setSelected(new Set());
      navigate(RECURRING_PATH);
      return;
    }
    setBillable(value as BillableFilter);
    setPage(1);
    if (onRecurring) navigate("/expenses");
  };

  const header = (
    <>
      <PageHeader
        title={t("expenses.title")}
        count={counts ? plural("expenses.expense_count", counts.total) : null}
      >
        {canCreate && !onRecurring && (
          <PageAction
            variant="outline"
            icon={Upload}
            label={t("import.import_button")}
            onClick={() => setImportOpen(true)}
          />
        )}
        {can("expenses", "export") && !onRecurring && (
          <PageAction
            variant="outline"
            icon={Download}
            label={t("common.export_csv")}
            onClick={() =>
              window.open(
                api.exportCsvUrl("expenses", {
                  ...filterParams(search, dateRange, customerId),
                  ...tabParams(billable),
                }),
                "_blank",
              )
            }
          />
        )}
        {canCreate && (
          <PageAction
            icon={Plus}
            label={t(onRecurring ? "expenses.add_recurring" : "expenses.add_expense")}
            title={`${t(onRecurring ? "expenses.add_recurring" : "expenses.add_expense")} (N)`}
            onClick={openNew}
          />
        )}
      </PageHeader>

      <Tabs value={currentTab} onValueChange={(v) => selectTab(String(v))}>
        <OverflowTabsList
          tabs={billingTabs}
          value={currentTab}
          onValueChange={selectTab}
          moreLabel={t("common.more")}
        />
      </Tabs>
    </>
  );

  if (onRecurring) {
    return (
      <div className="space-y-4">
        {header}
        <RecurringExpenses schedules={schedules} onChanged={() => setCountsVersion((v) => v + 1)} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {header}

      <BatchActionToolbar selectedCount={selected.size} onClear={() => setSelected(new Set())}>
        {canRebill && (
          <Button size="xs" variant="outline" disabled={actionLoading} onClick={handleRebill}>
            {t("expenses.rebill")}
          </Button>
        )}
        {canDelete && (
          <Button size="xs" variant="destructive" onClick={() => setBatchDeleteOpen(true)}>
            {t("common.delete")}
          </Button>
        )}
      </BatchActionToolbar>

      <div className="table-panel">
        <ListToolbar>
          <SearchField
            placeholder={t("expenses.search_placeholder")}
            value={search}
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
          />
          <DateRangeFilter
            value={dateRange}
            onChange={(r) => {
              setDateRange(r);
              setPage(1);
            }}
            clearInChips
          />
          {can("customers", "read") && (
            <CustomerCombobox
              value={customerId ?? ""}
              onChange={(_id, picked) => {
                setCustomer(picked);
                setPage(1);
              }}
              noneLabel={t("expenses.all_customers")}
              aria-label={`${t("expenses.customer")}: ${customer?.name ?? t("expenses.all_customers")}`}
              className={cn(
                "w-48 max-sm:w-auto max-sm:min-w-36 max-sm:flex-1",
                customer && activeFilterButtonClass,
              )}
            />
          )}
          <div className="ml-auto max-sm:hidden">
            <ColumnVisibilityMenu
              storageKey="inkvoice-cols-expenses"
              columns={expenseColumns}
              iconOnly
            />
          </div>
        </ListToolbar>

        {hasFilters && (
          <FilterChipsBar
            onClearAll={clearFilters}
            summary={
              counts && loaded
                ? t("common.shown_of", {
                    shown: formatCount(total),
                    total: plural("expenses.expense_count", counts.total),
                  })
                : null
            }
          >
            {dateActive && (
              <FilterChip
                label={t("expenses.date")}
                value={dateLabel}
                removeLabel={t("common.remove_filter", { filter: t("expenses.date") })}
                onRemove={() => {
                  setDateRange({});
                  setPage(1);
                }}
              />
            )}
            {customer && (
              <FilterChip
                label={t("expenses.customer")}
                value={customer.name}
                removeLabel={t("common.remove_filter", { filter: t("expenses.customer") })}
                onRemove={() => {
                  setCustomer(null);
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
          </FilterChipsBar>
        )}

        <Table>
          <TableHeader>
            <TableRow>
              {canSelect && (
                <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={allSelected}
                    aria-label={t("common.select_all_rows")}
                    indeterminate={someSelected && !allSelected}
                    onCheckedChange={toggleAll}
                  />
                </TableCell>
              )}
              {isColVisible("expense_date") && (
                <SortableColumnHeader
                  label={t("expenses.date")}
                  sortKey="expense_date"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("vendor") && (
                <SortableColumnHeader
                  label={t("expenses.vendor")}
                  sortKey="vendor"
                  currentSort={sort}
                  onSort={handleSort}
                  className={MAIN_COLUMN}
                />
              )}
              {isColVisible("category") && (
                <SortableColumnHeader
                  label={t("expenses.category")}
                  sortKey="category"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("customer") && (
                <SortableColumnHeader
                  label={t("expenses.customer")}
                  sortKey="customer_name"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("total") && (
                <SortableColumnHeader
                  label={t("expenses.amount")}
                  sortKey="total"
                  currentSort={sort}
                  onSort={handleSort}
                  className="text-right"
                />
              )}
              {isColVisible("billable") && (
                <SortableColumnHeader
                  label={t("expenses.billable")}
                  sortKey="is_billable"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {(canEdit || canDelete) && (
                <TableCell
                  className={cn(WIDE_ONLY, "w-[100px] font-medium text-sm text-muted-foreground")}
                >
                  {t("common.actions")}
                </TableCell>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loaded && sorted.length === 0 && (
              <TableRow>
                <TableCell colSpan={visibleColCount} className="p-0">
                  {hasFilters ? (
                    <EmptyState
                      icon={SearchX}
                      title={t("expenses.no_matches_title")}
                      description={t("expenses.no_matches_filters")}
                      actionLabel={t("common.clear_all")}
                      onAction={clearFilters}
                    />
                  ) : billable === "billable" ? (
                    <EmptyState
                      icon={Receipt}
                      title={t("expenses.billable_empty_title")}
                      description={t("expenses.billable_empty_description")}
                    />
                  ) : billable === "unbilled" ? (
                    <EmptyState
                      icon={Receipt}
                      title={t("expenses.unbilled_empty_title")}
                      description={t("expenses.unbilled_empty_description")}
                    />
                  ) : (
                    <EmptyState
                      icon={Receipt}
                      title={t("expenses.empty_title")}
                      description={t("expenses.empty_description")}
                      actionLabel={t("expenses.add_expense")}
                      onAction={canCreate ? () => navigate("/expenses/new") : undefined}
                    />
                  )}
                </TableCell>
              </TableRow>
            )}
            {sorted.map((e: any) => (
              <TableRow
                key={e.id}
                data-state={selected.has(e.id) ? "selected" : undefined}
                className={cn(
                  "cursor-pointer hover:bg-accent/50 transition-colors",
                  highlightId === e.id && "row-just-created",
                )}
                onClick={() => navigate(`/expenses/${e.id}`)}
              >
                {canSelect && (
                  <TableCell className="w-10" onClick={(ev) => ev.stopPropagation()}>
                    <Checkbox
                      checked={selected.has(e.id)}
                      aria-label={t("common.select_row", {
                        name: e.vendor || e.description || e.expense_date,
                      })}
                      onCheckedChange={() => toggleSelect(e.id)}
                    />
                  </TableCell>
                )}
                {isColVisible("expense_date") && (
                  <TableCell className={cn(WIDE_ONLY, "text-muted-foreground tabular-nums")}>
                    {formatDate(e.expense_date)}
                  </TableCell>
                )}
                {isColVisible("vendor") && (
                  <TableCell className={cn(MAIN_COLUMN, WRAPPED, "font-medium")}>
                    {e.vendor || "-"}
                    {!!e.has_receipt && (
                      <Paperclip
                        className="ml-1.5 inline h-3.5 w-3.5 text-muted-foreground"
                        role="img"
                        aria-label={t("expenses.has_receipt")}
                      />
                    )}
                    {!!e.recurring_expense_id && (
                      <Repeat
                        className="ml-1.5 inline h-3.5 w-3.5 text-muted-foreground"
                        role="img"
                        aria-label={t("expenses.is_recurring")}
                      />
                    )}
                    <PhoneLine>
                      {[
                        formatDate(e.expense_date),
                        e.category,
                        e.customer_name,
                        e.is_billable &&
                          t(e.billed_invoice_id ? "expenses.billed" : "expenses.billable"),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </PhoneLine>
                  </TableCell>
                )}
                {isColVisible("category") && (
                  <TableCell className={WIDE_ONLY}>
                    {e.category ? (
                      <Badge variant="secondary">{e.category}</Badge>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                )}
                {isColVisible("customer") && (
                  <TableCell className={cn(WIDE_ONLY, WRAPPED, "text-muted-foreground")}>
                    {e.customer_name || "-"}
                  </TableCell>
                )}
                {isColVisible("total") && (
                  <TableCell className="text-right tabular-nums font-medium">
                    {formatCurrency(e.total, e.currency)}
                    {!!e.distance && (
                      <div className="text-xs font-normal text-muted-foreground">
                        {formatMileage(e, e.currency)}
                      </div>
                    )}
                  </TableCell>
                )}
                {isColVisible("billable") && (
                  <TableCell className={WIDE_ONLY}>
                    {e.is_billable ? (
                      <Badge
                        variant="default"
                        className={
                          e.billed_invoice_id
                            ? "border-transparent bg-success-soft text-success"
                            : "border-transparent bg-warning-soft text-warning"
                        }
                      >
                        {e.billed_invoice_id ? t("expenses.billed") : t("expenses.billable")}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </TableCell>
                )}
                {(canEdit || canDelete) && (
                  <TableCell className={WIDE_ONLY} onClick={(ev) => ev.stopPropagation()}>
                    <div className="flex gap-1">
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("common.edit")}
                          onClick={() => navigate(`/expenses/${e.id}`)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("common.delete")}
                          onClick={() => setDeleteConfirm({ open: true, id: e.id })}
                        >
                          <Trash2 className="h-4 w-4" />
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
        open={deleteConfirm.open}
        onOpenChange={(open) => {
          if (!open) setDeleteConfirm({ open: false, id: null });
        }}
        title={t("expenses.delete_title")}
        description={t("expenses.delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={actionLoading}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={plural("expenses.batch_delete_title", selected.size)}
        description={t("expenses.batch_delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleBatchDelete}
        loading={actionLoading}
      />

      <CsvImportDialog
        resource="expenses"
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={refresh}
      />
    </div>
  );
}
