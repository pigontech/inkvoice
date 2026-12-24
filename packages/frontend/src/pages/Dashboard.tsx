import { BarChart3, ChevronRight, FileText, Plus, Users } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "@/api/client";
import { InvoiceNumber } from "@/components/invoices/InvoiceNumber";
import { InvoiceAmount, InvoiceStatusCell } from "@/components/invoices/InvoiceStatus";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader, PageLinkAction } from "@/components/shared/ListPage";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCan } from "@/hooks/use-can";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { chartTextWidth, compactMoney, niceTicks, valueAxisWidth } from "@/lib/chart-ticks";
import { formatApiError } from "@/lib/format-api-error";
import {
  cn,
  formatCurrency,
  formatDate,
  formatNumber,
  formatPercent,
  getCurrentLocale,
} from "@/lib/utils";

interface Trends {
  total_revenue: number[];
  total_outstanding: number[];
  total_invoices: number[];
  total_customers: number[];
  /** Revenue less expenses each month; null for a user who may not read expenses. */
  net_income: number[] | null;
}

interface DashboardStats {
  base_currency: string;
  /** Invoices in another currency that count 1:1, because they have no rate. */
  unrated_invoices: { count: number; since: string | null };
  total_revenue: number;
  total_outstanding: number;
  total_overdue: number;
  net_income: number | null;
  total_invoices: number;
  total_customers: number;
  trends: Trends;
}

interface ChartPoint {
  month: string;
  revenue: number;
  previous_revenue?: number;
}

interface RecentInvoice {
  id: string;
  invoice_number: string;
  customer_name: string | null;
  issue_date: string | null;
  due_date: string | null;
  status: string;
  total: number;
  currency: string;
  is_published?: number | null;
  first_viewed_at?: string | null;
  last_viewed_at?: string | null;
  peppol_status?: string | null;
}

interface TopCustomer {
  id: string;
  name: string;
  invoice_count: number;
  total_revenue: number;
}

type TileKey =
  | "total_revenue"
  | "total_outstanding"
  | "net_income"
  | "total_invoices"
  | "total_customers";

/** "2026-11" becomes a month name in the app language. */
function monthLabel(key: string, month: "short" | "long" = "short"): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  return new Date(y, m - 1, 1).toLocaleDateString(getCurrentLocale(), { month });
}

/** Cents rounded off, so -0.001 does not show as "-$0.00". */
function cents(value: number): number {
  return Math.round(value * 100) / 100 || 0;
}

