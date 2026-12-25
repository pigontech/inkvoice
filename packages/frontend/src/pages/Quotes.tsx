import { FileText, Plus, ReceiptText, SearchX } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, type QuoteCounts, type QuoteStatus } from "@/api/client";
import { QUOTE_KIND_TITLES, QuoteKindFilter } from "@/components/quotes/QuoteKindFilter";
import { QuoteStatusBadge } from "@/components/quotes/QuoteStatus";
import { DateRangeFilter, useDateRangeLabel } from "@/components/shared/DateRangeFilter";
import { EmptyState } from "@/components/shared/EmptyState";
import { FilterChip } from "@/components/shared/FilterChip";
import {
  FilterChipsBar,
  ListToolbar,
  PageAction,
  PageHeader,
  PageLinkAction,
  SearchField,
} from "@/components/shared/ListPage";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY, WRAPPED } from "@/components/shared/PhoneRow";
import { TagsFilter } from "@/components/shared/TagsFilter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useNewEntityShortcut } from "@/hooks/use-new-entity-shortcut";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { consumeRowHighlight } from "@/lib/highlight-row";
import { pageWithRows } from "@/lib/list-page";
import { type QuoteKind, quoteFormPath, quoteWords } from "@/lib/quote-kind";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

// The status tabs. When the row runs short, Sent (the quotes waiting on an
// answer) keeps its place first.
const STATUS_TABS: { value: QuoteStatus | "all"; labelKey: string; priority: number }[] = [
  { value: "all", labelKey: "quotes.tab_all", priority: 0 },
  { value: "draft", labelKey: "quotes.tab_draft", priority: 2 },
  { value: "sent", labelKey: "quotes.tab_sent", priority: 1 },
  { value: "accepted", labelKey: "quotes.tab_accepted", priority: 3 },
  { value: "rejected", labelKey: "quotes.tab_rejected", priority: 4 },
  { value: "expired", labelKey: "quotes.tab_expired", priority: 5 },
  { value: "converted", labelKey: "quotes.tab_converted", priority: 6 },
];
const QUOTE_TAB_SEGMENTS = new Set<string>(STATUS_TABS.map((tab) => tab.value));

/** The list filters other than status, as query parameters. */
function filterParams(
  search: string,
  kind: QuoteKind | null,
  dateRange: { from?: string; to?: string },
  tags: string[],
) {
  // Without a kind the server leaves the pro forma invoices out.
  const params: Record<string, string> = { kind: kind ?? "all" };
  if (search) params.search = search;
  if (dateRange.from) params.from = dateRange.from;
  if (dateRange.to) params.to = dateRange.to;
  if (tags.length > 0) params.tags = tags.join(",");
  return params;
}

