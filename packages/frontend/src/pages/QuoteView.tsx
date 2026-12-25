import {
  Ban,
  CheckCircle,
  Copy,
  Download,
  Eye,
  FileText,
  Globe,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  ReceiptText,
  Send,
  Share2,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { DocumentFrame } from "@/components/DocumentFrame";
import { computeTotals, editablePrices } from "@/components/invoice-form/totals";
import {
  fromApiItem,
  type LineItem,
  type TaxSummaryRow,
  taxSummaryLabel,
} from "@/components/invoice-form/types";
import { DocumentText } from "@/components/invoices/DocumentText";
import { Notice } from "@/components/invoices/InvoiceNotices";
import { LinesTable } from "@/components/invoices/LinesTable";
import { SendInvoiceDialog } from "@/components/invoices/SendInvoiceDialog";
import { usePageTrail } from "@/components/layout/page-trail";
import { OptionList, type QuoteOption } from "@/components/quotes/OptionList";
import { QuoteStatusBadge } from "@/components/quotes/QuoteStatus";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CustomFieldRows } from "@/components/shared/CustomFieldValues";
import { RecordPending } from "@/components/shared/LoadFailed";
import { RecordTags } from "@/components/shared/RecordTags";
import { SentRemindersCard } from "@/components/shared/SentRemindersCard";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Separator } from "@/components/ui/separator";
import { useCan } from "@/hooks/use-can";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { usePdfDownload } from "@/hooks/use-pdf-download";
import { useReloadOnReturn } from "@/hooks/use-reload-on-return";
import { useTranslation } from "@/i18n";
import { copyText } from "@/lib/copy-text";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { PRINT_STYLE } from "@/lib/document-frame";
import { formatApiError } from "@/lib/format-api-error";
import { invoiceNumberLabel } from "@/lib/invoice-number";
import { type QuoteKind, quoteFormPath, quoteWords } from "@/lib/quote-kind";
import { pushRecentlyViewed } from "@/lib/recently-viewed";
import { formatCurrency, formatDate, formatPercent, round2 } from "@/lib/utils";

interface InstalmentRow {
  unit: "percent" | "amount";
  value: number;
  days: number;
  label: string;
}

let instalmentKey = 0;
function newInstalmentRow(partial?: Partial<InstalmentRow>): InstalmentRow & { key: number } {
  instalmentKey += 1;
  return {
    key: instalmentKey,
    unit: partial?.unit ?? "percent",
    value: partial?.value ?? 0,
    days: partial?.days ?? 0,
    label: partial?.label ?? "",
  };
}

