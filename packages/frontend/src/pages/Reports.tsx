import { Download, ExternalLink } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { api } from "@/api/client";
import { taxName } from "@/components/invoice-form/types";
import { DatePicker } from "@/components/shared/DatePicker";
import { ExchangeRateDialog } from "@/components/shared/ExchangeRateDialog";
import { FitAmount } from "@/components/shared/FitAmount";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { compactMoney, niceTicks, valueAxisWidth } from "@/lib/chart-ticks";
import { toLocalIsoDate } from "@/lib/date";
import {
  endOfFiscalYear,
  parseFiscalYearStartMonth,
  startOfFiscalYear,
  subFiscalYears,
} from "@/lib/fiscal-year";
import { formatApiError } from "@/lib/format-api-error";
import { cn, formatCurrency, formatDate, formatNumber, formatPercent } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

const REPORT_TABS = [
  "tax-summary",
  "aging",
  "payment-times",
  "quote-results",
  "written-off",
  "revenue-customer",
  "revenue-product",
  "profit-loss",
  "expenses-category",
  "currency-breakdown",
  "cash-flow",
  "accounting-export",
] as const;
type ReportTab = (typeof REPORT_TABS)[number];

function Sparkline({ data, color }: { data: number[]; color: string }) {
  if (!data || data.length === 0) return <span className="text-muted-foreground text-xs">—</span>;
  const w = 80;
  const h = 22;
  const max = Math.max(...data);
  const min = Math.min(...data);
  const range = Math.max(1, max - min);
  const pts = data
    .map((v, i) => {
      const x = (i / Math.max(1, data.length - 1)) * (w - 2) + 1;
      const y = h - 1 - ((v - min) / range) * (h - 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={w} height={h} className="block ml-auto" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} />
    </svg>
  );
}

// On a phone a report's table has no room for every column. It keeps the first
// one and the amount that counts most, and lists the others under the first one
// (`Folded`). The card's width decides, because on a tablet the sidebar takes a
// part of the screen. Tables with five or six columns fold there too, at `@2xl`.
const WIDE_ONLY = "hidden @md:table-cell";
const NAME_CELL = "w-full font-medium whitespace-normal wrap-anywhere @md:w-auto @md:min-w-32";

/** The columns that a narrow table leaves out, as lines with their label. */
function Folded({
  rows,
  className = "@md:hidden",
}: {
  rows: [label: string, value: ReactNode][];
  className?: string;
}) {
  return (
    <dl className={cn("mt-0.5 text-xs font-normal", className)}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap gap-x-1.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What can become of a quote, as the fields of the report begin, each with its label. */
const QUOTE_RESULTS = [
  ["open", "reports.quotes_open"],
  ["won", "reports.quotes_won"],
  ["rejected", "quotes.tab_rejected"],
  ["expired", "quotes.tab_expired"],
] as const;

/** One tax of the tax summary. */
function TaxRow({
  row,
  name,
  currency,
  className,
}: {
  row: { tax_rate: number; taxable_amount: number; tax_collected: number };
  name: string;
  currency: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const taxable = formatCurrency(row.taxable_amount, currency);
  return (
    <TableRow className={className}>
      <TableCell className={NAME_CELL}>
        {name}
        <Folded
          rows={[
            [t("reports.rate"), `${row.tax_rate}%`],
            [t("reports.taxable_amount"), taxable],
          ]}
        />
      </TableCell>
      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>{row.tax_rate}%</TableCell>
      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>{taxable}</TableCell>
      <TableCell className="text-right tabular-nums">
        {formatCurrency(row.tax_collected, currency)}
      </TableCell>
    </TableRow>
  );
}

function isReportTab(value: string | null | undefined): value is ReportTab {
  return value != null && (REPORT_TABS as readonly string[]).includes(value);
}

// Local-date formatting: the fiscal-year helpers build local-midnight Dates,
// so UTC-based toIsoDate would shift preset boundaries by one day (e.g.
// "This Year" starting Dec-31 instead of Jan-01 east of UTC).
const fmtDate = toLocalIsoDate;

function DateRangePicker({
  dateFrom,
  dateTo,
  onChange,
}: {
  dateFrom: string;
  dateTo: string;
  onChange: (from: string, to: string) => void;
}) {
  const { t } = useTranslation();
  const fiscalStartMonth = useSettingsStore((s) =>
    parseFiscalYearStartMonth(s.settings.fiscal_year_start_month),
  );
  const now = new Date();
  const fyStart = startOfFiscalYear(now, fiscalStartMonth);
  const lastFyAnchor = subFiscalYears(now, fiscalStartMonth, 1);
  const presets = [
    {
      label: t("reports.this_month"),
      from: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`,
      to: fmtDate(now),
    },
    {
      label: t("reports.last_month"),
      from: (() => {
        const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        return fmtDate(d);
      })(),
      to: (() => {
        const d = new Date(now.getFullYear(), now.getMonth(), 0);
        return fmtDate(d);
      })(),
    },
    { label: t("reports.this_year"), from: fmtDate(fyStart), to: fmtDate(now) },
    {
      label: t("reports.last_year"),
      from: fmtDate(startOfFiscalYear(lastFyAnchor, fiscalStartMonth)),
      to: fmtDate(endOfFiscalYear(lastFyAnchor, fiscalStartMonth)),
    },
  ];

  return (
    <div className="flex flex-wrap items-center gap-2">
      <DatePicker
        aria-label={t("date_range.from_date")}
        value={dateFrom}
        max={dateTo || undefined}
        onChange={(day) => onChange(day, dateTo)}
        className="w-40"
      />
      <span className="text-muted-foreground text-sm">{t("common.to")}</span>
      <DatePicker
        aria-label={t("date_range.to_date")}
        value={dateTo}
        min={dateFrom || undefined}
        onChange={(day) => onChange(dateFrom, day)}
        className="w-40"
      />
      {presets.map((p) => (
        <Button key={p.label} variant="outline" size="sm" onClick={() => onChange(p.from, p.to)}>
          {p.label}
        </Button>
      ))}
    </div>
  );
}

export default function Reports() {
  const { t } = useTranslation();
  const plural = usePlural();
  const can = useCan();
  const navigate = useNavigate();
  const { tab: tabParam } = useParams<{ tab: string }>();
  const tab: ReportTab = isReportTab(tabParam) ? tabParam : "tax-summary";
  const fiscalStartMonth = useSettingsStore((s) =>
    parseFiscalYearStartMonth(s.settings.fiscal_year_start_month),
  );
  // Report totals are consolidated into the base currency by the backend, so
  // they're formatted with the base currency symbol. Aging rows list each
  // invoice in its own currency.
  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );
  const now = new Date();
  // The dashboard links here with the day of the oldest invoice it is about.
  const from = useSearchParams()[0].get("from");
  const [dateFrom, setDateFrom] = useState(
    () => from || fmtDate(startOfFiscalYear(now, fiscalStartMonth)),
  );
  const [dateTo, setDateTo] = useState(() => fmtDate(now));
  const [monthsAhead, setMonthsAhead] = useState(6);
  const [aeFormat, setAeFormat] = usePersistentState<"xero" | "quickbooks" | "datev">(
    "inkvoice.reports.ae_format",
    "xero",
  );
  // The numbers that identify the accountant's DATEV client rarely change,
  // so they are kept in this browser.
  const [datev, setDatev] = usePersistentState("inkvoice.reports.datev", {
    consultant: "",
    client: "",
    chart: "03" as "03" | "04",
    length: "4",
    debtor: "",
    bank: "",
  });
  const setDatevField = (k: keyof typeof datev, v: string) =>
    setDatev((prev) => ({ ...prev, [k]: v }));
  const [aeSalesAccount, setAeSalesAccount] = useState("200");
  const [aeExpenseAccount, setAeExpenseAccount] = useState("400");
  // The report that was read last. Each has a shape of its own, so only the one
  // of this tab is shown: the Back button changes the tab without a click on it.
  const [report, setReport] = useState<{ tab: ReportTab; data: any } | null>(null);
  const data = report?.tab === tab ? report.data : null;
  // The currency whose invoices without a rate get one.
  const [rateFor, setRateFor] = useState("");
  const [rateOpen, setRateOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  /** A group of the aging report: "current", or its days, such as "1-30". */
  const agingLabel = (key: string) =>
    key === "current" ? t("reports.aging_current") : t("reports.aging_days", { days: key });

  // Early-payment discounts lower the tax on the day of the payment. Where that
  // takes a document first, they stand below the total for information.
  const discounts = tab === "tax-summary" ? data?.early_payment_discount : undefined;
  const discountRows = discounts?.rows.map((r: any, i: number) => (
    <TaxRow
      key={`discount-${i}`}
      row={r}
      name={t("reports.discount_taken", { tax: taxName(r.tax_name) })}
      currency={baseCurrency}
      className={discounts.in_totals ? undefined : "text-muted-foreground"}
    />
  ));

  // The two bars of a month stand on each other, so they reach to the first amount and to both.
  const flowEnds: number[] =
    tab === "cash-flow" && Array.isArray(data)
      ? data.flatMap((r) => [r.expected_invoiced, r.total])
      : [];
  const flowTicks = niceTicks(Math.max(0, ...flowEnds), Math.min(0, ...flowEnds));

  // Another tab or other days ask again before the answer is there; only the latest may land.
  const reportRequest = useRef(0);
  const fetchReport = useCallback(async () => {
    const request = ++reportRequest.current;
    setLoadError(null);
    // A download-only tab has no report to read.
    setLoading(tab !== "accounting-export");
    if (tab === "accounting-export") return;
    try {
      const params: Record<string, string> = {};
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
      const res = await {
        "tax-summary": () => api.getTaxSummary(params),
        aging: () => api.getAgingReport(),
        "payment-times": () => api.getPaymentTimes(params),
        "quote-results": () => api.getQuoteResults(params),
        "written-off": () => api.getWrittenOff(params),
        "revenue-customer": () => api.getRevenueByCustomer(params),
        "revenue-product": () => api.getRevenueByProduct(params),
        "profit-loss": () => api.getProfitLoss(params),
        "expenses-category": () => api.getExpensesByCategory(params),
        "currency-breakdown": () => api.getCurrencyBreakdown(params),
        "cash-flow": () => api.getCashFlowForecast(monthsAhead),
      }[tab]();
      if (request !== reportRequest.current) return;
      setReport({ tab, data: res.data });
    } catch (e) {
      if (request !== reportRequest.current) return;
      setLoadError(formatApiError(e, t));
      setReport(null);
    }
    setLoading(false);
  }, [tab, dateFrom, dateTo, monthsAhead, t]);

  useEffect(() => {
    fetchReport();
  }, [fetchReport]);

  useEffect(() => {
    if (tabParam && !isReportTab(tabParam)) {
      navigate("/reports/tax-summary", { replace: true });
    }
  }, [tabParam, navigate]);

  const unsentQuotes: number =
    tab === "quote-results" && Array.isArray(data)
      ? data.reduce((sum: number, r: any) => sum + r.expired_unsent_count, 0)
      : 0;

  const unrated: { currency: string; unrated_count: number }[] =
    tab === "currency-breakdown" ? (data?.rows ?? []).filter((r: any) => r.unrated_count > 0) : [];

  const csvReport =
    tab === "revenue-customer"
      ? "revenue-by-customer"
      : tab === "revenue-product"
        ? "revenue-by-product"
        : tab === "cash-flow"
          ? "cash-flow-forecast"
          : tab === "expenses-category"
            ? "expenses-by-category"
            : tab;
  const exportCsv = () => {
    const params: Record<string, string> = {};
    if (tab === "cash-flow") {
      params.months = String(monthsAhead);
    } else {
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
    }
    window.open(api.reportCsvUrl(csvReport, params), "_blank");
  };

  const downloadAccounting = async (
    dataset: "invoices" | "credit_notes" | "payments" | "expenses",
  ) => {
    if (aeFormat === "datev") {
      try {
        await api.downloadDatevExport({
          dataset,
          date_from: dateFrom,
          date_to: dateTo,
          consultant_number: datev.consultant,
          client_number: datev.client,
          chart: datev.chart,
          account_length: datev.length,
          debtor_account: datev.debtor,
          bank_account: datev.bank,
        });
      } catch (e) {
        toast.error(formatApiError(e, t));
      }
      return;
    }
    const params: Record<string, string> = { format: aeFormat, dataset };
    if (dateFrom) params.date_from = dateFrom;
    if (dateTo) params.date_to = dateTo;
    if (aeFormat === "xero") {
      params.sales_account = aeSalesAccount;
      params.expense_account = aeExpenseAccount;
    }
    window.open(api.accountingExportCsvUrl(params), "_blank");
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
          {t("reports.title")}
        </h1>
        {tab !== "accounting-export" && (
          <Button variant="outline" onClick={exportCsv}>
            <Download className="h-4 w-4 mr-2" /> {t("common.export_csv")}
          </Button>
        )}
      </div>

      {loadError && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <p className="text-sm text-muted-foreground flex-1">{loadError}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => fetchReport()}>
            {t("common.retry")}
          </Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => navigate(`/reports/${v}`)}>
        <TabsList>
          <TabsTrigger value="tax-summary">{t("reports.tab_tax_summary")}</TabsTrigger>
          <TabsTrigger value="aging">{t("reports.tab_aging")}</TabsTrigger>
          <TabsTrigger value="payment-times">{t("reports.tab_payment_times")}</TabsTrigger>
          <TabsTrigger value="quote-results">{t("reports.tab_quote_results")}</TabsTrigger>
          <TabsTrigger value="written-off">{t("reports.tab_written_off")}</TabsTrigger>
          <TabsTrigger value="revenue-customer">{t("reports.tab_revenue_customer")}</TabsTrigger>
          <TabsTrigger value="revenue-product">{t("reports.tab_revenue_product")}</TabsTrigger>
          <TabsTrigger value="profit-loss">{t("reports.tab_profit_loss")}</TabsTrigger>
          <TabsTrigger value="expenses-category">{t("reports.tab_expenses_category")}</TabsTrigger>
          <TabsTrigger value="currency-breakdown">
            {t("reports.tab_currency_breakdown")}
          </TabsTrigger>
          <TabsTrigger value="cash-flow">{t("reports.tab_cash_flow")}</TabsTrigger>
          <TabsTrigger value="accounting-export">{t("reports.tab_accounting_export")}</TabsTrigger>
        </TabsList>
      </Tabs>

      {tab !== "aging" && tab !== "cash-flow" && (
        <DateRangePicker
          dateFrom={dateFrom}
          dateTo={dateTo}
          onChange={(f, t) => {
            setDateFrom(f);
            setDateTo(t);
          }}
        />
      )}

      {tab === "cash-flow" && (
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">{t("reports.months_ahead")}:</span>
          {[3, 6, 12].map((n) => (
            <Button
              key={n}
              variant={monthsAhead === n ? "default" : "outline"}
              size="sm"
              onClick={() => setMonthsAhead(n)}
            >
              {n}
            </Button>
          ))}
        </div>
      )}

      {tab === "accounting-export" && (
        <Card>
          <CardContent className="pt-6 space-y-4">
            <p className="text-sm text-muted-foreground">{t("reports.ae_intro")}</p>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{t("reports.ae_format")}:</span>
              {(["xero", "quickbooks", "datev"] as const).map((f) => (
                <Button
                  key={f}
                  variant={aeFormat === f ? "default" : "outline"}
                  size="sm"
                  onClick={() => setAeFormat(f)}
                >
                  {f === "xero" ? "Xero" : f === "quickbooks" ? "QuickBooks Online" : "DATEV"}
                </Button>
              ))}
            </div>

            {aeFormat === "xero" && (
              <div className="flex flex-wrap items-end gap-3">
                <FormField label={t("reports.ae_sales_account")}>
                  <Input
                    value={aeSalesAccount}
                    onChange={(e) => setAeSalesAccount(e.target.value)}
                    className="w-32"
                  />
                </FormField>
                <FormField label={t("reports.ae_expense_account")}>
                  <Input
                    value={aeExpenseAccount}
                    onChange={(e) => setAeExpenseAccount(e.target.value)}
                    className="w-32"
                  />
                </FormField>
                <p className="text-xs text-muted-foreground flex-1 min-w-[12rem]">
                  {t("reports.ae_account_hint")}
                </p>
              </div>
            )}

            {aeFormat === "datev" && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-end gap-3">
                  {(
                    [
                      ["consultant", t("reports.datev_consultant"), ""],
                      ["client", t("reports.datev_client"), ""],
                      ["length", t("reports.datev_length"), "4"],
                      [
                        "debtor",
                        t("reports.datev_debtor"),
                        String(10 ** (Number(datev.length) || 4)),
                      ],
                      ["bank", t("reports.datev_bank"), datev.chart === "04" ? "1800" : "1200"],
                    ] as const
                  ).map(([k, label, placeholder]) => (
                    // The two without a default have to come from the tax advisor.
                    <FormField key={k} label={label} required={!placeholder}>
                      <Input
                        inputMode="numeric"
                        value={datev[k]}
                        placeholder={placeholder}
                        onChange={(e) => setDatevField(k, e.target.value.replace(/\D/g, ""))}
                        className="w-32"
                      />
                    </FormField>
                  ))}
                  <FormField label={t("reports.datev_chart")} group>
                    <div className="flex gap-1">
                      {(["03", "04"] as const).map((c) => (
                        <Button
                          key={c}
                          variant={datev.chart === c ? "default" : "outline"}
                          size="sm"
                          onClick={() => setDatevField("chart", c)}
                        >
                          SKR{c}
                        </Button>
                      ))}
                    </div>
                  </FormField>
                </div>
                <p className="text-xs text-muted-foreground">{t("reports.datev_hint")}</p>
              </div>
            )}

            <div className="divide-y rounded-md border">
              {(
                [
                  {
                    ds: "invoices",
                    label: t("reports.ae_invoices"),
                    hint: t(
                      aeFormat === "datev"
                        ? "reports.datev_invoices_hint"
                        : aeFormat === "xero"
                          ? "reports.ae_xero_invoices_hint"
                          : "reports.ae_invoices_hint",
                    ),
                  },
                  {
                    ds: "credit_notes",
                    label: t("reports.ae_credit_notes"),
                    hint: t("reports.ae_credit_notes_hint"),
                  },
                  {
                    ds: "payments",
                    label: t("reports.ae_payments"),
                    hint: t(
                      aeFormat === "datev"
                        ? "reports.datev_payments_hint"
                        : "reports.ae_payments_hint",
                    ),
                  },
                  {
                    ds: "expenses",
                    label: t("reports.ae_expenses"),
                    hint: t("reports.ae_expenses_hint"),
                  },
                ] as const
              )
                // DATEV gets invoices and payments; expenses come from the receipts.
                .filter((row) => aeFormat !== "datev" || row.ds !== "expenses")
                // Only QuickBooks wants the credit notes in a file of their own.
                .filter((row) => aeFormat === "quickbooks" || row.ds !== "credit_notes")
                .map((row) => (
                  <div key={row.ds} className="flex items-center justify-between gap-4 p-3">
                    <div>
                      <p className="text-sm font-medium">{row.label}</p>
                      <p className="text-xs text-muted-foreground">{row.hint}</p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => downloadAccounting(row.ds)}>
                      <Download className="h-4 w-4 mr-2" /> {t("reports.ae_download")}
                    </Button>
                  </div>
                ))}
            </div>

            <p className="text-xs text-muted-foreground">
              {aeFormat !== "datev" && `${t("reports.ae_credit_notes_once")} `}
              <a
                href="https://docs.inkvoice.app/features/accounting-export"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                {t("reports.ae_docs_hint")}
                <ExternalLink aria-hidden="true" className="size-3" />
              </a>
            </p>
          </CardContent>
        </Card>
      )}

      {loading && (
        <div className="flex justify-center py-8" role="status">
          <div className="animate-spin h-6 w-6 border-2 border-primary border-t-transparent rounded-full" />
          <span className="sr-only">{t("common.loading")}</span>
        </div>
      )}

      {!loading && tab === "tax-summary" && data && (
        <Card>
          <CardContent className="@container pt-6">
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.tax_name")}</TableHead>
                  <TableHead className={cn("text-right", WIDE_ONLY)}>{t("reports.rate")}</TableHead>
                  <TableHead className={cn("text-right", WIDE_ONLY)}>
                    {t("reports.taxable_amount")}
                  </TableHead>
                  <TableHead className="text-right">{t("reports.tax_collected")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows?.length === 0 && !discounts && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_tax_data")}
                    </TableCell>
                  </TableRow>
                )}
                {data.rows?.map((r: any, i: number) => (
                  <TaxRow key={i} row={r} name={taxName(r.tax_name)} currency={baseCurrency} />
                ))}
                {discounts?.in_totals && discountRows}
                {data.totals &&
                  (data.totals.taxable_amount > 0 ||
                    data.totals.tax_collected > 0 ||
                    discounts?.in_totals) && (
                    <TableRow className="font-semibold">
                      <TableCell>
                        {t("common.total")}
                        <Folded
                          rows={[
                            [
                              t("reports.taxable_amount"),
                              formatCurrency(data.totals.taxable_amount, baseCurrency),
                            ],
                          ]}
                        />
                      </TableCell>
                      <TableCell className={WIDE_ONLY} />
                      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                        {formatCurrency(data.totals.taxable_amount, baseCurrency)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrency(data.totals.tax_collected, baseCurrency)}
                      </TableCell>
                    </TableRow>
                  )}
                {discounts && !discounts.in_totals && discountRows}
              </TableBody>
            </Table>
            {discounts && !discounts.in_totals && (
              <p className="mt-4 text-sm text-muted-foreground">
                {t("reports.discount_taken_note")}
              </p>
            )}
            {data.written_off_tax > 0 && (
              <p className="mt-4 text-sm text-muted-foreground">
                {t("reports.written_off_tax_note", {
                  amount: formatCurrency(data.written_off_tax, baseCurrency),
                })}
              </p>
            )}
            {data.card_fees > 0 && (
              <p className="mt-4 text-sm text-muted-foreground">
                {t("card_fee.report")}: {formatCurrency(data.card_fees, baseCurrency)}.{" "}
                {t("card_fee.tax_nz")}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "aging" && Array.isArray(data) && (
        <div className="space-y-4">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-4">
            {data.map((bucket: any, i: number) => (
              <Card key={i}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs text-muted-foreground">
                    {agingLabel(bucket.key)}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-xl font-bold tabular-nums">
                    <FitAmount text={formatCurrency(bucket.total, baseCurrency)} />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {plural("reports.invoices_count", bucket.count)}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
          {data.map(
            (bucket: any, i: number) =>
              bucket.invoices.length > 0 && (
                <Card key={i}>
                  <CardHeader>
                    <CardTitle className="text-sm">{agingLabel(bucket.key)}</CardTitle>
                  </CardHeader>
                  <CardContent className="@container">
                    <Table className="[&_th]:whitespace-normal">
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("reports.invoice_number")}</TableHead>
                          <TableHead className={WIDE_ONLY}>{t("reports.customer")}</TableHead>
                          <TableHead className={WIDE_ONLY}>{t("reports.due_date")}</TableHead>
                          <TableHead className="text-right">{t("reports.balance")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {bucket.invoices.map((inv: any) => (
                          <TableRow
                            key={inv.id}
                            className="cursor-pointer hover:bg-accent/50"
                            onClick={() => navigate(`/invoices/${inv.id}`)}
                          >
                            <TableCell className={NAME_CELL}>
                              {inv.invoice_number}
                              <Folded
                                rows={[
                                  [t("reports.customer"), inv.customer_name],
                                  [
                                    t("reports.due_date"),
                                    inv.due_date ? formatDate(inv.due_date) : "-",
                                  ],
                                ]}
                              />
                            </TableCell>
                            <TableCell className={cn("whitespace-normal wrap-anywhere", WIDE_ONLY)}>
                              {inv.customer_name}
                            </TableCell>
                            <TableCell className={cn("text-muted-foreground", WIDE_ONLY)}>
                              {inv.due_date ? formatDate(inv.due_date) : "-"}
                            </TableCell>
                            <TableCell className="text-right tabular-nums font-medium">
                              {formatCurrency(inv.open_amount, inv.currency)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </CardContent>
                </Card>
              ),
          )}
        </div>
      )}

      {!loading && tab === "payment-times" && Array.isArray(data) && (
        <Card>
          <CardContent className="@container pt-6">
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.customer")}</TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.paid_invoices")}
                  </TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.days_to_pay")}
                  </TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.paid_late")}
                  </TableHead>
                  <TableHead className="text-right">{t("reports.days_late")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_payment_times")}
                    </TableCell>
                  </TableRow>
                )}
                {data.map((r: any, i: number) => (
                  <TableRow key={i}>
                    <TableCell className={NAME_CELL}>
                      {r.customer_name}
                      <Folded
                        className="@2xl:hidden"
                        rows={[
                          [t("reports.paid_invoices"), formatNumber(r.paid_count)],
                          [t("reports.days_to_pay"), formatNumber(r.days_to_pay)],
                          [t("reports.paid_late"), formatNumber(r.late_count)],
                        ]}
                      />
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                      {formatNumber(r.paid_count)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                      {formatNumber(r.days_to_pay)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                      {formatNumber(r.late_count)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.days_late === null ? "-" : formatNumber(r.days_late)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-4 text-sm text-muted-foreground">{t("reports.payment_times_note")}</p>
          </CardContent>
        </Card>
      )}

      {!loading && tab === "quote-results" && Array.isArray(data) && (
        <Card>
          <CardContent className="@container pt-6">
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.currency")}</TableHead>
                  {QUOTE_RESULTS.map(([result, label]) => (
                    <TableHead key={result} className="hidden text-right @2xl:table-cell">
                      {t(label)}
                    </TableHead>
                  ))}
                  <TableHead className="text-right">{t("reports.win_rate")}</TableHead>
                  <TableHead className="text-right">{t("reports.win_rate_by_value")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_quote_results")}
                    </TableCell>
                  </TableRow>
                )}
                {data.map((r: any) => (
                  <TableRow key={r.currency}>
                    <TableCell className={NAME_CELL}>
                      {r.currency}
                      <Folded
                        className="@2xl:hidden"
                        rows={QUOTE_RESULTS.map(([result, label]) => [
                          t(label),
                          `${formatNumber(r[`${result}_count`])} (${formatCurrency(r[`${result}_total`], r.currency)})`,
                        ])}
                      />
                    </TableCell>
                    {QUOTE_RESULTS.map(([result]) => (
                      <TableCell
                        key={result}
                        className="hidden text-right tabular-nums @2xl:table-cell"
                      >
                        {formatNumber(r[`${result}_count`])}
                        <div className="text-xs text-muted-foreground">
                          {formatCurrency(r[`${result}_total`], r.currency)}
                        </div>
                      </TableCell>
                    ))}
                    {[r.win_rate, r.win_rate_by_value].map((rate, i) => (
                      <TableCell key={i} className="text-right tabular-nums">
                        {rate === null ? "-" : formatPercent(rate)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="mt-4 text-sm text-muted-foreground">{t("reports.quote_results_note")}</p>
            {unsentQuotes > 0 && (
              <p className="mt-2 text-sm text-muted-foreground">
                {plural("reports.quotes_unsent", unsentQuotes)}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {!loading && tab === "written-off" && data?.rows && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {(
              [
                [t("write_off.small_difference"), data.totals.small_difference],
                [t("write_off.bad_debt"), data.totals.bad_debt],
                [t("common.total"), data.totals.all],
              ] as const
            ).map(([label, total]) => (
              <Card key={label}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs text-muted-foreground">{label}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-xl font-bold tabular-nums">
                    <FitAmount text={formatCurrency(total.amount, data.base_currency)} />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {plural("reports.written_off_total_detail", total.count, {
                      tax: formatCurrency(total.tax, data.base_currency),
                    })}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
          <Card>
            <CardContent className="@container pt-6">
              <Table className="[&_th]:whitespace-normal">
                <TableHeader>
                  <TableRow>
                    <TableHead className="hidden @2xl:table-cell">
                      {t("reports.written_off_date")}
                    </TableHead>
                    <TableHead>{t("reports.invoice_number")}</TableHead>
                    <TableHead className="hidden @2xl:table-cell">
                      {t("reports.customer")}
                    </TableHead>
                    <TableHead className="hidden @2xl:table-cell">
                      {t("reports.written_off_kind")}
                    </TableHead>
                    <TableHead className="text-right">{t("reports.written_off_amount")}</TableHead>
                    <TableHead className="hidden text-right @2xl:table-cell">
                      {t("reports.written_off_tax")}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.rows.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                        {t("reports.no_written_off")}
                      </TableCell>
                    </TableRow>
                  )}
                  {data.rows.map((r: any) => (
                    <TableRow
                      key={r.id}
                      className="cursor-pointer hover:bg-accent/50"
                      onClick={() => navigate(`/invoices/${r.id}`)}
                    >
                      <TableCell className="hidden text-muted-foreground @2xl:table-cell">
                        {formatDate(r.date)}
                      </TableCell>
                      <TableCell className={NAME_CELL}>
                        {r.invoice_number}
                        <Folded
                          className="@2xl:hidden"
                          rows={[
                            [t("reports.written_off_date"), formatDate(r.date)],
                            [t("reports.customer"), r.customer_name],
                            [t("reports.written_off_kind"), t(`write_off.${r.kind}`)],
                            [t("reports.written_off_tax"), formatCurrency(r.tax, r.currency)],
                          ]}
                        />
                      </TableCell>
                      <TableCell className="hidden whitespace-normal wrap-anywhere @2xl:table-cell">
                        {r.customer_name}
                      </TableCell>
                      <TableCell className="hidden @2xl:table-cell">
                        {t(`write_off.${r.kind}`)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-medium">
                        {formatCurrency(r.amount, r.currency)}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                        {formatCurrency(r.tax, r.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "revenue-customer" && (
        <Card>
          <CardContent className="@container pt-6">
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.customer")}</TableHead>
                  <TableHead className={cn("text-right", WIDE_ONLY)}>{t("nav.invoices")}</TableHead>
                  <TableHead className="text-right">{t("reports.total_revenue")}</TableHead>
                  <TableHead className={cn("text-right", WIDE_ONLY)}>
                    {t("reports.average_invoice")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(!Array.isArray(data) || data.length === 0) && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_revenue_data")}
                    </TableCell>
                  </TableRow>
                )}
                {Array.isArray(data) &&
                  data.map((r: any, i: number) => (
                    <TableRow key={i}>
                      <TableCell className={NAME_CELL}>
                        {r.customer_name}
                        <Folded
                          rows={[
                            [t("nav.invoices"), r.invoice_count],
                            [
                              t("reports.average_invoice"),
                              formatCurrency(r.average_invoice, baseCurrency),
                            ],
                          ]}
                        />
                      </TableCell>
                      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                        {r.invoice_count}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrency(r.total_revenue, baseCurrency)}
                      </TableCell>
                      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                        {formatCurrency(r.average_invoice, baseCurrency)}
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!loading && tab === "revenue-product" && (
        <Card>
          <CardContent className="@container pt-6">
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.product")}</TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.quantity_sold")}
                  </TableHead>
                  <TableHead className="text-right">{t("reports.total_revenue")}</TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.average_price")}
                  </TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.trend")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(!data?.rows || data.rows.length === 0) && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_revenue_data")}
                    </TableCell>
                  </TableRow>
                )}
                {data?.rows?.map((r: any, i: number) => {
                  const trend = (
                    <Sparkline data={r.monthly_quantities ?? []} color="var(--chart-2)" />
                  );
                  return (
                    <TableRow key={i}>
                      <TableCell className={NAME_CELL}>
                        {r.product_name}
                        <Folded
                          className="@2xl:hidden"
                          rows={[
                            [t("reports.quantity_sold"), formatNumber(r.quantity_sold)],
                            [
                              t("reports.average_price"),
                              formatCurrency(r.average_price, baseCurrency),
                            ],
                            [t("reports.trend"), trend],
                          ]}
                        />
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                        {formatNumber(r.quantity_sold)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {formatCurrency(r.total_revenue, baseCurrency)}
                      </TableCell>
                      <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                        {formatCurrency(r.average_price, baseCurrency)}
                      </TableCell>
                      <TableCell className="hidden text-right @2xl:table-cell">{trend}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!loading && tab === "profit-loss" && data && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs text-muted-foreground">
                  {t("reports.total_revenue")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xl font-bold tabular-nums">
                  <FitAmount text={formatCurrency(data.revenue ?? 0, data.base_currency)} />
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs text-muted-foreground">
                  {t("reports.total_expenses")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-xl font-bold tabular-nums">
                  <FitAmount text={formatCurrency(data.expenses ?? 0, data.base_currency)} />
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs text-muted-foreground">
                  {t("reports.net_income")}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p
                  className={`text-xl font-bold tabular-nums ${
                    (data.net ?? 0) < 0 ? "text-destructive" : ""
                  }`}
                >
                  <FitAmount text={formatCurrency(data.net ?? 0, data.base_currency)} />
                </p>
              </CardContent>
            </Card>
          </div>
          {data.written_off > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("reports.written_off_revenue_note", {
                amount: formatCurrency(data.written_off, data.base_currency),
              })}
            </p>
          )}
          {data.card_fees > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("card_fee.report_note", {
                amount: formatCurrency(data.card_fees, data.base_currency),
              })}
            </p>
          )}
          <Card>
            <CardContent className="@container pt-6">
              <Table className="[&_th]:whitespace-normal">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("reports.month")}</TableHead>
                    <TableHead className={cn("text-right", WIDE_ONLY)}>
                      {t("reports.total_revenue")}
                    </TableHead>
                    <TableHead className={cn("text-right", WIDE_ONLY)}>
                      {t("reports.total_expenses")}
                    </TableHead>
                    {data.card_fees > 0 && (
                      <TableHead className={cn("text-right", WIDE_ONLY)}>
                        {t("card_fee.report")}
                      </TableHead>
                    )}
                    <TableHead className="text-right">{t("reports.net_income")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(!data.months || data.months.length === 0) && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                        {t("reports.no_pl_data")}
                      </TableCell>
                    </TableRow>
                  )}
                  {data.months?.map((r: any) => (
                    <TableRow key={r.month}>
                      <TableCell className={cn(NAME_CELL, "@md:min-w-0 @md:whitespace-nowrap")}>
                        {r.month}
                        <Folded
                          rows={[
                            [
                              t("reports.total_revenue"),
                              formatCurrency(r.revenue, data.base_currency),
                            ],
                            [
                              t("reports.total_expenses"),
                              formatCurrency(r.expenses, data.base_currency),
                            ],
                            ...(data.card_fees > 0
                              ? [
                                  [
                                    t("card_fee.report"),
                                    formatCurrency(r.card_fees, data.base_currency),
                                  ] as [string, string],
                                ]
                              : []),
                          ]}
                        />
                      </TableCell>
                      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                        {formatCurrency(r.revenue, data.base_currency)}
                      </TableCell>
                      <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                        {formatCurrency(r.expenses, data.base_currency)}
                      </TableCell>
                      {data.card_fees > 0 && (
                        <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                          {formatCurrency(r.card_fees, data.base_currency)}
                        </TableCell>
                      )}
                      <TableCell
                        className={`text-right tabular-nums font-medium ${
                          r.net < 0 ? "text-destructive" : ""
                        }`}
                      >
                        {formatCurrency(r.net, data.base_currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      {!loading && tab === "expenses-category" && data && (
        <Card>
          <CardContent className="@container pt-6">
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("expenses.category")}</TableHead>
                  <TableHead className={cn("text-right", WIDE_ONLY)}>
                    {t("reports.count")}
                  </TableHead>
                  <TableHead className="text-right">{t("common.total")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(!data.rows || data.rows.length === 0) && (
                  <TableRow>
                    <TableCell colSpan={3} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_expense_data")}
                    </TableCell>
                  </TableRow>
                )}
                {data.rows?.map((r: any, i: number) => (
                  <TableRow key={i}>
                    <TableCell className={NAME_CELL}>
                      {r.category}
                      <Folded rows={[[t("reports.count"), r.count]]} />
                    </TableCell>
                    <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                      {r.count}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(r.total, baseCurrency)}
                    </TableCell>
                  </TableRow>
                ))}
                {data.rows?.length > 0 && (
                  <TableRow className="font-semibold">
                    <TableCell>{t("common.total")}</TableCell>
                    <TableCell className={WIDE_ONLY} />
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(data.total ?? 0, baseCurrency)}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!loading && tab === "currency-breakdown" && data && (
        <Card>
          <CardContent className="@container pt-6">
            {unrated.length > 0 && (
              <div className="mb-4 space-y-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
                {unrated.map((r) => (
                  <div
                    key={r.currency}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                  >
                    <span>
                      {plural("reports.unrated", r.unrated_count, { currency: r.currency })}
                    </span>
                    {can("invoices", "update") && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="text-foreground"
                        onClick={() => {
                          setRateFor(r.currency);
                          setRateOpen(true);
                        }}
                      >
                        {t("reports.set_rate")}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <Table className="[&_th]:whitespace-normal">
              <TableHeader>
                <TableRow>
                  <TableHead>{t("reports.currency")}</TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("nav.invoices")}
                  </TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.native_total")}
                  </TableHead>
                  <TableHead className="hidden text-right @2xl:table-cell">
                    {t("reports.rate")}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("reports.base_total", { currency: data.base_currency })}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(!data.rows || data.rows.length === 0) && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-muted-foreground">
                      {t("reports.no_currency_data")}
                    </TableCell>
                  </TableRow>
                )}
                {data.rows?.map((r: any) => (
                  <TableRow key={r.currency}>
                    <TableCell className={cn(NAME_CELL, "@md:min-w-0")}>
                      {r.currency}
                      <Folded
                        className="@2xl:hidden"
                        rows={[
                          [t("nav.invoices"), r.invoice_count],
                          [t("reports.native_total"), formatCurrency(r.native_total, r.currency)],
                          [t("reports.rate"), r.exchange_rate],
                        ]}
                      />
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                      {r.invoice_count}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                      {formatCurrency(r.native_total, r.currency)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums @2xl:table-cell">
                      {r.exchange_rate}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(r.base_total, data.base_currency)}
                    </TableCell>
                  </TableRow>
                ))}
                {data.rows?.length > 0 && (
                  <TableRow className="font-semibold">
                    <TableCell className="whitespace-normal">
                      {t("reports.consolidated_total", { currency: data.base_currency })}
                    </TableCell>
                    <TableCell colSpan={3} className="hidden @2xl:table-cell" />
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(data.base_total ?? 0, data.base_currency)}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {!loading && tab === "cash-flow" && Array.isArray(data) && (
        <div className="space-y-4">
          {data[0]?.overdue_receivables > 0 && (
            <Card>
              <CardContent className="pt-6">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium">{t("reports.overdue_receivables")}</span>
                  <span className="font-medium tabular-nums">
                    {formatCurrency(data[0].overdue_receivables, baseCurrency)}
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("reports.overdue_receivables_description")}
                </p>
              </CardContent>
            </Card>
          )}
          {data[0]?.undated_receivables > 0 && (
            <Card>
              <CardContent className="pt-6">
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="font-medium">{t("reports.undated_receivables")}</span>
                  <span className="font-medium tabular-nums">
                    {formatCurrency(data[0].undated_receivables, baseCurrency)}
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("reports.undated_receivables_description")}
                </p>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardContent className="pt-6">
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
                    <CartesianGrid
                      strokeDasharray="2 4"
                      stroke="currentColor"
                      className="text-border"
                      vertical={false}
                    />
                    <XAxis
                      dataKey="month"
                      tick={{ fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      width={valueAxisWidth(
                        flowTicks.map((v) => compactMoney(v, baseCurrency)),
                        10,
                      )}
                      ticks={flowTicks}
                      domain={[flowTicks[0], flowTicks[flowTicks.length - 1]]}
                      interval={0}
                      tick={{ fontSize: 10 }}
                      tickFormatter={(v: number) => compactMoney(v, baseCurrency)}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      formatter={(value: any) => formatCurrency(value, baseCurrency)}
                      labelClassName="text-muted-foreground"
                      contentStyle={{
                        background: "var(--popover)",
                        border: "1px solid var(--border)",
                        borderRadius: 6,
                        fontSize: 12,
                      }}
                    />
                    {/* Animation disabled: the react-smooth grow animation can
                        freeze at its first frame (~1px-tall bars) under reduced
                        motion or throttled tabs, leaving the chart unreadable. */}
                    <Bar
                      dataKey="expected_invoiced"
                      stackId="a"
                      fill="var(--chart-1)"
                      name={t("reports.expected_invoiced")}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="expected_recurring"
                      stackId="a"
                      fill="var(--chart-3)"
                      name={t("reports.expected_recurring")}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="@container pt-6">
              <Table className="[&_th]:whitespace-normal">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("reports.month")}</TableHead>
                    <TableHead className={cn("text-right", WIDE_ONLY)}>
                      {t("reports.expected_invoiced")}
                    </TableHead>
                    <TableHead className={cn("text-right", WIDE_ONLY)}>
                      {t("reports.expected_recurring")}
                    </TableHead>
                    <TableHead className="text-right">{t("reports.expected_total")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.length === 0 || data.every((r: any) => r.total === 0) ? (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center py-8 text-muted-foreground">
                        {t("reports.no_forecast_data")}
                      </TableCell>
                    </TableRow>
                  ) : (
                    data.map((r: any) => (
                      <TableRow key={r.month}>
                        <TableCell className={cn(NAME_CELL, "@md:min-w-0 @md:whitespace-nowrap")}>
                          {r.month}
                          <Folded
                            rows={[
                              [
                                t("reports.expected_invoiced"),
                                formatCurrency(r.expected_invoiced, baseCurrency),
                              ],
                              [
                                t("reports.expected_recurring"),
                                formatCurrency(r.expected_recurring, baseCurrency),
                              ],
                            ]}
                          />
                        </TableCell>
                        <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                          {formatCurrency(r.expected_invoiced, baseCurrency)}
                        </TableCell>
                        <TableCell className={cn("text-right tabular-nums", WIDE_ONLY)}>
                          {formatCurrency(r.expected_recurring, baseCurrency)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums font-medium">
                          {formatCurrency(r.total, baseCurrency)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      <ExchangeRateDialog
        open={rateOpen}
        onOpenChange={setRateOpen}
        title={t("reports.set_rate_title", { currency: rateFor })}
        description={t("reports.set_rate_hint", { currency: rateFor })}
        currency={rateFor}
        baseCurrency={baseCurrency}
        rate={1}
        onSave={async (rate) => {
          const { data: result } = await api.setMissingRates({
            currency: rateFor,
            exchange_rate: rate,
            date_from: dateFrom || undefined,
            date_to: dateTo || undefined,
          });
          toast.success(plural("reports.toast_rates_set", result.updated));
          fetchReport();
        }}
      />
    </div>
  );
}
