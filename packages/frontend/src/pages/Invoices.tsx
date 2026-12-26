import {
  Download,
  FileText,
  Plus,
  ReceiptText,
  RotateCcw,
  SearchX,
  Trash2,
  TriangleAlert,
  Upload,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api, type InvoiceCounts, type InvoiceStatus } from "@/api/client";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { GroupPaymentDialog } from "@/components/invoices/GroupPaymentDialog";
import { InvoiceNumber } from "@/components/invoices/InvoiceNumber";
import {
  InvoiceAmount,
  InvoiceOpenAmount,
  InvoiceStatusCell,
} from "@/components/invoices/InvoiceStatus";
import { BatchActionToolbar } from "@/components/shared/BatchActionToolbar";
import {
  ColumnVisibilityMenu,
  useColumnVisibility,
} from "@/components/shared/ColumnVisibilityMenu";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CsvImportDialog } from "@/components/shared/CsvImportDialog";
import { DateRangeFilter, useDateRangeLabel } from "@/components/shared/DateRangeFilter";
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
import { type CurrentFilters, SavedFiltersMenu } from "@/components/shared/SavedFiltersMenu";
import {
  SortableColumnHeader,
  type SortState,
  sortData,
} from "@/components/shared/SortableColumnHeader";
import { TagsFilter } from "@/components/shared/TagsFilter";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { useNewEntityShortcut } from "@/hooks/use-new-entity-shortcut";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { consumeRowHighlight } from "@/lib/highlight-row";
import { pageWithRows } from "@/lib/list-page";
import { isRecordId } from "@/lib/record-id";
import { cn, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

const InvoiceForm = lazy(() => import("@/pages/InvoiceForm"));
const InvoiceView = lazy(() => import("@/pages/InvoiceView"));

function InvoicePageFallback() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center justify-center py-20" role="status">
      <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
      <span className="sr-only">{t("common.loading")}</span>
    </div>
  );
}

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
  { value: "written_off", labelKey: "invoices.tab_written_off", priority: 8 },
];

/** The list filters other than status, as query parameters. */
function filterParams(filters: {
  search: string;
  customerId: string | null;
  dateRange: { from?: string; to?: string };
  tags: string[];
  disputed: boolean;
}): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.search) params.search = filters.search;
  if (filters.customerId) params.customer_id = filters.customerId;
  if (filters.dateRange.from) params.from = filters.dateRange.from;
  if (filters.dateRange.to) params.to = filters.dateRange.to;
  if (filters.tags.length > 0) params.tags = filters.tags.join(",");
  if (filters.disputed) params.disputed = "true";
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
  "written_off",
  "credit_notes",
  "trash",
]);

/** The translation key part for a batch action, such as mark_sent for "mark-sent". */
function batchKey(action: string): string {
  return action.replace(/-/g, "_");
}

