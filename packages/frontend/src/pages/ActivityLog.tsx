import { History } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/api/client";
import { EmptyState } from "@/components/shared/EmptyState";
import { PageHeader } from "@/components/shared/ListPage";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import {
  type ActivityEntry,
  activityActor,
  activityDetail,
  activityKind,
  activityLabel,
  activitySubject,
  activityTime,
} from "@/lib/activity";
import { formatApiError } from "@/lib/format-api-error";

const RESOURCE_COLORS: Record<string, string> = {
  invoice: "border-transparent bg-info-soft text-info",
  customer: "border-transparent bg-success-soft text-success",
  product: "border-transparent bg-done-soft text-done",
  user: "border-transparent bg-warning-soft text-warning",
  quote: "border-transparent bg-done-soft text-done",
  payment: "border-transparent bg-success-soft text-success",
  settings: "bg-muted/60 text-muted-foreground border-border/60",
};

// The kinds of record the log can be narrowed to.
const RESOURCE_TABS = [
  { value: "all", labelKey: "activity.tab_all" },
  { value: "invoice", labelKey: "activity.filter_invoices" },
  { value: "quote", labelKey: "activity.filter_quotes" },
  { value: "customer", labelKey: "activity.filter_customers" },
  { value: "product", labelKey: "activity.filter_products" },
  { value: "expense", labelKey: "activity.filter_expenses" },
  { value: "user", labelKey: "activity.filter_users" },
  { value: "settings", labelKey: "activity.filter_settings" },
];

export default function ActivityLog() {
  const { t } = useTranslation();
  const plural = usePlural();
  const navigate = useNavigate();
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [resourceFilter, setResourceFilter] = useState("all");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Another page or filter asks again before the answer is there; only the latest may land.
  const listRequest = useRef(0);
  const fetchActivity = useCallback(async () => {
    const request = ++listRequest.current;
    setLoading(true);
    setLoadError(null);
    try {
      const params: Record<string, string> = { page: String(page), limit: "50" };
      if (resourceFilter !== "all") params.resource_type = resourceFilter;
      const res = await api.listActivity(params);
      if (request !== listRequest.current) return;
      setEntries(res.data.items);
      setTotal(res.data.total);
    } catch (e) {
      if (request !== listRequest.current) return;
      setLoadError(formatApiError(e, t));
    }
    setLoading(false);
  }, [page, resourceFilter, t]);

  useEffect(() => {
    fetchActivity();
  }, [fetchActivity]);

  const totalPages = Math.ceil(total / 50);

  const handleClick = (entry: ActivityEntry) => {
    if (entry.resource_id) {
      const routes: Record<string, string> = {
        invoice: `/invoices/${entry.resource_id}`,
        customer: `/customers/${entry.resource_id}`,
        product: `/products/${entry.resource_id}`,
        quote: `/quotes/${entry.resource_id}`,
        expense: `/expenses/${entry.resource_id}`,
      };
      if (routes[entry.resource_type]) navigate(routes[entry.resource_type]);
    }
  };

  if (loadError && !loading) {
    return (
      <div className="space-y-4">
        <PageHeader title={t("activity.title")} />
        <div className="flex flex-col items-center justify-center gap-4 min-h-[40vh] px-4">
          <p className="text-muted-foreground text-center max-w-md">{loadError}</p>
          <Button type="button" onClick={() => fetchActivity()}>
            {t("common.retry")}
          </Button>
        </div>
      </div>
    );
  }

  const resourceTabs = RESOURCE_TABS.map((tab) => ({ value: tab.value, label: t(tab.labelKey) }));
  const selectResource = (value: string) => {
    setResourceFilter(value);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <PageHeader title={t("activity.title")} />

      <Tabs value={resourceFilter} onValueChange={(v) => selectResource(String(v))}>
        <OverflowTabsList
          tabs={resourceTabs}
          value={resourceFilter}
          onValueChange={selectResource}
          moreLabel={t("common.more")}
        />
      </Tabs>

      <div className="table-panel p-1.5">
        {loading ? (
          <div className="flex justify-center py-16" role="status">
            <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={History}
            title={t("activity.empty_title")}
            description={
              resourceFilter === "all"
                ? t("activity.empty_description")
                : t("activity.empty_kind_description")
            }
          />
        ) : (
          <div className="space-y-0.5">
            {entries.map((entry) => {
              const detail = activityDetail(entry, t, plural);
              return (
                <div
                  key={entry.id}
                  className="flex items-center gap-3 py-2 px-3 rounded-md hover:bg-accent/50 cursor-pointer transition-colors"
                  onClick={() => handleClick(entry)}
                >
                  <Badge
                    variant="secondary"
                    className={`text-[10px] min-w-[70px] shrink-0 justify-center ${RESOURCE_COLORS[entry.resource_type] || ""}`}
                  >
                    {activityKind(activitySubject(entry), t)}
                  </Badge>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
                    <span className="text-sm sm:flex-1 min-w-0 wrap-anywhere">
                      {activityLabel(entry, t)}
                      {detail && ` · ${detail}`}
                      <span className="text-muted-foreground"> · {activityActor(entry, t)}</span>
                    </span>
                    <span className="text-xs text-muted-foreground whitespace-nowrap">
                      {activityTime(entry.created_at)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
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
