import { Download, Package, Pencil, Plus, RotateCcw, SearchX, Trash2, Upload } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api, type ProductCounts } from "@/api/client";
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
import { builtinCategoriesFirst, useCategoryLabel } from "@/hooks/use-category-label";
import { useListAddress } from "@/hooks/use-list-address";
import { useNewEntityShortcut } from "@/hooks/use-new-entity-shortcut";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useUnitLabel } from "@/hooks/use-unit-label";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { consumeRowHighlight } from "@/lib/highlight-row";
import { changeListAddress, listPath, rememberList } from "@/lib/list-address";
import { pageWithRows } from "@/lib/list-page";
import { isRecordId } from "@/lib/record-id";
import { formatUnitPrice } from "@/lib/unit-price";
import { cn } from "@/lib/utils";
import ProductForm from "@/pages/ProductForm";
import { useSettingsStore } from "@/stores/settings.store";

export default function Products() {
  const { t } = useTranslation();
  const plural = usePlural();
  const formatCount = useFormatCount();
  // Prices are entered in the default currency, which new invoices use.
  const currency = useSettingsStore((s) => s.settings.currency) || "USD";
  const unitLabel = useUnitLabel();
  const categoryLabel = useCategoryLabel();
  const [products, setProducts] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  // The category tab the rows on screen belong to.
  const [loadedView, setLoadedView] = useState<string | null>(null);
  const [counts, setCounts] = useState<ProductCounts | null>(null);
  const [countsVersion, setCountsVersion] = useState(0);
  // The category names, built-in ones first; null until loaded.
  const [categories, setCategories] = useState<string[] | null>(null);
  const { query, page, search, change } = useListAddress();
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
  const canCreate = can("products", "create");
  const canEdit = can("products", "update");
  const canDelete = can("products", "delete");
  const isNew = location.pathname === "/products/new";
  const isForm = isNew || (!!id && isRecordId(id));
  // Any segment that is not a record id names a category; one that matches no
  // category is sent back to All once the categories are in.
  const category = id && !isNew && !isRecordId(id) ? id : "all";

  // Typing in the search sends a request per key; only the latest one may land.
  const listRequest = useRef(0);
  const fetchProducts = useCallback(async () => {
    const request = ++listRequest.current;
    const params: Record<string, string> = { page: String(page), limit: "20" };
    if (search) params.search = search;
    if (category !== "all") params.category = category;
    const res = await api.listProducts(params);
    if (request !== listRequest.current) return;
    const shownPage = pageWithRows(page, res.data);
    if (shownPage !== page) return change({ page: shownPage });
    setProducts(res.data.items);
    setTotal(res.data.total);
    setLoadedView(category);
  }, [page, search, category, change]);

  useEffect(() => {
    if (!isForm) fetchProducts();
    // An answer that arrives after the list was left must not change the address.
    return () => {
      listRequest.current++;
    };
  }, [fetchProducts, isForm]);
  useEffect(() => {
    if (!isForm) rememberList("/products", query, location.pathname);
  }, [isForm, query, location.pathname]);

  // The tab numbers follow the search, not the tab itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: countsVersion asks for a refetch after a change
  useEffect(() => {
    if (isForm) return;
    let cancelled = false;
    api
      .getProductCounts(search ? { search } : undefined)
      .then((res) => {
        if (!cancelled) setCounts(res.data);
      })
      .catch(() => {
        // The tabs work without numbers.
      });
    return () => {
      cancelled = true;
    };
  }, [isForm, search, countsVersion]);
  useEffect(() => {
    if (isForm) return;
    api
      .listProductCategories()
      .then((res) => {
        const names = (res.data as { name: string }[]).map((c) => c.name);
        setCategories(builtinCategoriesFirst(names));
      })
      .catch(() => setCategories([]));
  }, [isForm]);
  // After a change, the rows and the numbers both need a new look.
  const refresh = () => {
    fetchProducts();
    setCountsVersion((v) => v + 1);
  };
  useEffect(() => {
    setSelected(new Set());
  }, []);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    if (isForm) return;
    const hid = consumeRowHighlight("product");
    if (hid) {
      setHighlightId(hid);
      const t = setTimeout(() => setHighlightId(null), 5000);
      return () => clearTimeout(t);
    }
  }, [isForm]);
  useEffect(() => {
    if (isNew || isForm || categories === null) return;
    if (category !== "all" && !categories.includes(category)) {
      navigate("/products/all", { replace: true });
    }
  }, [category, categories, isNew, isForm, navigate]);

  useNewEntityShortcut(() => navigate("/products/new"), canCreate && !isForm);

  const productColumns = [
    { key: "name", label: t("products.name"), required: true },
    { key: "sku", label: t("products.sku") },
    { key: "unit_price", label: t("products.unit_price") },
    { key: "unit", label: t("products.unit") },
    { key: "category", label: t("products.category") },
    { key: "status", label: t("products.status") },
  ];
  const { isVisible: isColVisible } = useColumnVisibility("inkvoice-cols-products");
  const visibleColCount =
    (canDelete ? 1 : 0) + // checkbox (batch delete is the only batch action)
    productColumns.filter((c) => isColVisible(c.key)).length +
    (canEdit || canDelete ? 1 : 0); // actions

  if (isForm) {
    return (
      <ProductForm
        // Its own form each: the details of one are not saved over another.
        key={id ?? "new"}
        onSave={() => {
          // When reached via "Add product" from another page, return there and
          // hand off the new product's id so the caller can auto-select it.
          const returnTo = (location.state as { returnTo?: string } | null)?.returnTo;
          if (returnTo) {
            const addedProductId = consumeRowHighlight("product");
            const lineIndex = (location.state as { lineIndex?: number } | null)?.lineIndex;
            navigate(returnTo, {
              state: addedProductId ? { addedProductId, lineIndex } : undefined,
            });
          } else {
            navigate(listPath("/products"));
          }
        }}
      />
    );
  }

  const sorted = sortData(products, sort);
  const allIds = sorted.map((p: any) => p.id);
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
      await api.deleteProduct(deleteConfirm.id);
      toast.success(t("products.product_deleted"));
      refresh();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setDeleteConfirm({ open: false, id: null });
    }
  };

  const handleReactivate = async (productId: string) => {
    try {
      await api.reactivateProduct(productId);
      toast.success(t("products.product_reactivated"));
      fetchProducts();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleBatchDelete = async () => {
    setActionLoading(true);
    try {
      const res = await api.batchProducts(Array.from(selected), "delete");
      if (res.data.succeeded > 0)
        toast.success(plural("products.batch_deleted", res.data.succeeded));
      if (res.data.failed > 0) toast.error(plural("products.batch_delete_failed", res.data.failed));
      setSelected(new Set());
      refresh();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setBatchDeleteOpen(false);
    }
  };

  const hasFilters = !!search;
  // Until this tab's rows arrive, the total on screen is the last tab's.
  const loaded = loadedView === category;
  const clearFilters = () => change({ search: "" });
  // Another category keeps the search, and starts on page 1.
  const toCategory = (value: string) => {
    const filters = changeListAddress(query, {});
    navigate(`/products/${encodeURIComponent(value)}${filters && `?${filters}`}`);
  };
  // A category reached by link before the list is in still gets its tab.
  const categoryNames = [
    ...(categories ?? []),
    ...(category !== "all" && !categories?.includes(category) ? [category] : []),
  ];
  const categoryTabs = [
    {
      value: "all",
      label: t("products.tab_all"),
      count: counts ? Object.values(counts.by_category).reduce((sum, n) => sum + n, 0) : undefined,
    },
    ...categoryNames.map((name) => ({
      value: name,
      label: categoryLabel(name),
      count: counts ? (counts.by_category[name] ?? 0) : undefined,
    })),
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("products.title")}
        count={counts ? plural("products.product_count", counts.total) : null}
      >
        {canCreate && (
          <PageAction
            variant="outline"
            icon={Upload}
            label={t("import.import_button")}
            onClick={() => setImportOpen(true)}
          />
        )}
        {can("products", "export") && (
          <PageAction
            variant="outline"
            icon={Download}
            label={t("common.export_csv")}
            onClick={() => {
              const params: Record<string, string> = {};
              if (search) params.search = search;
              if (category !== "all") params.category = category;
              window.open(api.exportCsvUrl("products", params), "_blank");
            }}
          />
        )}
        {canCreate && (
          <PageAction
            icon={Plus}
            label={t("products.add_product")}
            title={`${t("products.add_product")} (N)`}
            onClick={() => navigate("/products/new")}
          />
        )}
      </PageHeader>

      <Tabs value={category} onValueChange={(v) => toCategory(String(v))}>
        <OverflowTabsList
          tabs={categoryTabs}
          value={category}
          onValueChange={toCategory}
          moreLabel={t("common.more")}
        />
      </Tabs>

      <BatchActionToolbar selectedCount={selected.size} onClear={() => setSelected(new Set())}>
        <Button size="xs" variant="destructive" onClick={() => setBatchDeleteOpen(true)}>
          {t("common.delete")}
        </Button>
      </BatchActionToolbar>

      <div className="table-panel">
        <ListToolbar>
          <SearchField
            placeholder={t("products.search_placeholder")}
            value={search}
            onChange={(value) => change({ search: value })}
          />
          <div className="ml-auto max-sm:hidden">
            <ColumnVisibilityMenu
              storageKey="inkvoice-cols-products"
              columns={productColumns}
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
                    total: plural("products.product_count", counts.total),
                  })
                : null
            }
          >
            <FilterChip
              label={t("common.search")}
              value={search}
              removeLabel={t("common.remove_filter", { filter: t("common.search") })}
              onRemove={clearFilters}
            />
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
                  label={t("products.name")}
                  sortKey="name"
                  currentSort={sort}
                  onSort={handleSort}
                  className={MAIN_COLUMN}
                />
              )}
              {isColVisible("sku") && (
                <SortableColumnHeader
                  label={t("products.sku")}
                  sortKey="sku"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("unit_price") && (
                <SortableColumnHeader
                  label={t("products.unit_price")}
                  sortKey="unit_price"
                  currentSort={sort}
                  onSort={handleSort}
                  className="text-right"
                />
              )}
              {isColVisible("unit") && (
                <SortableColumnHeader
                  label={t("products.unit")}
                  sortKey="unit"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("category") && (
                <SortableColumnHeader
                  label={t("products.category")}
                  sortKey="category"
                  currentSort={sort}
                  onSort={handleSort}
                  className={WIDE_ONLY}
                />
              )}
              {isColVisible("status") && (
                <SortableColumnHeader
                  label={t("products.status")}
                  sortKey="is_active"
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
                      title={t("products.no_matches_title")}
                      description={t("products.no_matches_filters")}
                      actionLabel={t("common.clear_all")}
                      onAction={clearFilters}
                    />
                  ) : category !== "all" ? (
                    <EmptyState
                      icon={Package}
                      title={t("products.no_matches_title")}
                      description={t("products.no_matches_category")}
                    />
                  ) : (
                    <EmptyState
                      icon={Package}
                      title={t("products.empty_title")}
                      description={t("products.empty_description")}
                      actionLabel={t("products.add_product")}
                      onAction={canCreate ? () => navigate("/products/new") : undefined}
                    />
                  )}
                </TableCell>
              </TableRow>
            )}
            {sorted.map((p: any) => (
              <TableRow
                key={p.id}
                data-state={selected.has(p.id) ? "selected" : undefined}
                className={cn(
                  "cursor-pointer hover:bg-accent/50 transition-colors",
                  highlightId === p.id && "row-just-created",
                )}
                onClick={() => navigate(`/products/${p.id}`)}
              >
                {canDelete && (
                  <TableCell className="w-10" onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={selected.has(p.id)}
                      aria-label={t("common.select_row", { name: p.name })}
                      onCheckedChange={() => toggleSelect(p.id)}
                    />
                  </TableCell>
                )}
                {isColVisible("name") && (
                  <TableCell className={cn(MAIN_COLUMN, WRAPPED, "font-medium")}>
                    {p.name}
                    <PhoneLine>
                      {[
                        p.sku,
                        p.unit && unitLabel(p.unit),
                        categoryLabel(p.category),
                        !p.is_active && t("common.inactive"),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </PhoneLine>
                  </TableCell>
                )}
                {isColVisible("sku") && (
                  <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                    {p.sku || "-"}
                  </TableCell>
                )}
                {isColVisible("unit_price") && (
                  <TableCell className="text-right tabular-nums font-medium">
                    {formatUnitPrice(p, currency)}
                  </TableCell>
                )}
                {isColVisible("unit") && (
                  <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                    {p.unit ? unitLabel(p.unit) : "-"}
                  </TableCell>
                )}
                {isColVisible("category") && (
                  <TableCell className={WIDE_ONLY}>
                    <Badge variant="secondary">{categoryLabel(p.category)}</Badge>
                  </TableCell>
                )}
                {isColVisible("status") && (
                  <TableCell className={WIDE_ONLY}>
                    <Badge
                      variant={p.is_active ? "default" : "secondary"}
                      className={
                        p.is_active ? "border-transparent bg-success-soft text-success" : ""
                      }
                    >
                      {p.is_active ? t("common.active") : t("common.inactive")}
                    </Badge>
                  </TableCell>
                )}
                {(canEdit || canDelete) && (
                  <TableCell className={WIDE_ONLY} onClick={(e) => e.stopPropagation()}>
                    <div className="flex gap-1">
                      {!p.is_active && canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("products.reactivate")}
                          onClick={() => handleReactivate(p.id)}
                        >
                          <RotateCcw className="h-4 w-4" />
                        </Button>
                      )}
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("common.edit")}
                          onClick={() => navigate(`/products/${p.id}`)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("common.delete")}
                          onClick={() => setDeleteConfirm({ open: true, id: p.id })}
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
        title={t("products.delete_title")}
        description={t("products.delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={actionLoading}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={plural("products.batch_delete_title", selected.size)}
        description={t("products.batch_delete_description")}
        confirmLabel={t("common.delete")}
        variant="destructive"
        onConfirm={handleBatchDelete}
        loading={actionLoading}
      />

      <CsvImportDialog
        resource="products"
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={refresh}
      />
    </div>
  );
}