export default function Quotes() {
  const { t } = useTranslation();
  const plural = usePlural();
  const formatCount = useFormatCount();
  const [quotes, setQuotes] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  // The status tab the rows on screen belong to.
  const [loadedView, setLoadedView] = useState<string | null>(null);
  const [counts, setCounts] = useState<QuoteCounts | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<QuoteKind | null>(null);
  const [dateRange, setDateRange] = useState<{ from?: string; to?: string }>({});
  const [tags, setTags] = useState<string[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const statusFilter = id && QUOTE_TAB_SEGMENTS.has(id) ? id : "all";

  // Typing in the search sends a request per key; only the latest one may land.
  const listRequest = useRef(0);
  const fetchQuotes = useCallback(async () => {
    const request = ++listRequest.current;
    const params: Record<string, string> = {
      page: String(page),
      limit: "20",
      ...filterParams(search, kind, dateRange, tags),
    };
    if (statusFilter !== "all") params.status = statusFilter;
    const res = await api.listQuotes(params);
    if (request !== listRequest.current) return;
    const shownPage = pageWithRows(page, res.data);
    if (shownPage !== page) return setPage(shownPage);
    setQuotes(res.data.items);
    setTotal(res.data.total);
    setLoadedView(statusFilter);
  }, [page, search, kind, statusFilter, dateRange, tags]);

  useEffect(() => {
    fetchQuotes();
  }, [fetchQuotes]);

  // The tab numbers follow the other filters, not the tab itself.
  useEffect(() => {
    let cancelled = false;
    api
      .getQuoteCounts(filterParams(search, kind, dateRange, tags))
      .then((res) => {
        if (!cancelled) setCounts(res.data);
      })
      .catch(() => {
        // The tabs work without numbers.
      });
    return () => {
      cancelled = true;
    };
  }, [search, kind, dateRange, tags]);

  useEffect(() => {
    api.listTags().then((r) => setTagSuggestions(r.data.map((tag) => tag.name)));
  }, []);

  // Reset to page 1 whenever the route segment changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: id triggers the effect intentionally
  useEffect(() => {
    setPage(1);
  }, [id]);

  const [highlightId, setHighlightId] = useState<string | null>(null);
  useEffect(() => {
    const hid = consumeRowHighlight("quote");
    if (hid) {
      setHighlightId(hid);
      const timer = setTimeout(() => setHighlightId(null), 5000);
      return () => clearTimeout(timer);
    }
  }, []);

  useEffect(() => {
    if (id && !QUOTE_TAB_SEGMENTS.has(id)) {
      navigate("/quotes/all", { replace: true });
    }
  }, [id, navigate]);

  const { label: dateLabel, active: dateActive } = useDateRangeLabel(dateRange);

  const totalPages = Math.ceil(total / 20);

  // Quotes are covered by the invoices permission.
  const canCreate = useCan()("invoices", "create");
  useNewEntityShortcut(() => navigate("/quotes/new"), canCreate);

  const hasFilters = dateActive || tags.length > 0 || !!search || kind !== null;
  // Until this tab's rows arrive, the total on screen is the last tab's.
  const loaded = loadedView === statusFilter;
  const clearFilters = () => {
    setSearch("");
    setKind(null);
    setDateRange({});
    setTags([]);
    setPage(1);
  };
  const words = quoteWords(kind ?? "quote", t);
  // Who has no pro forma invoice sees nothing of them but the button that makes one.
  const hasProformas = kind !== null || !!counts?.by_kind.proforma;
  const quoteCount = (n: number) => plural("quotes.quote_count", n);
  const proformaCount = (n: number) => plural("proforma.quote_count", n);
  const titleCount = ({ by_kind }: QuoteCounts) => {
    if (kind === "proforma") return proformaCount(by_kind.proforma);
    if (kind === "quote" || by_kind.proforma === 0) return quoteCount(by_kind.quote);
    return `${quoteCount(by_kind.quote)}, ${proformaCount(by_kind.proforma)}`;
  };
  const statusTabs = STATUS_TABS.map((tab) => ({
    value: tab.value,
    label: t(tab.labelKey),
    count:
      (tab.value === "all"
        ? counts && Object.values(counts.by_status).reduce((sum, n) => sum + n, 0)
        : counts?.by_status[tab.value]) ?? undefined,
    priority: tab.priority,
  }));

  return (
    <div className="space-y-4">
      <PageHeader title={t("quotes.title")} count={counts ? titleCount(counts) : null}>
        {canCreate && (
          <PageLinkAction
            to={quoteFormPath("proforma")}
            icon={ReceiptText}
            label={t("proforma.new_quote")}
            variant="outline"
          />
        )}
        {canCreate && (
          <PageAction
            icon={Plus}
            label={t("quotes.new_quote")}
            title={`${t("quotes.new_quote")} (N)`}
            onClick={() => navigate("/quotes/new")}
          />
        )}
      </PageHeader>

      <Tabs value={statusFilter} onValueChange={(v) => navigate(`/quotes/${v}`)}>
        <OverflowTabsList
          tabs={statusTabs}
          value={statusFilter}
          onValueChange={(v) => navigate(`/quotes/${v}`)}
          moreLabel={t("common.more")}
        />
      </Tabs>

      <div className="table-panel">
        <ListToolbar>
          <SearchField
            placeholder={t("quotes.search_placeholder")}
            value={search}
            onChange={(value) => {
              setSearch(value);
              setPage(1);
            }}
          />
          {hasProformas && (
            <QuoteKindFilter
              value={kind}
              onChange={(next) => {
                setKind(next);
                setPage(1);
              }}
            />
          )}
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
        </ListToolbar>

        {hasFilters && (
          <FilterChipsBar
            onClearAll={clearFilters}
            summary={
              counts && loaded
                ? t("common.shown_of", {
                    shown: formatCount(total),
                    total:
                      kind === null && hasProformas
                        ? formatCount(counts.total)
                        : titleCount(counts),
                  })
                : null
            }
          >
            {kind && (
              <FilterChip
                label={t("quotes.type")}
                value={t(QUOTE_KIND_TITLES[kind])}
                removeLabel={t("common.remove_filter", { filter: t("quotes.type") })}
                onRemove={() => {
                  setKind(null);
                  setPage(1);
                }}
              />
            )}
            {dateActive && (
              <FilterChip
                label={t("quotes.issue_date")}
                value={dateLabel}
                removeLabel={t("common.remove_filter", { filter: t("quotes.issue_date") })}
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
          </FilterChipsBar>
        )}

        <Table>
          <TableHeader>
            <TableRow>
              <TableCell className={cn(MAIN_COLUMN, "font-medium text-sm text-muted-foreground")}>
                {t("quotes.quote_number")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("quotes.customer")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("quotes.issue_date")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("quotes.valid_until")}
              </TableCell>
              <TableCell className="font-medium text-sm text-muted-foreground text-right">
                {t("common.total")}
              </TableCell>
              <TableCell className={cn(WIDE_ONLY, "font-medium text-sm text-muted-foreground")}>
                {t("quotes.status")}
              </TableCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loaded && quotes.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="p-0">
                  {hasFilters ? (
                    <EmptyState
                      icon={SearchX}
                      title={words("quotes.no_matches_title")}
                      description={t("quotes.no_matches_filters")}
                      actionLabel={t("common.clear_all")}
                      onAction={clearFilters}
                    />
                  ) : statusFilter !== "all" ? (
                    <EmptyState
                      icon={FileText}
                      title={t("quotes.no_matches_title")}
                      description={t("quotes.no_matches_status")}
                    />
                  ) : (
                    <EmptyState
                      icon={FileText}
                      title={t("quotes.empty_title")}
                      description={t("quotes.empty_description")}
                      actionLabel={t("quotes.new_quote")}
                      onAction={canCreate ? () => navigate("/quotes/new") : undefined}
                    />
                  )}
                </TableCell>
              </TableRow>
            )}
            {quotes.map((q: any) => (
              <TableRow
                key={q.id}
                className={cn(
                  "cursor-pointer hover:bg-accent/50 transition-colors",
                  highlightId === q.id && "row-just-created",
                )}
                onClick={() => navigate(`/quotes/${q.id}`)}
              >
                <TableCell className={cn(MAIN_COLUMN, "font-medium")}>
                  {q.quote_number}
                  {q.kind === "proforma" && (
                    <Badge variant="secondary" className="ml-2 align-middle">
                      {t("proforma.label")}
                    </Badge>
                  )}
                  <PhoneLine>{q.customer_name}</PhoneLine>
                </TableCell>
                <TableCell className={cn(WIDE_ONLY, WRAPPED)}>{q.customer_name}</TableCell>
                <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                  {formatDate(q.issue_date)}
                </TableCell>
                <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                  {q.valid_until ? formatDate(q.valid_until) : "-"}
                </TableCell>
                <TableCell className="text-right tabular-nums font-medium">
                  {formatCurrency(q.total, q.currency)}
                  <div className="mt-1 flex justify-end sm:hidden">
                    <QuoteStatusBadge quote={q} />
                  </div>
                </TableCell>
                <TableCell className={WIDE_ONLY}>
                  <QuoteStatusBadge quote={q} />
                </TableCell>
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
    </div>
  );
}
