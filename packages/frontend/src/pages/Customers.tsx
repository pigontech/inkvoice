import { Download, Pencil, Plus, SearchX, Trash2, Upload, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { BatchActionToolbar } from "@/components/shared/BatchActionToolbar";
import {
  ColumnVisibilityMenu,
  useColumnVisibility,
} from "@/components/shared/ColumnVisibilityMenu";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CsvImportDialog } from "@/components/shared/CsvImportDialog";
import { EmptyState } from "@/components/shared/EmptyState";
import { FilterChip } from "@/components/shared/FilterChip";
import {
  FilterChipsBar,
  ListToolbar,
  PageAction,
  PageHeader,
  SearchField,
} from "@/components/shared/ListPage";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY, WRAPPED } from "@/components/shared/PhoneRow";
import {
  SortableColumnHeader,
  type SortState,
  sortData,
} from "@/components/shared/SortableColumnHeader";
import { TagsFilter } from "@/components/shared/TagsFilter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { useCan } from "@/hooks/use-can";
import { useListAddress } from "@/hooks/use-list-address";
import { useNewEntityShortcut } from "@/hooks/use-new-entity-shortcut";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { consumeRowHighlight } from "@/lib/highlight-row";
import { rememberList } from "@/lib/list-address";
import { pageWithRows } from "@/lib/list-page";
import { cn } from "@/lib/utils";
import CustomerForm from "@/pages/CustomerForm";

