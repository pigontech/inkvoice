import {
  Archive,
  ArchiveRestore,
  Download,
  FileInput,
  Loader2,
  SearchX,
  Upload,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { useCan } from "@/hooks/use-can";
import { useFormatCount, usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency, formatDate } from "@/lib/utils";

type Status = "inbox" | "processed" | "archived";

interface InboxItem {
  id: string;
  document_number: string | null;
  issue_date: string | null;
  supplier_name: string | null;
  supplier_vat_id: string | null;
  total: number | null;
  currency: string | null;
  file_name: string;
  status: Status;
  customer_id: string | null;
  parse_status: "pending" | "ok" | "error";
  parse_error: string | null;
  source?: string;
  transport_id?: string | null;
  provider_message_id?: string | null;
  sender_scheme?: string | null;
  sender_id?: string | null;
  created_at: string;
}

const STATUS_TABS: { value: Status | "all"; labelKey: string }[] = [
  { value: "all", labelKey: "einvoice.tab_all" },
  { value: "inbox", labelKey: "einvoice.tab_inbox" },
  { value: "processed", labelKey: "einvoice.tab_processed" },
  { value: "archived", labelKey: "einvoice.tab_archived" },
];

export default function Einvoices() {
  const { t } = useTranslation();
  const plural = usePlural();
  const formatCount = useFormatCount();
  // The inbox is covered by the invoices permission.
  const can = useCan();
  const canEdit = can("invoices", "update");
  const [tab, setTab] = useState<Status | "all">("all");
  // Every document, whatever the tab, so every tab's number is right; null until loaded.
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [search, setSearch] = useState("");
  const [uploading, setUploading] = useState(false);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api
      .listEinvoiceInbox()
      .then((r) => setItems(r.data || []))
      .catch((err) => {
        toast.error(formatApiError(err, t));
        setItems((current) => current ?? []);
      });
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  async function upload(file: File) {
    setUploading(true);
    try {
      const r = await api.importEinvoiceFile(file);
      if (r.success) {
        toast.success(
          r.data?.duplicate ? t("einvoice.inbox_duplicate") : t("einvoice.inbox_imported"),
        );
        load();
      }
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function setStatus(item: InboxItem, status: Status) {
    try {
      await api.setEinvoiceInboxStatus(item.id, status);
      load();
    } catch (err) {
      toast.error(formatApiError(err, t));
    }
  }

  async function link(item: InboxItem) {
    const customerId = window.prompt(t("einvoice.link_prompt"));
    if (customerId === null) return;
    setLinkingId(item.id);
    try {
      await api.linkEinvoiceInbox(item.id, customerId.trim() || null);
      toast.success(t("einvoice.link_success"));
      load();
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setLinkingId(null);
    }
  }

  const query = search.trim().toLowerCase();
  const matching = (items ?? []).filter(
    (item) =>
      !query ||
      [item.document_number, item.supplier_name, item.supplier_vat_id, item.file_name].some(
        (field) => field?.toLowerCase().includes(query),
      ),
  );
  const inTab = (status: Status | "all") =>
    status === "all" ? matching : matching.filter((item) => item.status === status);
  const shown = inTab(tab);
  const statusTabs = STATUS_TABS.map((s) => ({
    value: s.value,
    label: t(s.labelKey),
    count: items ? inTab(s.value).length : undefined,
  }));
  const selectTab = (value: string) => setTab(value as Status | "all");

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("einvoice.title")}
        count={items ? plural("einvoice.document_count", items.length) : null}
      >
        <input
          ref={fileRef}
          type="file"
          accept=".xml,.pdf,application/xml,application/pdf"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
        />
        {can("invoices", "create") && (
          <PageAction
            icon={uploading ? Loader2 : Upload}
            label={t("einvoice.import")}
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
            className={uploading ? "[&_svg]:animate-spin" : undefined}
          />
        )}
      </PageHeader>

      <Tabs value={tab} onValueChange={(v) => selectTab(String(v))}>
        <OverflowTabsList
          tabs={statusTabs}
          value={tab}
          onValueChange={selectTab}
          moreLabel={t("common.more")}
        />
      </Tabs>

      <div className="table-panel">
        <ListToolbar>
          <SearchField
            placeholder={t("einvoice.search_placeholder")}
            value={search}
            onChange={setSearch}
          />
        </ListToolbar>

        {query && items && (
          <FilterChipsBar
            onClearAll={() => setSearch("")}
            summary={t("common.shown_of", {
              shown: formatCount(shown.length),
              total: plural("einvoice.document_count", items.length),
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

        {items === null ? (
          <div className="flex justify-center py-16" role="status">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            <span className="sr-only">{t("einvoice.loading")}</span>
          </div>
        ) : shown.length === 0 ? (
          query ? (
            <EmptyState
              icon={SearchX}
              title={t("einvoice.no_matches_title")}
              description={t("einvoice.no_matches_filters")}
              actionLabel={t("common.clear_all")}
              onAction={() => setSearch("")}
            />
          ) : tab !== "all" ? (
            <EmptyState
              icon={FileInput}
              title={t("einvoice.no_matches_title")}
              description={t("einvoice.no_matches_status")}
            />
          ) : (
            <EmptyState
              icon={FileInput}
              title={t("einvoice.empty_title")}
              description={t("einvoice.empty_description")}
              actionLabel={can("invoices", "create") ? t("einvoice.import") : undefined}
              onAction={can("invoices", "create") ? () => fileRef.current?.click() : undefined}
            />
          )
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("einvoice.document_number")}</TableHead>
                <TableHead>{t("einvoice.supplier")}</TableHead>
                <TableHead>{t("einvoice.issue_date")}</TableHead>
                <TableHead className="text-right">{t("einvoice.total")}</TableHead>
                <TableHead>{t("einvoice.source")}</TableHead>
                <TableHead>{t("einvoice.parse_status")}</TableHead>
                <TableHead>{t("einvoice.actions")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">
                    {item.document_number || "-"}
                    <span className="block text-xs text-muted-foreground">{item.file_name}</span>
                  </TableCell>
                  <TableCell>
                    {item.supplier_name || "-"}
                    {item.supplier_vat_id && (
                      <span className="block text-xs text-muted-foreground">
                        {item.supplier_vat_id}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>{item.issue_date ? formatDate(item.issue_date) : "-"}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {item.total != null ? formatCurrency(item.total, item.currency || "EUR") : "-"}
                  </TableCell>
                  <TableCell>
                    {item.source === "peppol" ? (
                      <Badge
                        variant="outline"
                        className="text-info"
                        title={
                          item.sender_id ? `${item.sender_scheme}:${item.sender_id}` : undefined
                        }
                      >
                        {t("einvoice.source_peppol")}
                      </Badge>
                    ) : item.source === "qonto" ? (
                      <Badge
                        variant="outline"
                        className="text-info"
                        title={
                          item.sender_id ? `${item.sender_scheme}:${item.sender_id}` : undefined
                        }
                      >
                        {t("einvoice.source_qonto")}
                      </Badge>
                    ) : (
                      <Badge variant="secondary">{t("einvoice.source_upload")}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {item.parse_status === "ok" ? (
                      <Badge variant="outline" className="text-success">
                        {t("einvoice.parsed_ok")}
                      </Badge>
                    ) : item.parse_status === "error" ? (
                      <Badge variant="destructive">{t("einvoice.parsed_error")}</Badge>
                    ) : (
                      <Badge variant="secondary">{t("einvoice.parsed_pending")}</Badge>
                    )}
                    {item.parse_error && (
                      <span
                        className="block max-w-48 truncate text-xs text-muted-foreground"
                        title={item.parse_error}
                      >
                        {item.parse_error}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <a
                        href={api.downloadEinvoiceInboxRaw(item.id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-input"
                        title={t("einvoice.download_raw")}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          title={t("einvoice.link_customer")}
                          onClick={() => link(item)}
                          disabled={linkingId === item.id}
                        >
                          <UserRound className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {!canEdit ? null : item.status === "archived" ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          title={t("einvoice.restore")}
                          onClick={() => setStatus(item, "inbox")}
                        >
                          <ArchiveRestore className="h-3.5 w-3.5" />
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          title={t("einvoice.archive")}
                          onClick={() => setStatus(item, "archived")}
                        >
                          <Archive className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {item.status === "inbox" && canEdit && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => setStatus(item, "processed")}
                        >
                          {t("einvoice.mark_processed")}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </div>
  );
}