export default function QuoteView() {
  const customFields = useCustomFields();
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  // Quotes are covered by the invoices permission.
  const mayDo = useCan();
  const [quote, setQuote] = useState<any>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const kind: QuoteKind = quote?.kind ?? "quote";
  const isProforma = kind === "proforma";
  const words = quoteWords(kind, t);
  const inTrash = !!quote?.deleted_at;
  // In the trash it can only be read.
  const can: typeof mayDo = (resource, action) => !inTrash && mayDo(resource, action);
  const [confirmAction, setConfirmAction] = useState<{
    type: string;
    title: string;
    description: string;
    /** Accepting comes before what is made of the quote: it has what the customer took. */
    next?: "convert" | "proforma";
  } | null>(null);
  // The optional lines ticked while accepting.
  const [chosen, setChosen] = useState<string[]>([]);
  const [actionLoading, setActionLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [sendDialogOpen, setSendDialogOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [convertMode, setConvertMode] = useState<"single" | "split">("single");
  const [rows, setRows] = useState<Array<InstalmentRow & { key: number }>>([
    newInstalmentRow({ value: 50 }),
    newInstalmentRow({ value: 50, days: 30 }),
  ]);
  const [converting, setConverting] = useState(false);
  const [instalments, setInstalments] = useState<any[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const printIframeRef = useRef<HTMLIFrameElement>(null);

  const fetchInstalments = useCallback(() => {
    if (quote?.converted_invoice_id) {
      api.getQuoteInstalments(id!).then((r) => setInstalments(r.data));
    }
  }, [id, quote?.converted_invoice_id]);

  // An answer that a newer read or a change of the tags has overtaken is old.
  const reads = useRef(0);
  const tagChanges = useRef(0);

  const fetchQuote = useCallback(async () => {
    reads.current += 1;
    const read = reads.current;
    const changes = tagChanges.current;
    await api.getQuote(id!).then((r) => {
      if (read !== reads.current) return;
      setQuote(r.data);
      if (changes === tagChanges.current) setTags(r.data?.tags || []);
      if (r.data?.quote_number) {
        pushRecentlyViewed({
          type: "quote",
          id: id!,
          label: r.data.quote_number,
          sublabel: r.data.customer?.name ?? undefined,
        });
      }
    });
  }, [id]);

  useEffect(() => {
    fetchQuote().catch(setLoadError);
  }, [fetchQuote]);
  useReloadOnReturn(fetchQuote, !!quote);

  useEffect(() => {
    api.listTags().then((r) => setTagSuggestions(r.data.map((tag) => tag.name)));
  }, []);

  const handleTagsChange = (next: string[]) => {
    tagChanges.current += 1;
    setTags(next);
    api.updateQuoteTags(id!, next).catch((err) => {
      toast.error(formatApiError(err, t));
      // Revert to the server's tags so the UI can't drift from what's saved.
      api.getQuote(id!).then((r) => setTags(r.data?.tags || []));
    });
  };

  useEffect(() => {
    fetchInstalments();
  }, [fetchInstalments]);

  usePageTrail(
    quote ? [{ label: t("nav.quotes"), href: "/quotes/all" }, { label: quote.quote_number }] : null,
  );

  const pdfDownload = usePdfDownload();
  const [downloading, setDownloading] = useState(false);

  if (!quote) return <RecordPending error={loadError} />;

  const executeAction = async () => {
    if (!confirmAction) return;
    setActionLoading(true);
    try {
      if (confirmAction.type === "accept") {
        await api.acceptQuote(id!, chosen);
        toast.success(t("quotes.accepted"));
        await fetchQuote();
        if (confirmAction.next === "convert") setConvertOpen(true);
        if (confirmAction.next === "proforma") await createProforma();
      } else if (confirmAction.type === "reject") {
        await api.rejectQuote(id!);
        toast.success(t("quotes.rejected"));
        fetchQuote();
      } else if (confirmAction.type === "delete") {
        await api.deleteQuote(id!);
        toast.success(words("quotes.deleted"));
        navigate("/quotes/all");
      } else if (confirmAction.type === "convert") {
        await convertSingle();
      }
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setConfirmAction(null);
    }
  };

  const convertSingle = async () => {
    const res = await api.convertQuoteToInvoice(id!);
    toast.success(words("quotes.converted"));
    setConvertOpen(false);
    navigate(`/invoices/${res.data.invoice_id}`);
  };

  const handleConvertSingle = async () => {
    setConverting(true);
    try {
      await convertSingle();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setConverting(false);
    }
  };

  const percentTotal = rows.reduce((sum, row) => {
    const pct = row.unit === "percent" ? row.value : (row.value / quote.total) * 100;
    return sum + (Number.isFinite(pct) ? pct : 0);
  }, 0);

  const splitValid = rows.length >= 2 && Math.abs(percentTotal - 100) <= 0.01;

  const handleConvertSplit = async () => {
    if (!splitValid) return;
    setConverting(true);
    try {
      const payload = rows.map((row) => ({
        value: row.value,
        unit: row.unit,
        due_offset_days: row.days,
        label: row.label.trim() || undefined,
      }));
      const res = await api.convertQuoteToInvoices(id!, payload);
      toast.success(t("quotes.converted_split", { count: String(res.data.invoices.length) }));
      setConvertOpen(false);
      fetchQuote();
      api.getQuoteInstalments(id!).then((r) => setInstalments(r.data));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setConverting(false);
    }
  };

  const applyPreset = (mode: "deposit" | "equal") => {
    if (mode === "deposit") {
      setRows([newInstalmentRow({ value: 50 }), newInstalmentRow({ value: 50, days: 30 })]);
    } else {
      setRows([
        newInstalmentRow({ value: 33.33 }),
        newInstalmentRow({ value: 33.33, days: 30 }),
        newInstalmentRow({ value: 33.34, days: 60 }),
      ]);
    }
  };

  const updateRow = (index: number, patch: Partial<InstalmentRow>) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const handleDuplicate = async () => {
    try {
      const res = await api.duplicateQuote(id!);
      toast.success(words("quotes.duplicated"));
      navigate(`/quotes/${res.data.id}`);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const createProforma = async () => {
    const res = await api.duplicateQuote(id!, "proforma");
    toast.success(t("proforma.quote_created"));
    navigate(`/quotes/${res.data.id}`);
  };

  const handleCreateProforma = async () => {
    try {
      await createProforma();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handlePublish = async () => {
    try {
      await api.publishQuote(id!);
      toast.success(words("quotes.published"));
      fetchQuote();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handlePreview = async () => {
    setPreviewOpen(true);
    setPreviewLoading(true);
    try {
      const html = await api.previewQuote(id!);
      setPreviewHtml(html);
    } catch {
      toast.error(t("quotes.failed_preview"));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handlePrint = async () => {
    try {
      // One from before may be older than the customer's answer.
      const html = (previewOpen && previewHtml) || (await api.previewQuote(id!));
      const iframe = printIframeRef.current;
      if (!iframe) return;
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) return;
      const printHtml = html.includes("</head>")
        ? html.replace("</head>", `${PRINT_STYLE}</head>`)
        : html;
      doc.open();
      doc.write(printHtml);
      doc.close();
      setTimeout(() => {
        iframe.contentWindow?.print();
      }, 300);
    } catch {
      toast.error(words("quotes.failed_print"));
    }
  };
  // With a PDF renderer the server prints the PDF; without one, print the preview.
  const handleDownload = async () => {
    setDownloading(true);
    try {
      await api.downloadPdf(`/quotes/${id}/pdf`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "PDF_RENDERER_NOT_CONFIGURED")
        await handlePrint();
      else toast.error(t("common.pdf_failed"));
    } finally {
      setDownloading(false);
    }
  };

  const copyShareLink = async () => {
    if (!quote.share_token) return;
    try {
      await copyText(`${window.location.origin}/public/quote/${quote.share_token}`);
      toast.success(t("quotes.share_link_copied"));
    } catch {
      toast.error(t("invoices.copy_failed"));
    }
  };

  const isOpen = ["draft", "sent"].includes(quote.status);
  const lines: LineItem[] = editablePrices(
    quote.items.map((item: any, i: number) => ({ ...fromApiItem(item, i), _key: item.id })),
    !!quote.prices_include_tax,
  );
  const totalWith = (ids: string[]) =>
    computeTotals(
      lines.map((line) => ({ ...line, is_selected: ids.includes(line._key) })),
      !!quote.prices_include_tax,
      quote.discount_type ?? "",
      quote.discount_value ?? 0,
    ).total;
  const options: QuoteOption[] = isOpen
    ? lines
        .filter((line) => line.is_optional)
        .map(({ _key, description, quantity, unit }) => ({
          id: _key,
          description,
          quantity,
          unit,
          adds: round2(totalWith([_key]) - totalWith([])),
        }))
    : [];

  /** With options, accepting asks which ones; `next` is what is made of the quote then. */
  const askToAccept = (next?: "convert" | "proforma") => {
    setChosen([]);
    setConfirmAction({
      type: "accept",
      title: t("quotes.accept_title"),
      description: t(
        next === "convert"
          ? "quotes.convert_options"
          : next === "proforma"
            ? "proforma.choose_options"
            : options.length > 0
              ? "quotes.accept_options"
              : "quotes.confirm_accept",
      ),
      next,
    });
  };

  const askToConvert = () => {
    if (isProforma) {
      setConfirmAction({
        type: "convert",
        title: t("quotes.convert_to_invoice"),
        description: t("proforma.convert_hint"),
      });
    } else if (options.length > 0) {
      askToAccept("convert");
    } else {
      setConvertOpen(true);
    }
  };

  const isShared = !!quote.is_published && quote.status === "draft";
  // The money for a pro forma can come before it is marked as sent.
  const canConvert =
    (["sent", "accepted"].includes(quote.status) ||
      isShared ||
      (isProforma && quote.status === "draft")) &&
    can("invoices", "create");
  const canAnswer =
    !isProforma && (quote.status === "sent" || isShared) && can("invoices", "update");
  const canCreateProforma =
    !isProforma &&
    ["draft", "sent", "accepted"].includes(quote.status) &&
    can("invoices", "create");
  const canPublishMenu =
    can("invoices", "publish") && !quote.is_published && ["draft", "sent"].includes(quote.status);
  // The quote a pro forma was made from, or the pro formas made from a quote.
  const related: { id: string; quote_number: string }[] = isProforma
    ? [quote.from_quote].filter(Boolean)
    : (quote.proformas ?? []);
  const hasMenu =
    can("invoices", "create") ||
    canPublishMenu ||
    (!!quote.is_published && !inTrash) ||
    can("invoices", "delete");

  return (
    <div className="max-w-4xl space-y-6">
      {/* Header, with the quote's tags under the title */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
            <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em] sm:truncate">
              {isProforma ? `${t("public.proforma")} ${quote.quote_number}` : quote.quote_number}
            </h1>
            <QuoteStatusBadge quote={quote} />
            <span className="text-sm text-muted-foreground truncate">{quote.customer?.name}</span>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
            {quote.status === "draft" && can("invoices", "update") && (
              <Button variant="outline" size="sm" onClick={() => navigate(quoteFormPath(kind, id))}>
                <Pencil className="h-4 w-4 mr-1" /> {t("common.edit")}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={handlePreview}>
              <Eye className="h-4 w-4 mr-1" /> {t("invoices.preview")}
            </Button>
            {pdfDownload ? (
              <Button variant="outline" size="sm" onClick={handleDownload} disabled={downloading}>
                <Download className="h-4 w-4 mr-1" /> {t("invoices.download_pdf")}
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={handlePrint}>
                {t("public.print_save_pdf")}
              </Button>
            )}

            {["draft", "sent", "accepted"].includes(quote.status) && can("invoices", "publish") && (
              <Button size="sm" variant="outline" onClick={() => setSendDialogOpen(true)}>
                <Send className="h-4 w-4 mr-1" /> {t("invoices.send")}
              </Button>
            )}

            {canConvert && (
              <Button size="sm" onClick={askToConvert}>
                <FileText className="h-4 w-4 mr-1" /> {t("quotes.convert_to_invoice")}
              </Button>
            )}
            {canAnswer && (
              <>
                <Button size="sm" variant="outline" onClick={() => askToAccept()}>
                  <CheckCircle className="h-4 w-4 mr-1" /> {t("quotes.accept")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setConfirmAction({
                      type: "reject",
                      title: t("quotes.reject_title"),
                      description: t("quotes.confirm_reject"),
                    })
                  }
                >
                  <Ban className="h-4 w-4 mr-1" /> {t("quotes.reject")}
                </Button>
              </>
            )}

            {hasMenu && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button variant="outline" size="icon-sm" aria-label={t("a11y.more_actions")} />
                  }
                >
                  <MoreHorizontal className="h-4 w-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto">
                  {can("invoices", "create") && (
                    <DropdownMenuItem onClick={handleDuplicate}>
                      <Copy className="h-4 w-4 mr-2" /> {t("invoices.duplicate")}
                    </DropdownMenuItem>
                  )}
                  {canCreateProforma && (
                    <DropdownMenuItem
                      onClick={() =>
                        options.length > 0 ? askToAccept("proforma") : handleCreateProforma()
                      }
                    >
                      <ReceiptText className="h-4 w-4 mr-2" /> {t("proforma.create_from_quote")}
                    </DropdownMenuItem>
                  )}
                  {canPublishMenu && (
                    <DropdownMenuItem onClick={handlePublish}>
                      <Globe className="h-4 w-4 mr-2" /> {t("invoices.publish")}
                    </DropdownMenuItem>
                  )}
                  {!!quote.is_published && (
                    <DropdownMenuItem onClick={copyShareLink}>
                      <Share2 className="h-4 w-4 mr-2" /> {t("invoices.copy_link")}
                    </DropdownMenuItem>
                  )}
                  {can("invoices", "delete") && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive"
                        onClick={() =>
                          setConfirmAction({
                            type: "delete",
                            title: words("quotes.delete_title"),
                            description: words("quotes.confirm_delete"),
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4 mr-2" /> {t("common.delete")}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>

        {/* Tags (editable on any status, read-only without update rights) */}
        <RecordTags
          value={tags}
          onChange={can("invoices", "update") ? handleTagsChange : undefined}
          suggestions={tagSuggestions}
        />
      </div>

      {inTrash && (
        <Notice
          icon={<Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
          className="border-border bg-muted"
        >
          {t("invoices.in_trash_since", {
            date: formatDate(toLocalIsoDate(new Date(serverTime(quote.deleted_at)))),
          })}
        </Notice>
      )}

      {!!quote.is_published && quote.share_token && !inTrash && (
        <div className="flex items-center gap-3 rounded-lg border border-success/25 bg-success-soft/50 px-3 py-2 text-sm">
          <Globe className="h-3.5 w-3.5 text-success shrink-0" />
          <span className="text-success text-[11px] font-semibold shrink-0">
            {t("invoices.share_link")}
          </span>
          <code className="flex-1 truncate text-xs font-mono text-muted-foreground select-all">
            {`${window.location.origin}/public/quote/${quote.share_token}`}
          </code>
          <Button
            variant="outline"
            size="xs"
            onClick={copyShareLink}
            aria-label={t("invoices.copy_link")}
          >
            <Copy className="h-3.5 w-3.5 mr-1" /> {t("invoices.copy_link")}
          </Button>
        </div>
      )}

      {quote.converted_invoice_id && (
        <div className="rounded-lg border border-done/25 bg-done-soft px-4 py-3 text-sm">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-done" />
            <span className="font-medium">{t("quotes.converted_to_invoice")}</span>
          </div>
          {instalments.length > 0 ? (
            <div className="mt-3 space-y-2">
              {instalments.map((inst) => (
                <div
                  key={inst.id}
                  className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
                >
                  <div className="flex flex-wrap items-center gap-x-2 min-w-0">
                    <span className="text-muted-foreground wrap-anywhere">
                      {inst.seq}
                      {inst.label ? ` · ${inst.label}` : ""}
                    </span>
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline text-left wrap-anywhere"
                      onClick={() => navigate(`/invoices/${inst.invoice_id}`)}
                    >
                      {invoiceNumberLabel(inst.invoice_number, t)}
                    </button>
                  </div>
                  <div className="ml-auto flex items-center gap-3 shrink-0">
                    <span className="tabular-nums">
                      {formatCurrency(inst.total, quote.currency)}
                    </span>
                    <StatusBadge status={inst.status}>
                      {t(`invoices.status_${inst.status}` as any)}
                    </StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <button
              type="button"
              className="font-medium text-primary hover:underline"
              onClick={() => navigate(`/invoices/${quote.converted_invoice_id}`)}
            >
              {t("public.invoice")}
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{words("quotes.quote_details")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("quotes.issue_date")}</span>
              <span>{formatDate(quote.issue_date)}</span>
            </div>
            {quote.valid_until && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("quotes.valid_until")}</span>
                <span>{formatDate(quote.valid_until)}</span>
              </div>
            )}
            {quote.service_date && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("invoices.service_date")}</span>
                <span>{formatDate(quote.service_date)}</span>
              </div>
            )}
            {quote.service_period_start && quote.service_period_end && (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">{t("invoices.service_period")}</span>
                <span className="text-right">
                  {t("invoices.service_period_range", {
                    start: formatDate(quote.service_period_start),
                    end: formatDate(quote.service_period_end),
                  })}
                </span>
              </div>
            )}
            <CustomFieldRows
              fields={customFields}
              place="document"
              values={quote.custom_fields}
              labels={quote.custom_field_labels}
            />
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("invoices.currency")}</span>
              <span>{quote.currency}</span>
            </div>
            {!!quote.prices_include_tax && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("invoices.prices_include_tax")}</span>
                <span>{t("common.yes")}</span>
              </div>
            )}
            {related.length > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">
                  {t(isProforma ? "proforma.from_quote" : "proforma.title")}
                </span>
                <span className="flex flex-wrap justify-end gap-x-3 gap-y-1">
                  {related.map((other) => (
                    <Link
                      key={other.id}
                      to={`/quotes/${other.id}`}
                      className="font-medium text-primary hover:underline"
                    >
                      {other.quote_number}
                    </Link>
                  ))}
                </span>
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("quotes.customer")}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <p className="font-medium wrap-anywhere">{quote.customer?.name}</p>
            {quote.customer?.email && (
              <p className="text-muted-foreground mt-0.5 break-all">{quote.customer.email}</p>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">
            {t(isProforma ? "invoices.line_items" : "quotes.line_items")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <LinesTable
            fields={customFields}
            lines={quote.items ?? []}
            currency={quote.currency}
            pricesIncludeTax={!!quote.prices_include_tax}
            markdown={!!quote.markdown}
            isOpen={isOpen}
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-6">
          <div className="w-full max-w-xs ml-auto space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t("quotes.subtotal")}</span>
              <span className="tabular-nums">{formatCurrency(quote.subtotal, quote.currency)}</span>
            </div>
            {quote.discount_amount !== 0 && (
              <>
                <div className="flex justify-between text-sm text-muted-foreground">
                  <span>{t("quotes.discount")}</span>
                  <span className="tabular-nums">
                    {quote.discount_amount < 0 ? "+" : "-"}
                    {formatCurrency(Math.abs(quote.discount_amount), quote.currency)}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">
                    {t("quotes.subtotal_after_discount")}
                  </span>
                  <span className="tabular-nums">
                    {formatCurrency(quote.subtotal - quote.discount_amount, quote.currency)}
                  </span>
                </div>
              </>
            )}
            {quote.tax_summary?.length > 0
              ? quote.tax_summary.map((row: TaxSummaryRow) => (
                  <div key={`${row.tax_id}-${row.rate}`} className="flex justify-between text-sm">
                    <span className="text-muted-foreground">
                      {taxSummaryLabel(row, t("quotes.tax"))}
                    </span>
                    <span className="tabular-nums">
                      {formatCurrency(row.amount, quote.currency)}
                    </span>
                  </div>
                ))
              : quote.tax_total > 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{t("quotes.tax")}</span>
                    <span className="tabular-nums">
                      {formatCurrency(quote.tax_total, quote.currency)}
                    </span>
                  </div>
                )}
            <Separator />
            <div className="flex justify-between font-semibold text-lg">
              <span>{t("common.total")}</span>
              <span className="tabular-nums">{formatCurrency(quote.total, quote.currency)}</span>
            </div>
            {quote.total_with_options !== null && (
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>{t("quotes.with_all_options")}</span>
                <span className="tabular-nums">
                  {formatCurrency(quote.total_with_options, quote.currency)}
                </span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {!isProforma && <SentRemindersCard about="quote" id={id!} />}

      {quote.notes && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("quotes.notes")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-sm whitespace-pre-line text-muted-foreground">
              <DocumentText text={quote.notes} markdown={!!quote.markdown} />
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={convertOpen} onOpenChange={setConvertOpen}>
        <DialogContent className="sm:max-w-2xl flex flex-col">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">{t("quotes.convert_title")}</h2>
            <p className="text-sm text-muted-foreground">
              {t("quotes.convert_hint")} · {formatCurrency(quote.total, quote.currency)}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant={convertMode === "single" ? "default" : "outline"}
              onClick={() => setConvertMode("single")}
            >
              {t("quotes.convert_single")}
            </Button>
            <Button
              size="sm"
              variant={convertMode === "split" ? "default" : "outline"}
              onClick={() => setConvertMode("split")}
            >
              {t("quotes.convert_split")}
            </Button>
          </div>

          {convertMode === "single" ? (
            <p className="text-sm text-muted-foreground">{t("quotes.convert_single_hint")}</p>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Button size="xs" variant="outline" onClick={() => applyPreset("deposit")}>
                  {t("quotes.preset_deposit")}
                </Button>
                <Button size="xs" variant="outline" onClick={() => applyPreset("equal")}>
                  {t("quotes.preset_equal")}
                </Button>
              </div>

              <div className="hidden md:grid grid-cols-[1.2fr_110px_1fr_1.5fr_1fr_2rem] gap-2 px-1 text-xs font-medium text-muted-foreground">
                <span>{t("quotes.instalment_value")}</span>
                <span>{t("quotes.instalment_unit")}</span>
                <span>{t("quotes.instalment_due_days")}</span>
                <span>{t("quotes.instalment_label")}</span>
                <span>{t("quotes.instalment_share")}</span>
                <span />
              </div>

              {rows.map((row, index) => {
                const pct = row.unit === "percent" ? row.value : (row.value / quote.total) * 100;
                return (
                  <div
                    key={row.key}
                    className="grid grid-cols-1 md:grid-cols-[1.2fr_110px_1fr_1.5fr_1fr_2rem] gap-2 md:items-center px-1"
                  >
                    <NumberInput
                      value={row.value}
                      onValueChange={(v) => updateRow(index, { value: v })}
                      min={0}
                      decimals={2}
                      aria-label={t("quotes.instalment_value")}
                    />
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        updateRow(index, {
                          unit: row.unit === "percent" ? "amount" : "percent",
                          value:
                            row.unit === "percent"
                              ? round2((row.value / 100) * quote.total)
                              : round2((row.value / quote.total) * 100),
                        })
                      }
                      className="justify-self-start md:justify-self-stretch"
                    >
                      {t(
                        row.unit === "percent"
                          ? "quotes.instalment_percent"
                          : "quotes.instalment_amount",
                      )}
                    </Button>
                    <NumberInput
                      value={row.days}
                      onValueChange={(v) => updateRow(index, { days: v })}
                      min={0}
                      integer
                      aria-label={t("quotes.instalment_due_days")}
                    />
                    <Input
                      value={row.label}
                      onChange={(e) => updateRow(index, { label: e.target.value })}
                      placeholder={t("quotes.instalment_label")}
                      className="h-8"
                    />
                    <span className="tabular-nums text-sm text-muted-foreground">
                      {Number.isFinite(pct) ? formatPercent(pct, 2) : "—"}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      disabled={rows.length <= 2}
                      onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
                      aria-label={t("quotes.remove_instalment")}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                );
              })}

              <Button
                variant="outline"
                size="sm"
                onClick={() => setRows((prev) => [...prev, newInstalmentRow()])}
              >
                <Plus className="h-4 w-4 mr-1" /> {t("quotes.add_instalment")}
              </Button>

              <div
                className={`text-sm font-medium ${
                  splitValid ? "text-success" : "text-destructive"
                }`}
              >
                {t("quotes.instalment_sum_label", { sum: formatPercent(percentTotal, 2) })}
                {!splitValid && ` · ${t("quotes.instalment_sum_error")}`}
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setConvertOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={converting || (convertMode === "split" && !splitValid)}
              onClick={convertMode === "single" ? handleConvertSingle : handleConvertSplit}
            >
              {converting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              {t("quotes.convert_to_invoice")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SendInvoiceDialog
        open={sendDialogOpen}
        onOpenChange={setSendDialogOpen}
        invoiceId={id!}
        customerEmail={quote.customer?.email || null}
        invoiceNumber={quote.quote_number}
        onSuccess={fetchQuote}
        type={kind}
      />

      <ConfirmDialog
        open={!!confirmAction}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null);
        }}
        title={confirmAction?.title || ""}
        description={confirmAction?.description || ""}
        confirmLabel={
          {
            delete: t("common.delete"),
            reject: t("quotes.reject"),
            accept: t("quotes.accept"),
            convert: t("quotes.convert_to_invoice"),
          }[confirmAction?.type ?? ""] ?? t("common.confirm")
        }
        variant={
          confirmAction?.type === "delete" || confirmAction?.type === "reject"
            ? "destructive"
            : "default"
        }
        onConfirm={executeAction}
        loading={actionLoading}
      >
        {confirmAction?.type === "accept" && options.length > 0 && (
          <div className="space-y-3">
            <OptionList
              options={options}
              chosen={chosen}
              onChange={setChosen}
              currency={quote.currency}
              markdown={!!quote.markdown}
              disabled={actionLoading}
            />
            <div className="flex justify-between px-3 font-semibold sm:px-4">
              <span>{t("common.total")}</span>
              <span className="tabular-nums" aria-live="polite">
                {formatCurrency(totalWith(chosen), quote.currency)}
              </span>
            </div>
          </div>
        )}
      </ConfirmDialog>

      {/* Preview Dialog */}
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="sm:max-w-4xl h-[80vh]">
          {previewLoading ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <DocumentFrame
              html={previewHtml.replace("</head>", "<style>body{padding:40px}</style></head>")}
              className="w-full h-full border-0 rounded"
              title={t("invoices.preview")}
            />
          )}
        </DialogContent>
      </Dialog>

      <iframe
        ref={printIframeRef}
        // The written document runs no scripts; Print still works.
        sandbox="allow-same-origin allow-modals"
        style={{
          position: "fixed",
          left: "-9999px",
          top: 0,
          width: "210mm",
          height: "297mm",
          border: "none",
        }}
        title={t("invoices.print")}
      />
    </div>
  );
}