export default function Customers() {
  const { t } = useTranslation();
  const plural = usePlural();
  const formatCount = useFormatCount();
  const [customers, setCustomers] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  // How many customers there are in all, whatever the filters.
  const [allCount, setAllCount] = useState<number | null>(null);
  const [countsVersion, setCountsVersion] = useState(0);
  const { query, page, search, tags, change } = useListAddress();
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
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
  const { id } = useParams();
  const can = useCan();
  const canCreate = can("customers", "create");
  const canEdit = can("customers", "update");
  const canDelete = can("customers", "delete");
  const isForm =
    location.pathname.includes("/new") || (id && location.pathname.includes("/customers/"));

  // Typing in the search sends a request per key; only the latest one may land.
  const listRequest = useRef(0);
  const fetchCustomers = useCallback(async () => {
    const request = ++listRequest.current;
    const params: Record<string, string> = { page: String(page), limit: "20" };
    if (search) params.search = search;
    if (tags.length > 0) params.tags = tags.join(",");
    const res = await api.listCustomers(params);
    if (request !== listRequest.current) return;
    const shownPage = pageWithRows(page, res.data);
    if (shownPage !== page) return change({ page: shownPage });
    setCustomers(res.data.items);
    setTotal(res.data.total);
    setLoaded(true);
  }, [page, search, tags, change]);

  useEffect(() => {
    fetchCustomers();
    // An answer that arrives after the list was left must not change the address.
    return () => {
      listRequest.current++;
    };
  }, [fetchCustomers]);
  useEffect(() => {
    if (!isForm) rememberList("/customers", query);
  }, [isForm, query]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: countsVersion asks for a refetch after a change
  useEffect(() => {
    let cancelled = false;
    api
      .getCustomerCounts()
      .then((res) => {
        if (!cancelled) setAllCount(res.data.total);
      })
      .catch(() => {
        // The header reads fine without the number.
      });
    return () => {
      cancelled = true;
    };
  }, [countsVersion]);
  // After a change, the rows and the number both need a new look.
  const refresh = () => {
    fetchCustomers();
    setCountsVersion((v) => v + 1);
  };
  useEffect(() => {
    api.listTags().then((r) => setTagSuggestions(r.data.map((t) => t.name)));
  }, []);
  useEffect(() => {
    setSelected(new Set());
  }, []);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (isForm) return;
    const id = consumeRowHighlight("customer");
    if (id) {
      setHighlightId(id);
      const t = setTimeout(() => setHighlightId(null), 5000);
      return () => clearTimeout(t);
    }
  }, [isForm]);

  useNewEntityShortcut(() => navigate("/customers/new"), canCreate && !isForm);

  const customerColumns = [
    { key: "name", label: t("customers.name"), required: true },
    { key: "email", label: t("customers.email") },
    { key: "phone", label: t("customers.phone") },
    { key: "invoice_count", label: t("nav.invoices") },
  ];
  const { isVisible: isColVisible } = useColumnVisibility("inkvoice-cols-customers");
  const visibleColCount =
    (canDelete ? 1 : 0) + // checkbox (batch delete is the only batch action)
    customerColumns.filter((c) => isColVisible(c.key)).length +
    (canEdit || canDelete ? 1 : 0); // actions

  if (isForm) {
    return (
      <CustomerForm
        // Its own form each: the details of one are not saved over another.
        key={id ?? "new"}
        onSave={() => {
          // When reached via "Add customer" from another page, return there and
          // hand off the new customer's id so the caller can auto-select it.
          const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;
          if (returnTo) {
            const addedCustomerId = consumeRowHighlight("customer");
            navigate(returnTo, { state: addedCustomerId ? { addedCustomerId } : undefined });
          } else {
            navigate("/customers");
            refresh();
          }
        }}
      />
    );
  }

  const sorted = sortData(customers, sort);
  const allIds = sorted.map((c: any) => c.id);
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

  const handleDelete = async () => {
    if (!deleteConfirm.id) return;
    setActionLoading(true);
    try {
      await api.deleteCustomer(deleteConfirm.id);
      toast.success(t("customers.customer_deleted"));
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
      const res = await api.batchCustomers(Array.from(selected), "delete");
      if (res.data.succeeded > 0)
        toast.success(plural("customers.batch_deleted", res.data.succeeded));
      const first = res.data.errors[0];
      if (first)
        toast.error(plural("customers.batch_delete_failed", res.data.failed), {
          description: formatApiError(
            new ApiError(first.reason, 409, undefined, first.code, first.data),
            t,
          ),
        });
      setSelected(new Set());
      refresh();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setBatchDeleteOpen(false);
    }
  };

  const hasFilters = tags.length > 0 || !!search;
  const clearFilters = () => {
    change({ search: "", tags: [] });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("customers.title")}
        count={allCount === null ? null : plural("customers.customer_count", allCount)}
      >
        {canCreate && (
          <PageAction
            variant="outline"
            icon={Upload}
            label={t("import.import_button")}
            onClick={() => setImportOpen(true)}
          />
        )}
        {can("customers", "export") && (
          <PageAction
            variant="outline"
            icon={Download}
            label={t("common.export_csv")}
            onClick={() => {
              const params: Record<string, string> = {};
              if (search) params.search = search;
              if (tags.length > 0) params.tags = tags.join(",");
              window.open(api.exportCsvUrl("customers", params), "_blank");
            }}
          />
        )}
        {canCreate && (
          <PageAction
            icon={Plus}
            label={t("customers.add_customer")}
            title={`${t("customers.add_customer")} (N)`}
            onClick={() => navigate("/customers/new")}
          />
        )}
      </PageHeader>

      <BatchActionToolbar selectedCount={selected.size} onClear={() => setSelected(new Set())}>
        <Button size="xs" variant="destructive" onClick={() => setBatchDeleteOpen(true)}>
          {t("common.delete")}
        </Button>
      </BatchActionToolbar>

      <div className="table-panel">
        <ListToolbar>
          <SearchField
            placeholder={t("customers.search_placeholder")}
            value={search}
            onChange={(value) => {
              change({ search: value });
            }}
          />
          <TagsFilter
            value={tags}
            onChange={(next) => {
              change({ tags: next });
            }}
            options={tagSuggestions}
          />
          <div className="ml-auto max-sm:hidden">
            <ColumnVisibilityMenu
              storageKey="inkvoice-cols-customers"
              columns={customerColumns}
              iconOnly
            />
          </div>
        </ListToolbar>

        {hasFilters && (
          <FilterChipsBar
            onClearAll={clearFilters}
            summary={
              allCount !== null && loaded
                ? t("common.shown_of", {
                    shown: formatCount(total),
                    total: plural("customers.customer_count", allCount),
                  })
                : null
            }
          >
            {tags.length > 0 && (
              <FilterChip
                label={t("tags.title")}
                value={tags.join(", ")}
                removeLabel={t("common.remove_filter", { filter: t("tags.title") })}
                onRemove={() => {
                  change({ tags: [] });
                }}
              />
            )}
            {search && (
              <FilterChip
                label={t("common.search")}
                value={search}
                removeLabel={t("common.remove_filter", { filter: t("common.search") })}
                onRemove={() => {
                  change({ search: "" });
                }}
              />
            )}
          </FilterChipsBar>
        )}

        <Table>
          <TableHeader>
            <TableRow>
              {canDelete && (
                <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={allSelected}
                    aria-label={t("common.select_all_rows")}
                    indeterminate={someSelected && !allSelected}
                    onCheckedChange={toggleAll}
                  />
                </TableCell>
              )}
              {isColVisible("name") && (
                <SortableColumnHeader
                  label={t("customers.name")}
                  sortKey="name"
                  currentSort={sort}
                  onSort={handleSort}
                  className={MAIN_COLUMN}
                />
              )}
              {isColVisible("email") && (
                <SortableColumnHeader
                  label={t("customers.email")}
                  sortKey="email"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("phone") && (
                <SortableColumnHeader
                  label={t("customers.phone")}
                  sortKey="phone"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("invoice_count") && (
                <SortableColumnHeader
                  label={t("nav.invoices")}
                  sortKey="invoice_count"
                  currentSort={sort}
                  onSort={handleSort}
                  className="text-right"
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
                      title={t("customers.no_matches_title")}
                      description={t("customers.no_matches_filters")}
                      actionLabel={t("common.clear_all")}
                      onAction={clearFilters}
                    />
                  ) : (
                    <EmptyState
                      icon={Users}
                      title={t("customers.empty_title")}
                      description={t("customers.empty_description")}
                      actionLabel={t("customers.add_customer")}
                      onAction={canCreate ? () => navigate("/customers/new") : undefined}
                    />
                  )}
                </TableCell>
              </TableRow>
            )}
            {sorted.map((c: any) => (
              <TableRow
                key={c.id}
                data-state={selected.has(c.id) ? "selected" : undefined}
                className={cn(
                  "cursor-pointer hover:bg-accent/50 transition-colors",
                  highlightId === c.id && "row-just-created",
                )}
                onClick={() => navigate(`/customers/${c.id}`)}
              >
                {canDelete && (
                  <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={selected.has(c.id)}
                      aria-label={t("common.select_row", { name: c.name })}
                      onCheckedChange={() => toggleSelect(c.id)}
                    />
                  </TableCell>
                )}
                {isColVisible("name") && (
                  <TableCell className={cn(MAIN_COLUMN, WRAPPED, "font-medium")}>
                    {c.name}
                    {c.contact_person && (
                      <div className="text-xs font-normal text-muted-foreground">
                        {c.contact_person}
                      </div>
                    )}
                    {c.email && <PhoneLine>{c.email}</PhoneLine>}
                    {c.phone && <PhoneLine>{c.phone}</PhoneLine>}
                  </TableCell>
                )}
                {isColVisible("email") && (
                  <TableCell className={cn(WIDE_ONLY, WRAPPED, "text-muted-foreground")}>
                    {c.email || "-"}
                  </TableCell>
                )}
                {isColVisible("phone") && (
                  <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                    {c.phone || "-"}
                  </TableCell>
                )}
                {isColVisible("invoice_count") && (
                  <TableCell
                    className="text-right tabular-nums"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {(c.invoice_count ?? 0) > 0 ? (
                      <button
                        className="text-primary hover:underline"
                        onClick={() =>
                          navigate(
                            `/invoices/all?customer_id=${encodeURIComponent(c.id)}&customer_name=${encodeURIComponent(c.name)}`,
                          )
                        }
                      >
                        {c.invoice_count}
                      </button>
                    ) : (
                      <span className="text-muted-foreground">0</span>
                    )}
                    {c.credit_note_count > 0 && (
                      <span className="block text-xs text-muted-foreground">
                        {plural("invoices.credit_note_count", c.credit_note_count)}
                      </span>
                    )}
                  </TableCell>
                )}
                {(canEdit || canDelete) && (
                  <TableCell className={WIDE_ONLY} onClick={(e) => e.stopPropagation()}>
                    <div className="flex gap-1">
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("common.edit")}
                          onClick={() => navigate(`/customers/${c.id}/edit`)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("common.delete")}
                          onClick={() => setDeleteConfirm({ open: true, id: c.id })}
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
            onClick={() => change({ page: page - 1 })}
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
            onClick={() => change({ page: page + 1 })}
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
        title={t("customers.delete_title")}
        description={t("customers.delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={actionLoading}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={plural("customers.batch_delete_title", selected.size)}
        description={t("customers.batch_delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleBatchDelete}
        loading={actionLoading}
      />

      <CsvImportDialog
        resource="customers"
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={refresh}
      />
    </div>
  );
}