export default function Invoices() {
  const { t } = useTranslation();
  // Totals in another currency name it. Only admins read Settings, so for the
  // other roles the base currency is unknown and no code shows.
  const baseCurrency = useSettingsStore((s) => s.settings.base_currency || s.settings.currency);
  const plural = usePlural();
  const formatCount = useFormatCount();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  // The view (status tab, credit notes or trash) the rows on screen belong to.
  const [loadedView, setLoadedView] = useState<string | null>(null);
  const [counts, setCounts] = useState<InvoiceCounts | null>(null);
  const [countsVersion, setCountsVersion] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const seenRows = useRef(new Map<string, any>());
  const [sort, setSort] = useState<SortState | null>(null);
  const [dateRange, setDateRange] = useState<{ from?: string; to?: string }>({});
  const [tags, setTags] = useState<string[]>([]);
  const [disputed, setDisputed] = useState(false);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [batchAction, setBatchAction] = useState<{ action: string; label: string } | null>(null);
  const confirmation = useConfirmationChoice();
  const [batchLoading, setBatchLoading] = useState(false);
  const [applyPaymentOpen, setApplyPaymentOpen] = useState(false);
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const can = useCan();
  const canCreate = can("invoices", "create");
  const [importOpen, setImportOpen] = useState(false);

  const isNew = location.pathname === "/invoices/new";
  const isEdit = location.pathname.endsWith("/edit");
  const isView = Boolean(id && isRecordId(id) && !isNew && !isEdit);
  const isList = !isNew && !isEdit && !isView;
  const statusFilter = id && INVOICE_LIST_SEGMENTS.has(id) ? id : "all";
  const isTrash = statusFilter === "trash";
  const isCreditNotes = statusFilter === "credit_notes";
  // Marked as paid, a credit note gets what goes back to the customer, no payment.
  const isRefund = isCreditNotes && batchAction?.action === "mark-paid";
  const batchText = isRefund ? "refund" : batchKey(batchAction?.action ?? "");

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
        ...filterParams({ search, customerId: customerIdFilter, dateRange, tags, disputed }),
      };
      // The server sorts the whole list, not only the page on screen.
      if (sort) {
        params.sort = sort.key;
        params.order = sort.direction;
      }
      if (isCreditNotes) {
        params.type = "credit_note";
      } else if (statusFilter !== "all") {
        params.status = statusFilter;
      }
      res = await api.listInvoices(params);
    }
    if (request !== listRequest.current) return;
    const shownPage = pageWithRows(page, res.data);
    if (shownPage !== page) return setPage(shownPage);
    setInvoices(res.data.items);
    setTotal(res.data.total);
    setLoadedView(statusFilter);
  }, [
    page,
    search,
    statusFilter,
    customerIdFilter,
    isTrash,
    isCreditNotes,
    dateRange,
    tags,
    disputed,
    sort,
  ]);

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
      .getInvoiceCounts(
        filterParams({ search, customerId: customerIdFilter, dateRange, tags, disputed }),
      )
      .then((res) => {
        if (!cancelled) setCounts(res.data);
      })
      .catch(() => {
        // The tabs work without numbers.
      });
    return () => {
      cancelled = true;
    };
  }, [isList, search, customerIdFilter, dateRange, tags, disputed, countsVersion]);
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
        {/* Its own page each: an invoice and its credit notes link to each other. */}
        <InvoiceView key={id} onBack={() => navigate("/invoices/all")} />
      </Suspense>
    );
  }

  // The trash has no sort of its own on the server: its page is sorted here.
  const sorted = isTrash ? sortData(invoices, sort) : invoices;
  const allIds = sorted.map((inv: any) => inv.id);
  const allSelected = allIds.length > 0 && allIds.every((id: string) => selected.has(id));
  const someSelected = allIds.some((id: string) => selected.has(id));
  const totalPages = Math.ceil(total / 20);

  // Apply Payment works on open invoices of one customer.
  // The ticks stay when the list moves to another page, so the rows ticked on
  // earlier pages are kept as they were last seen.
  for (const inv of invoices) seenRows.current.set(inv.id, inv);
  const pickedInvoices = [...selected].flatMap((id) => seenRows.current.get(id) ?? []);
  const pickedCustomers = new Set(pickedInvoices.map((inv: any) => inv.customer_id));
  const allPickedOpen = pickedInvoices.every((inv: any) =>
    ["sent", "partially_paid", "overdue"].includes(inv.status),
  );
  const pickedCurrencies = new Set(pickedInvoices.map((inv: any) => inv.currency));
  const applyPaymentBlocked =
    pickedCustomers.size > 1
      ? t("invoices.record_payment_one_customer")
      : pickedCurrencies.size > 1
        ? t("invoices.record_payment_one_currency")
        : null;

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
    // A new order starts on page 1. In the trash only the page on screen changes.
    if (!isTrash) setPage(1);
  };

  const executeBatch = async () => {
    if (!batchAction) return;
    setBatchLoading(true);
    try {
      const ids = Array.from(selected);
      const sendConfirmation =
        batchAction.action === "mark-paid" && !isRefund ? confirmation.value : undefined;
      const res = isTrash
        ? await api.batchTrashInvoices(ids, batchAction.action)
        : await api.batchInvoices(ids, batchAction.action, sendConfirmation);
      if (res.data.succeeded > 0)
        toast.success(plural(`invoices.batch_done.${batchText}`, res.data.succeeded), {
          description: sendConfirmation && t("payment_confirmation.toast_background"),
        });
      const [first] = res.data.errors;
      if (first)
        toast.error(plural("invoices.batch_not_changed", res.data.failed), {
          description: formatApiError(
            new ApiError(first.reason, 409, undefined, first.code, first.data),
            t,
          ),
        });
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
  const hasFilters = !!customerIdFilter || dateActive || tags.length > 0 || !!search || disputed;
  // Until this view's rows arrive, the totals on screen are the last view's.
  const loaded = loadedView === statusFilter;
  const clearFilters = () => {
    setSearch("");
    setDateRange({});
    setTags([]);
    setDisputed(false);
    setPage(1);
    if (customerIdFilter || customerNameFilter) navigate(`/invoices/${statusFilter}`);
  };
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
      <PageHeader
        title={
          isTrash
            ? t("invoices.trash")
            : isCreditNotes
              ? t("invoices.tab_credit_notes")
              : t("invoices.title")
        }
        count={headerCount}
      >
        {!isTrash && canCreate && can("customers", "create") && (
          <PageAction
            variant="outline"
            icon={Upload}
            label={t("import.import_button_invoices")}
            onClick={() => setImportOpen(true)}
          />
        )}
        {!isTrash && can("invoices", "export") && (
          <PageAction
            variant="outline"
            icon={Download}
            label={t("common.export_csv")}
            onClick={() => {
              const params = filterParams({
                search,
                customerId: customerIdFilter,
                dateRange,
                tags,
                disputed,
              });
              if (isCreditNotes) params.type = "credit_note";
              else if (statusFilter !== "all") params.status = statusFilter;
              window.open(api.exportCsvUrl("invoices", params), "_blank");
            }}
          />
        )}
        {!isTrash && canCreate && (
          <PageAction
            icon={Plus}
            label={t("invoices.new_invoice")}
            title={`${t("invoices.new_invoice")} (N)`}
            onClick={() => navigate("/invoices/new")}
          />
        )}
      </PageHeader>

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
              {pickedInvoices.length > 0 && allPickedOpen && (
                // Not `disabled`: a tap has to say why it is off, as a phone shows no tooltip.
                <Button
                  size="xs"
                  variant="outline"
                  aria-disabled={!!applyPaymentBlocked}
                  className="aria-disabled:opacity-50 aria-disabled:hover:bg-card"
                  title={applyPaymentBlocked ?? undefined}
                  aria-label={
                    applyPaymentBlocked
                      ? `${t("invoices.record_payment")}: ${applyPaymentBlocked}`
                      : undefined
                  }
                  onClick={() =>
                    applyPaymentBlocked
                      ? toast.info(applyPaymentBlocked)
                      : setApplyPaymentOpen(true)
                  }
                >
                  {applyPaymentBlocked && (
                    <TriangleAlert className="size-3.5 text-warning" aria-hidden="true" />
                  )}
                  {t("invoices.record_payment")}
                </Button>
              )}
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
                onClick={() => {
                  confirmation.reset();
                  setBatchAction({ action: "mark-paid", label: t("invoices.mark_paid") });
                }}
              >
                {t("invoices.mark_paid")}
              </Button>
            </>
          )}
          {can("invoices", "void") && (
            <>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setBatchAction({
                    action: "void",
                    label: t(`invoices.void_invoice${selected.size > 1 ? "s" : ""}`),
                  })
                }
              >
                {t("invoices.void")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  setBatchAction({ action: "write-off", label: t("invoices.write_off") })
                }
              >
                {t("invoices.write_off")}
              </Button>
            </>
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
          <ListToolbar>
            <SearchField
              placeholder={t("invoices.search_placeholder")}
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
                disputed,
              }}
              onApply={(preset: CurrentFilters) => {
                setSearch(preset.search ?? "");
                setDateRange({ from: preset.date_from, to: preset.date_to });
                setDisputed(!!preset.disputed);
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
          </ListToolbar>
        )}

        {!isTrash && hasFilters && (
          <FilterChipsBar
            onClearAll={clearFilters}
            summary={
              collectionTotal !== null && loaded
                ? t("common.shown_of", {
                    shown: formatCount(total),
                    total: collectionLabel(collectionTotal),
                  })
                : null
            }
          >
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
            {disputed && (
              <FilterChip
                label={t("invoices.status")}
                value={t("invoices.disputed")}
                removeLabel={t("common.remove_filter", { filter: t("invoices.disputed") })}
                onRemove={() => {
                  setDisputed(false);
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
          </FilterChipsBar>
        )}

        <Table>
          <TableHeader>
            <TableRow>
              {canBatch && (
                <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={allSelected}
                    aria-label={t("common.select_all_rows")}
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
                  className={MAIN_COLUMN}
                />
              )}
              {isColVisible("customer_name") && (
                <SortableColumnHeader
                  label={t("invoices.customer")}
                  sortKey="customer_name"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("issue_date") && (
                <SortableColumnHeader
                  label={t("invoices.issue_date")}
                  sortKey="issue_date"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("due_date") && (
                <SortableColumnHeader
                  label={t("invoices.due_date")}
                  sortKey="due_date"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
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
                  className={WIDE_ONLY}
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
              const isOverdue = inv.status === "overdue";
              return (
                <TableRow
                  key={inv.id}
                  data-state={selected.has(inv.id) ? "selected" : undefined}
                  className={cn(
                    "cursor-pointer hover:bg-accent/50 transition-colors",
                    isOverdue && "row-overdue",
                    highlightId === inv.id && "row-just-created",
                  )}
                  onClick={() => navigate(`/invoices/${inv.id}`)}
                >
                  {canBatch && (
                    <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.has(inv.id)}
                        aria-label={t("common.select_row", { name: inv.invoice_number })}
                        onCheckedChange={() => toggleSelect(inv.id)}
                      />
                    </TableCell>
                  )}
                  {isColVisible("invoice_number") && (
                    <TableCell className={cn(MAIN_COLUMN, "font-medium")}>
                      <InvoiceNumber invoice={inv} />
                      <PhoneLine>{inv.customer_name}</PhoneLine>
                    </TableCell>
                  )}
                  {isColVisible("customer_name") && (
                    <TableCell className={cn(WIDE_ONLY, WRAPPED)}>{inv.customer_name}</TableCell>
                  )}
                  {isColVisible("issue_date") && (
                    <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                      {formatDate(inv.issue_date)}
                    </TableCell>
                  )}
                  {isColVisible("due_date") && (
                    <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                      {inv.due_date ? formatDate(inv.due_date) : "-"}
                    </TableCell>
                  )}
                  {isColVisible("total") && (
                    <TableCell className="text-right tabular-nums font-medium">
                      <InvoiceAmount
                        amount={inv.total}
                        currency={inv.currency}
                        baseCurrency={baseCurrency}
                      />
                      <InvoiceOpenAmount invoice={inv} />
                      <div className="mt-1 flex justify-end sm:hidden">
                        <InvoiceStatusCell invoice={inv} daysClassName="hidden" />
                      </div>
                    </TableCell>
                  )}
                  {isColVisible("status") && (
                    <TableCell className={WIDE_ONLY}>
                      <InvoiceStatusCell invoice={inv} />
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

      {pickedCustomers.size === 1 && pickedCurrencies.size === 1 && (
        <GroupPaymentDialog
          open={applyPaymentOpen}
          onOpenChange={setApplyPaymentOpen}
          customerId={[...pickedCustomers][0] as string}
          currency={[...pickedCurrencies][0] as string}
          initialInvoiceIds={pickedInvoices.map((inv: any) => inv.id)}
          onSuccess={() => {
            setSelected(new Set());
            fetchInvoices();
            setCountsVersion((v) => v + 1);
          }}
        />
      )}

      <ConfirmDialog
        open={!!batchAction}
        onOpenChange={(open) => {
          if (!open) setBatchAction(null);
        }}
        title={batchAction ? plural(`invoices.batch_title.${batchText}`, selected.size) : ""}
        description={
          {
            delete: t("invoices.confirm_delete"),
            "permanent-delete": t("invoices.confirm_permanent_delete"),
            restore: t("invoices.confirm_restore"),
            "mark-sent": t("invoices.batch_confirm.mark_sent"),
            "mark-paid": t(`invoices.batch_confirm.${isRefund ? "refund" : "mark_paid"}`),
            void: t("invoices.batch_confirm.void"),
            "write-off": t("invoices.batch_confirm.write_off"),
          }[batchAction?.action ?? ""] ?? ""
        }
        confirmLabel={batchAction?.label || t("common.confirm")}
        cancelLabel={batchAction?.action === "void" ? t("common.back") : undefined}
        variant={
          batchAction?.action === "delete" ||
          batchAction?.action === "permanent-delete" ||
          batchAction?.action === "void"
            ? "destructive"
            : "default"
        }
        onConfirm={executeBatch}
        loading={batchLoading}
      >
        {batchAction?.action === "mark-paid" && !isRefund && confirmation.offered && (
          <ConfirmationCheckbox checked={confirmation.checked} onChange={confirmation.setChecked} />
        )}
      </ConfirmDialog>
      <CsvImportDialog
        resource="invoices"
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={() => {
          fetchInvoices();
          setCountsVersion((v) => v + 1);
        }}
      />
    </div>
  );
}