function ChartTooltip({ active, payload, label, currency, names }: any) {
  if (!active || !payload?.length) return null;
  const [y] = String(label).split("-");
  return (
    <div className="rounded-md border border-border bg-popover px-2.5 py-2 text-xs shadow-md">
      <p className="mb-1 text-muted-foreground">
        {monthLabel(label)} {y}
      </p>
      <div className="space-y-0.5">
        {[...payload].reverse().map((entry: any) => (
          <div key={entry.dataKey} className="flex items-center gap-2">
            <span
              className="h-2 w-2 shrink-0 rounded-xs"
              style={{ background: entry.payload?.[`${entry.dataKey}_fill`] ?? entry.color }}
            />
            {payload.length > 1 && (
              <span className="text-muted-foreground">{names[entry.dataKey]}</span>
            )}
            <span className="ml-auto font-semibold tabular-nums">
              {formatCurrency(entry.value, currency)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Smaller letters for an amount that is too long for its tile. */
function tileValueSize(value: string): string {
  if (value.length > 17) return "text-sm @min-[66rem]:text-base";
  if (value.length > 14) return "text-base @min-[66rem]:text-xl";
  return "text-xl";
}

function Sparkline({ data }: { data: number[] }) {
  if (data.length < 2) return null;
  const w = 64;
  const h = 18;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = Math.max(1, max - min);
  const y = (v: number) => h - 2 - ((v - min) / range) * (h - 4);
  const pts = data
    .map((v, i) => `${((i / (data.length - 1)) * (w - 4) + 1).toFixed(1)},${y(v).toFixed(1)}`)
    .join(" ");
  return (
    <svg width={w} height={h} className="block shrink-0" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="var(--border-strong)" strokeWidth={1.25} />
      <circle cx={w - 3} cy={y(data[data.length - 1])} r={1.75} fill="var(--foreground)" />
    </svg>
  );
}

function PanelHeader({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border px-3.5">
      <div className="flex min-w-0 items-baseline gap-2">
        <h2 className="text-sm font-semibold whitespace-nowrap">{title}</h2>
        {hint && (
          // A narrow panel keeps its title and link; the hint goes first.
          <span className="hidden truncate text-xs text-muted-foreground @min-[25rem]:block">
            {hint}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

function ViewAllLink({ to, label }: { to: string; label: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to={to}
      aria-label={label}
      className="inline-flex shrink-0 items-center gap-0.5 rounded-xs text-xs font-medium text-secondary-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {t("common.view_all")} <ChevronRight className="h-3.5 w-3.5" />
    </Link>
  );
}

/** Table rows open their record: the link in the row takes the keyboard, a click anywhere the mouse. */
const linkRow =
  "cursor-pointer has-[a:focus-visible]:ring-3 has-[a:focus-visible]:ring-ring/50 has-[a:focus-visible]:ring-inset";

// Columns by panel width: the customer takes what is left, the others fit their content.
// A long invoice number wraps, and the customer keeps room for a word beside it.
// Under 760px the due date goes (the list is sorted by issue date, and the status
// counts overdue days); under 640px a row is number (customer below) and total (status below).
// Written for the narrow panel first: Safari 16.0 to 16.3 can't read @max-[...].
const recentCols = {
  number:
    "w-full max-w-0 whitespace-normal wrap-anywhere @min-[40rem]:w-px @min-[40rem]:max-w-none @min-[40rem]:whitespace-nowrap",
  customer: "hidden w-full max-w-0 min-w-28 break-words whitespace-normal @min-[40rem]:table-cell",
  issued: "hidden w-px @min-[40rem]:table-cell",
  due: "hidden w-px @min-[47.5rem]:table-cell",
  total: "w-px text-right",
  status: "hidden w-px @min-[40rem]:table-cell",
};

// Under 440px a row is customer, share and revenue.
const topCols = {
  rank: "hidden w-px @min-[27.5rem]:table-cell",
  customer: "w-full max-w-0 pl-3.5 break-words whitespace-normal @min-[27.5rem]:pl-2.5",
  count: "hidden w-px text-right @min-[27.5rem]:table-cell",
  share: "w-px text-right @min-[27.5rem]:w-32 @min-[27.5rem]:text-left @min-[40rem]:w-56",
  revenue: "w-px text-right",
};

function SkeletonRows({ cols }: { cols: string[] }) {
  return (
    <>
      {[0, 1, 2, 3, 4].map((row) => (
        <TableRow key={row}>
          {cols.map((col) => (
            <TableCell key={col} className={col}>
              {/* The column that takes the rest gets a long bar, the others one about their content's width. */}
              <Skeleton
                className={cn("h-3.5", col.startsWith("w-full") ? "w-full max-w-60" : "w-16")}
              />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

export default function Dashboard() {
  const { t } = useTranslation();
  const plural = usePlural();
  const can = useCan();
  const canCreateInvoice = can("invoices", "create");
  // Net income needs expenses; knowing it up front keeps the strip's layout while it loads.
  const canSeeNetIncome = can("expenses", "read");
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [chart, setChart] = useState<ChartPoint[]>([]);
  const [recent, setRecent] = useState<RecentInvoice[]>([]);
  const [topCustomers, setTopCustomers] = useState<TopCustomer[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [compareYoy, setCompareYoy] = useState(false);
  const [chartLoading, setChartLoading] = useState(false);
  const [plotWidth, setPlotWidth] = useState(0);
  const navigate = useNavigate();

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [s, ch, r, top] = await Promise.all([
        api.getDashboardStats(),
        api.getRevenueChart(false),
        api.getRecentInvoices(),
        api.getTopCustomers(5),
      ]);
      setStats(s.data);
      setChart(ch.data);
      setRecent(r.data);
      setTopCustomers(top.data);
      setCompareYoy(false);
    } catch (e) {
      setLoadError(formatApiError(e, t));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // The comparison only changes the chart, so only the chart reloads.
  const toggleYoy = async (on: boolean) => {
    setCompareYoy(on);
    setChartLoading(true);
    try {
      const res = await api.getRevenueChart(on);
      setChart(res.data);
    } catch (e) {
      setLoadError(formatApiError(e, t));
    } finally {
      setChartLoading(false);
    }
  };

  // A click anywhere on a row opens what the row's link opens.
  const openRow = (e: MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (e.button !== 0 || target.closest("a, button")) return;
    if (window.getSelection()?.toString()) return;
    const href = target.closest<HTMLElement>("tr[data-href]")?.dataset.href;
    if (!href) return;
    if (e.metaKey || e.ctrlKey) window.open(href, "_blank", "noopener");
    else navigate(href);
  };

  if (loadError) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4 px-4">
        <p className="max-w-md text-center text-muted-foreground">{loadError}</p>
        <Button type="button" onClick={() => loadDashboard()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const baseCurrency = stats?.base_currency ?? "USD";
  const money = (value: number, options?: Parameters<typeof formatCurrency>[3]) =>
    formatCurrency(cents(value), baseCurrency, undefined, options);
  const thisMonth = (series: number[] | null | undefined) => series?.[series.length - 1] ?? 0;

  const tiles: {
    key: TileKey;
    label: string;
    to: string;
    value: string;
    trend: number[];
    figure: string;
    caption: string;
    tone: "default" | "muted" | "danger";
  }[] = [];
  const showNetIncome = stats ? stats.net_income !== null : canSeeNetIncome;
  const signed = { signDisplay: "exceptZero" } as const;
  const tone = (value: number, dangerWhen: "negative" | "positive" = "negative") =>
    value === 0
      ? "muted"
      : (dangerWhen === "negative" ? value < 0 : value > 0)
        ? "danger"
        : "default";
  {
    const revenueNow = cents(thisMonth(stats?.trends.total_revenue));
    tiles.push({
      key: "total_revenue",
      label: t("dashboard.total_revenue"),
      to: "/reports/revenue-customer",
      value: money(stats?.total_revenue ?? 0),
      trend: stats?.trends.total_revenue ?? [],
      figure: money(revenueNow, signed),
      caption: t("dashboard.this_month"),
      tone: tone(revenueNow),
    });
    const overdue = cents(stats?.total_overdue ?? 0);
    tiles.push({
      key: "total_outstanding",
      label: t("dashboard.outstanding"),
      to: "/reports/aging",
      value: money(stats?.total_outstanding ?? 0),
      trend: stats?.trends.total_outstanding ?? [],
      figure: money(overdue),
      caption: t("dashboard.overdue"),
      tone: tone(overdue, "positive"),
    });
    if (showNetIncome) {
      const netNow = cents(thisMonth(stats?.trends.net_income));
      tiles.push({
        key: "net_income",
        label: t("dashboard.net_income"),
        to: "/reports/profit-loss",
        value: money(stats?.net_income ?? 0),
        trend: stats?.trends.net_income ?? [],
        figure: money(netNow, signed),
        caption: t("dashboard.this_month"),
        tone: tone(netNow),
      });
    }
    const invoicesNow = thisMonth(stats?.trends.total_invoices);
    tiles.push({
      key: "total_invoices",
      label: t("dashboard.invoices"),
      to: "/invoices",
      value: formatNumber(stats?.total_invoices ?? 0),
      trend: stats?.trends.total_invoices ?? [],
      figure: formatNumber(invoicesNow, signed),
      caption: t("dashboard.this_month"),
      tone: tone(invoicesNow),
    });
    const customersNow = thisMonth(stats?.trends.total_customers);
    tiles.push({
      key: "total_customers",
      label: t("dashboard.clients"),
      to: "/customers",
      value: formatNumber(stats?.total_customers ?? 0),
      trend: stats?.trends.total_customers ?? [],
      figure: formatNumber(customersNow, signed),
      caption: t("dashboard.this_month"),
      tone: tone(customersNow),
    });
  }
  // Five tiles: one row when wide, 3 + 2 in between, revenue alone then pairs on a phone.
  // Four tiles: one row, or two pairs.
  const fiveTiles = tiles.length === 5;
  // Five tiles: one row from 960px, three plus two from 600px, else one plus two plus two.
  // The breakpoints keep every tile at least about 190px wide, room for the label and its sparkline.
  const tileSpans = fiveTiles
    ? [
        "col-span-2 @min-[60rem]:col-span-1",
        "@min-[37.5rem]:col-span-2 @min-[60rem]:col-span-1",
        "@min-[37.5rem]:col-span-2 @min-[60rem]:col-span-1",
        "@min-[37.5rem]:col-span-3 @min-[60rem]:col-span-1",
        "@min-[37.5rem]:col-span-3 @min-[60rem]:col-span-1",
      ]
    : [];

  const lastIndex = chart.length - 1;
  const chartData = chart.map((row, i) => ({
    ...row,
    revenue_fill: i === lastIndex ? "var(--chart-now)" : "var(--chart-bar)",
    // The current month keeps a hairline edge: a pale fill needs it to read on paper.
    revenue_edge: i === lastIndex ? "var(--chart-now-edge)" : "none",
    previous_revenue_fill: "var(--chart-bar-2)",
  }));
  const seriesNames = {
    revenue: t("dashboard.this_year"),
    previous_revenue: t("dashboard.previous_year"),
  };
  const hasRevenue = chart.some((p) => p.revenue !== 0);
  const hasPrevious = chart.some((p) => (p.previous_revenue ?? 0) !== 0);
  const yTicks = niceTicks(
    Math.max(
      0,
      ...chart.map((p) => Math.max(p.revenue, compareYoy ? (p.previous_revenue ?? 0) : 0)),
    ),
  );
  const yAxisWidth = valueAxisWidth(yTicks.map((v) => compactMoney(v, baseCurrency)));
  // Every other month label when twelve do not fit, always keeping the current month.
  const monthWidth = Math.max(
    0,
    ...chart.map((p, i) => chartTextWidth(monthLabel(p.month), i === chart.length - 1 ? 600 : 400)),
  );
  const monthStep = plotWidth > 0 && (plotWidth - yAxisWidth) / 12 < monthWidth + 4 ? 2 : 1;

  const revenueBase =
    (stats?.total_revenue ?? 0) > 0
      ? (stats?.total_revenue ?? 0)
      : topCustomers.reduce((sum, c) => sum + (c.total_revenue ?? 0), 0);

  return (
    <div
      className="flex w-full flex-col gap-4"
      aria-busy={loading || undefined}
      aria-live={loading ? "polite" : undefined}
    >
      {loading && <span className="sr-only">{t("common.loading")}</span>}
      <PageHeader title={t("dashboard.title")} description={t("dashboard.subtitle")}>
        <PageLinkAction to="/reports" icon={BarChart3} label={t("nav.reports")} variant="outline" />
        {canCreateInvoice && (
          <PageLinkAction to="/invoices/new" icon={Plus} label={t("invoices.new_invoice")} />
        )}
      </PageHeader>

      {!!stats?.unrated_invoices.count && (
        <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
          {plural("dashboard.unrated", stats.unrated_invoices.count)}{" "}
          <Link
            to={`/reports/currency-breakdown?from=${stats.unrated_invoices.since ?? ""}`}
            className="font-medium underline underline-offset-2"
          >
            {t("reports.set_rate")}
          </Link>
        </p>
      )}

      {/* Stat strip */}
      <div className="@container">
        <div
          className={cn(
            "grid gap-px overflow-hidden rounded-lg border border-border bg-border",
            fiveTiles
              ? "grid-cols-2 @min-[37.5rem]:grid-cols-6 @min-[60rem]:grid-cols-5"
              : "grid-cols-2 @min-[48rem]:grid-cols-4",
          )}
        >
          {tiles.map((tile, i) => (
            <Link
              key={tile.key}
              to={tile.to}
              className={cn(
                "flex min-w-0 flex-col gap-0.5 bg-card px-4 pt-3 pb-3.5 transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                tileSpans[i],
              )}
            >
              {/* One line high: a sparkline that would squeeze the label wraps onto the hidden second line. */}
              <span className="flex h-4.5 flex-wrap items-center justify-between gap-x-2 overflow-hidden">
                <span className="max-w-full min-w-0 truncate text-xs leading-4.5 font-medium text-secondary-foreground">
                  {tile.label}
                </span>
                {!loading && (
                  <span className="hidden @min-[22rem]:block">
                    <Sparkline data={tile.trend} />
                  </span>
                )}
              </span>
              {loading ? (
                <>
                  <Skeleton className="my-1 h-5 w-28" />
                  <Skeleton className="my-0.5 h-3 w-24" />
                </>
              ) : (
                <>
                  <span
                    className={cn(
                      tileValueSize(tile.value),
                      "leading-7 font-semibold tracking-tight tabular-nums",
                    )}
                  >
                    {tile.value}
                  </span>
                  <span className="flex flex-wrap items-baseline gap-x-1 text-xs leading-4">
                    <span
                      className={cn(
                        "font-semibold tabular-nums",
                        tile.tone === "muted" && "font-medium text-muted-foreground",
                        tile.tone === "danger" && "text-destructive",
                      )}
                    >
                      {tile.figure}
                    </span>
                    <span className="text-muted-foreground">{tile.caption}</span>
                  </span>
                </>
              )}
            </Link>
          ))}
        </div>
      </div>

      {/* Recent invoices + revenue chart */}
      <div className="flex flex-wrap gap-4">
        <Card className="@container min-w-[min(100%,520px)] flex-[3_1_0] gap-0 py-0">
          <PanelHeader title={t("dashboard.recent_invoices")} hint={t("dashboard.by_issue_date")}>
            <ViewAllLink to="/invoices" label={t("dashboard.view_all_invoices")} />
          </PanelHeader>
          {!loading && recent.length === 0 ? (
            <EmptyState
              icon={FileText}
              title={t("dashboard.no_invoices_yet")}
              description={t("dashboard.recent_empty_hint")}
              actionLabel={canCreateInvoice ? t("invoices.new_invoice") : undefined}
              onAction={canCreateInvoice ? () => navigate("/invoices/new") : undefined}
              className="flex-1 py-8"
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={recentCols.number}>
                    {t("invoices.invoice_number")}
                  </TableHead>
                  <TableHead className={recentCols.customer}>{t("invoices.customer")}</TableHead>
                  <TableHead className={recentCols.issued}>{t("invoices.issue_date")}</TableHead>
                  <TableHead className={recentCols.due}>{t("invoices.due_date")}</TableHead>
                  <TableHead className={recentCols.total}>{t("common.total")}</TableHead>
                  <TableHead className={recentCols.status}>{t("invoices.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody onClick={openRow}>
                {loading ? (
                  <SkeletonRows cols={Object.values(recentCols)} />
                ) : (
                  recent.map((inv) => (
                    <TableRow
                      key={inv.id}
                      data-href={`/invoices/${inv.id}`}
                      className={cn(linkRow, inv.status === "overdue" && "row-overdue")}
                    >
                      <TableCell className={cn(recentCols.number, "font-medium")}>
                        <Link
                          to={`/invoices/${inv.id}`}
                          className="block outline-none @min-[40rem]:w-max @min-[40rem]:max-w-52 @min-[40rem]:whitespace-normal"
                        >
                          <InvoiceNumber invoice={inv} />
                        </Link>
                        <span className="block text-xs font-normal break-words whitespace-normal text-muted-foreground @min-[40rem]:hidden">
                          {inv.customer_name}
                        </span>
                      </TableCell>
                      <TableCell
                        className={recentCols.customer}
                        title={inv.customer_name ?? undefined}
                      >
                        {inv.customer_name}
                      </TableCell>
                      <TableCell className={cn(recentCols.issued, "text-muted-foreground")}>
                        {inv.issue_date ? formatDate(inv.issue_date) : "-"}
                      </TableCell>
                      <TableCell className={cn(recentCols.due, "text-muted-foreground")}>
                        {inv.due_date ? formatDate(inv.due_date) : "-"}
                      </TableCell>
                      <TableCell className={cn(recentCols.total, "font-medium tabular-nums")}>
                        <InvoiceAmount
                          amount={inv.total}
                          currency={inv.currency}
                          baseCurrency={stats?.base_currency}
                        />
                        <div className="mt-1 flex justify-end @min-[40rem]:hidden">
                          <InvoiceStatusCell invoice={inv} daysClassName="hidden" />
                        </div>
                      </TableCell>
                      <TableCell className={recentCols.status}>
                        <InvoiceStatusCell invoice={inv} />
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          )}
        </Card>

        <Card className="@container min-w-[min(100%,340px)] flex-[2_1_0] gap-0 py-0">
          <PanelHeader
            title={t("dashboard.monthly_revenue")}
            hint={t("dashboard.last_12_months")}
          />
          <div className="flex min-h-59 flex-1 flex-col gap-1 px-3.5 pt-2.5 pb-2">
            <div className="flex min-h-5 items-center justify-between gap-3 text-xs text-secondary-foreground">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                {compareYoy && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-xs bg-chart-bar" />
                    {seriesNames.revenue}
                  </span>
                )}
                {compareYoy && !chartLoading && !hasPrevious && (
                  <span className="text-muted-foreground">{t("dashboard.no_previous_year")}</span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2 font-medium">
                {compareYoy && <span className="h-2 w-2 rounded-xs bg-chart-bar-2" />}
                <span id="dashboard-yoy-label">{t("dashboard.previous_year")}</span>
                <Switch
                  checked={compareYoy}
                  disabled={loading}
                  onCheckedChange={toggleYoy}
                  aria-labelledby="dashboard-yoy-label"
                />
              </div>
            </div>
            {loading || chartLoading ? (
              <Skeleton className="min-h-48 w-full flex-1" />
            ) : !hasRevenue && !(compareYoy && hasPrevious) ? (
              <EmptyState
                icon={BarChart3}
                title={t("dashboard.no_revenue_chart")}
                description={t("dashboard.revenue_empty_hint")}
                className="flex-1 py-6"
              />
            ) : (
              <>
                <div className="min-h-0 flex-1">
                  <ResponsiveContainer
                    width="100%"
                    height="100%"
                    onResize={(width) => setPlotWidth(width)}
                  >
                    <BarChart
                      key={compareYoy ? "yoy" : "single"}
                      data={chartData}
                      margin={{ top: 18, right: 2, bottom: 0, left: 0 }}
                      barGap={2}
                      accessibilityLayer
                    >
                      <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                      <XAxis
                        dataKey="month"
                        interval={0}
                        height={24}
                        axisLine={{ stroke: "var(--chart-axis)" }}
                        tickLine={false}
                        tick={({ x, y, payload, index }: any) =>
                          (lastIndex - index) % monthStep === 0 ? (
                            <text
                              x={x}
                              y={y + 12}
                              textAnchor="middle"
                              fontSize={12}
                              fontWeight={index === lastIndex ? 600 : 400}
                              fill={
                                index === lastIndex
                                  ? "var(--foreground)"
                                  : "var(--muted-foreground)"
                              }
                            >
                              {monthLabel(payload.value)}
                            </text>
                          ) : (
                            <g />
                          )
                        }
                      />
                      <YAxis
                        width={yAxisWidth}
                        ticks={yTicks}
                        domain={[0, yTicks[yTicks.length - 1]]}
                        interval={0}
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                        tickFormatter={(v: number) => compactMoney(v, baseCurrency)}
                      />
                      <Tooltip
                        content={<ChartTooltip currency={baseCurrency} names={seriesNames} />}
                        cursor={{ fill: "var(--muted)" }}
                      />
                      {compareYoy && (
                        <Bar
                          dataKey="previous_revenue"
                          fill="var(--chart-bar-2)"
                          radius={[2, 2, 0, 0]}
                          maxBarSize={9}
                          isAnimationActive={false}
                        />
                      )}
                      <Bar
                        dataKey="revenue"
                        fill="var(--chart-bar)"
                        radius={[2, 2, 0, 0]}
                        maxBarSize={compareYoy ? 9 : 16}
                        // The current month shows as a sliver even before its first payment.
                        minPointSize={(value: unknown, index: number) =>
                          index === lastIndex && !value ? 2 : 0
                        }
                        isAnimationActive={false}
                      >
                        {chartData.map((row) => (
                          <Cell key={row.month} fill={row.revenue_fill} stroke={row.revenue_edge} />
                        ))}
                        {!compareYoy && (
                          <LabelList
                            dataKey="revenue"
                            content={({ x, y, width, value, index }: any) =>
                              index === lastIndex && value > 0 ? (
                                <text
                                  x={x + width + 2}
                                  y={y - 6}
                                  textAnchor="end"
                                  fontSize={12}
                                  fontWeight={600}
                                  fill="var(--foreground)"
                                  stroke="var(--card)"
                                  strokeWidth={3}
                                  paintOrder="stroke"
                                >
                                  {formatCurrency(value, baseCurrency)}
                                </text>
                              ) : null
                            }
                          />
                        )}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <table className="sr-only">
                  <caption>{t("dashboard.monthly_revenue")}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t("reports.month")}</th>
                      <th scope="col">{seriesNames.revenue}</th>
                      {compareYoy && <th scope="col">{seriesNames.previous_revenue}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {chart.map((p) => (
                      <tr key={p.month}>
                        <th scope="row">
                          {monthLabel(p.month, "long")} {p.month.slice(0, 4)}
                        </th>
                        <td>{formatCurrency(p.revenue, baseCurrency)}</td>
                        {compareYoy && (
                          <td>{formatCurrency(p.previous_revenue ?? 0, baseCurrency)}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </Card>
      </div>

      {/* Top customers by revenue */}
      <Card className="@container gap-0 py-0">
        <PanelHeader
          title={t("dashboard.top_customers")}
          hint={t("dashboard.top_customers_eyebrow")}
        >
          <ViewAllLink to="/customers" label={t("dashboard.view_all_customers")} />
        </PanelHeader>
        {!loading && topCustomers.length === 0 ? (
          <EmptyState
            icon={Users}
            title={t("dashboard.no_revenue_yet")}
            description={t("dashboard.top_customers_empty_hint")}
            className="py-8"
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={topCols.rank}>#</TableHead>
                <TableHead className={topCols.customer}>{t("invoices.customer")}</TableHead>
                <TableHead className={topCols.count}>{t("dashboard.invoices")}</TableHead>
                <TableHead className={topCols.share}>
                  <span className="sr-only @min-[27.5rem]:not-sr-only @min-[27.5rem]:whitespace-nowrap">
                    {t("dashboard.share_of_revenue")}
                  </span>
                  <span aria-hidden="true" className="@min-[27.5rem]:hidden">
                    %
                  </span>
                </TableHead>
                <TableHead className={topCols.revenue}>{t("dashboard.revenue")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody onClick={openRow}>
              {loading ? (
                <SkeletonRows cols={Object.values(topCols)} />
              ) : (
                topCustomers.map((c, i) => {
                  const revenue = c.total_revenue ?? 0;
                  const share = revenueBase > 0 ? (revenue / revenueBase) * 100 : 0;
                  const href = `/invoices/all?customer_id=${encodeURIComponent(c.id)}&customer_name=${encodeURIComponent(c.name)}`;
                  return (
                    <TableRow key={c.id} data-href={href} className={linkRow}>
                      <TableCell className={cn(topCols.rank, "text-muted-foreground tabular-nums")}>
                        {i + 1}
                      </TableCell>
                      <TableCell className={topCols.customer} title={c.name}>
                        <Link to={href} className="outline-none">
                          {c.name}
                        </Link>
                      </TableCell>
                      <TableCell
                        className={cn(topCols.count, "text-secondary-foreground tabular-nums")}
                      >
                        {formatNumber(c.invoice_count ?? 0)}
                      </TableCell>
                      <TableCell className={topCols.share}>
                        <div className="flex items-center gap-3">
                          <div className="hidden h-1 min-w-10 flex-1 overflow-hidden rounded-full bg-chart-track @min-[27.5rem]:block">
                            <div
                              className="h-full rounded-full bg-chart-bar"
                              style={{ width: `${Math.min(100, Math.max(0, share))}%` }}
                            />
                          </div>
                          <span className="ml-auto shrink-0 text-right text-xs text-secondary-foreground tabular-nums">
                            {formatPercent(share)}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className={cn(topCols.revenue, "font-medium tabular-nums")}>
                        {money(revenue)}
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
