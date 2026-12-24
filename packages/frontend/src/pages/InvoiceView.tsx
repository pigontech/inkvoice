import {
  Ban,
  Braces,
  CheckCircle,
  CircleMinus,
  ClipboardList,
  Clock,
  Copy,
  Download,
  Eye,
  FileText,
  Globe,
  Layers,
  Loader2,
  MessageCircleWarning,
  MoreHorizontal,
  Pencil,
  Printer,
  ReceiptText,
  Send,
  Share2,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { DocumentFrame } from "@/components/DocumentFrame";
import { type TaxSummaryRow, taxSummaryLabel } from "@/components/invoice-form/types";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { ConsolidateInvoiceDialog } from "@/components/invoices/ConsolidateInvoiceDialog";
import { CreditNoteDialog } from "@/components/invoices/CreditNoteDialog";
import { DisputeDialog } from "@/components/invoices/DisputeDialog";
import { DocumentText } from "@/components/invoices/DocumentText";
import { EinvoicePanel } from "@/components/invoices/EinvoicePanel";
import { InvoiceFilesCard } from "@/components/invoices/InvoiceFilesCard";
import { InvoiceMessagesCard } from "@/components/invoices/InvoiceMessagesCard";
import { InvoiceNotices, Notice } from "@/components/invoices/InvoiceNotices";
import { useInvoiceNumberLabel } from "@/components/invoices/InvoiceNumber";
import { DisputedBadge, invoiceStatusKey } from "@/components/invoices/InvoiceStatus";
import { LinesTable } from "@/components/invoices/LinesTable";
import { PaymentHistory } from "@/components/invoices/PaymentHistory";
import { RecordPaymentDialog } from "@/components/invoices/RecordPaymentDialog";
import { CardFeeRefund, RefundDialog } from "@/components/invoices/RefundDialog";
import { SendInvoiceDialog } from "@/components/invoices/SendInvoiceDialog";
import { TransmissionPanel } from "@/components/invoices/TransmissionPanel";
import { WriteOffDialog } from "@/components/invoices/WriteOffDialog";
import { usePageTrail } from "@/components/layout/page-trail";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { CustomFieldRows } from "@/components/shared/CustomFieldValues";
import { ExchangeRateDialog } from "@/components/shared/ExchangeRateDialog";
import { paymentTermsLabel } from "@/components/shared/PaymentTermsPicker";
import { RecordTags } from "@/components/shared/RecordTags";
import { SentRemindersCard } from "@/components/shared/SentRemindersCard";
import { StatusBadge } from "@/components/shared/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { useCan } from "@/hooks/use-can";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { useCustomFields } from "@/hooks/use-custom-fields";
import { usePdfDownload } from "@/hooks/use-pdf-download";
import { usePlural } from "@/hooks/use-plural";
import { useReloadOnReturn } from "@/hooks/use-reload-on-return";
import { useTranslation } from "@/i18n";
import { isInvoiceFormEditable } from "@/lib/constants";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { PRINT_STYLE } from "@/lib/document-frame";
import { formatApiError } from "@/lib/format-api-error";
import { isDraftNumber } from "@/lib/invoice-number";
import { toastPayment } from "@/lib/payment-confirmation";
import type { DiscountOffer } from "@/lib/portal-payment";
import { pushRecentlyViewed } from "@/lib/recently-viewed";
import { cn, formatCurrency, formatDate, formatNumber } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  onBack: () => void;
}

export default function InvoiceView({ onBack }: Props) {
  const customFields = useCustomFields();
  const { t } = useTranslation();
  const plural = usePlural();
  const numberLabel = useInvoiceNumberLabel();
  const einvoiceEnabled = useSettingsStore((s) => s.settings.einvoice_enabled === "true");
  const peppolEnabled = useSettingsStore((s) => s.settings.peppol_enabled === "true");
  const franceEnabled = useSettingsStore((s) => s.settings.france_enabled === "true");
  const baseCurrency = useSettingsStore(
    (s) => s.settings.base_currency || s.settings.currency || "USD",
  );
  const mayDo = useCan();
  const { id } = useParams();
  const navigate = useNavigate();
  const [invoice, setInvoice] = useState<any>(null);
  // In the trash an invoice can only be read, restored and deleted for good.
  const inTrash = !!invoice?.deleted_at;
  const can: typeof mayDo = (resource, action) => !inTrash && mayDo(resource, action);
  const [confirmAction, setConfirmAction] = useState<{
    type: string;
    title: string;
    description: string;
  } | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [creditNotes, setCreditNotes] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const confirmation = useConfirmationChoice(invoice?.recipients);
  const [sendDialogOpen, setSendDialogOpen] = useState(false);
  const [consolidateOpen, setConsolidateOpen] = useState(false);
  // How many drafts (up to two) the customer has, so Consolidate can say
  // up front that it needs two; null while unknown.
  const [customerDrafts, setCustomerDrafts] = useState<number | null>(null);
  const [creditNoteOpen, setCreditNoteOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [writeOffOpen, setWriteOffOpen] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const printIframeRef = useRef<HTMLIFrameElement>(null);

  // An answer that a newer read or a change of the tags has overtaken is old.
  const reads = useRef(0);
  const tagChanges = useRef(0);

  const fetchInvoice = useCallback(async () => {
    reads.current += 1;
    const read = reads.current;
    const changes = tagChanges.current;
    const r = await api.getInvoice(id!);
    if (read !== reads.current) return;
    setInvoice(r.data);
    if (changes === tagChanges.current) setTags(r.data.tags || []);
    if (r.data.invoice_number) {
      pushRecentlyViewed({
        type: "invoice",
        id: id!,
        label: r.data.invoice_number,
        sublabel: r.data.customer?.name ?? undefined,
      });
    }
    // Moving here from the invoice keeps the page mounted: drop its list.
    if (r.data.type === "credit_note") setCreditNotes([]);
    await Promise.all([
      r.data.type !== "credit_note" &&
        api.listCreditNotes(id!).then((cn) => setCreditNotes(cn.data)),
      api.listPayments(id!).then((p) => setPayments(p.data)),
    ]);
  }, [id]);

  useEffect(() => {
    fetchInvoice();
  }, [fetchInvoice]);
  useReloadOnReturn(fetchInvoice, !!invoice);

  useEffect(() => {
    api.listTags().then((r) => setTagSuggestions(r.data.map((t) => t.name)));
  }, []);

  // A credit note follows its invoice.
  const canChangeRate = can("invoices", "update") && !invoice?.reference_invoice_id;

  const canConsolidate =
    invoice?.status === "draft" && invoice.type === "invoice" && can("invoices", "create");
  const draftCustomerId = canConsolidate ? (invoice.customer?.id as string | undefined) : undefined;
  useEffect(() => {
    setCustomerDrafts(null);
    if (!draftCustomerId) return;
    let stale = false;
    api
      .listInvoices({ status: "draft", type: "invoice", customer_id: draftCustomerId, limit: "2" })
      .then((r) => {
        if (!stale) setCustomerDrafts(((r.data as any).items || []).length);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [draftCustomerId, invoice?.id]);
  const consolidateBlocked = customerDrafts !== null && customerDrafts < 2;

  const handleTagsChange = (next: string[]) => {
    tagChanges.current += 1;
    setTags(next);
    api.updateInvoiceTags(id!, next).catch((err) => {
      toast.error(formatApiError(err, t));
      // Revert to the server's tags so the UI can't drift from what's saved.
      api.getInvoice(id!).then((r) => setTags(r.data.tags || []));
    });
  };

  usePageTrail(
    invoice
      ? [
          { label: t("nav.invoices"), href: "/invoices" },
          {
            label: numberLabel(invoice.invoice_number),
          },
        ]
      : null,
  );

  const pdfDownload = usePdfDownload();
  const [downloading, setDownloading] = useState(false);

  if (!invoice) {
    return (
      <output className="flex justify-center py-12">
        <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </output>
    );
  }

  // Payments, a discount or credit notes took something off the total.
  const showBalance =
    invoice.type !== "credit_note" &&
    !["draft", "voided"].includes(invoice.status) &&
    invoice.open_amount !== invoice.total;
  const isOpen = ["sent", "partially_paid", "overdue"].includes(invoice.status);
  const offer: DiscountOffer | null = invoice.discount_offer;

  // The texts that name the document, in the words of a credit note where it is one.
  const words = (key: string) =>
    t(invoice.type === "credit_note" ? `invoices.on_credit_note.${key}` : `invoices.${key}`);

  const executeAction = async () => {
    if (!confirmAction) return;
    setActionLoading(true);
    try {
      if (confirmAction.type === "mark-sent") {
        // It has its real number from here on.
        const { data: sent } = await api.markSent(id!);
        toast.success(t("invoices.toast_marked_sent", { number: sent.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "publish") {
        await api.publishInvoice(id!);
        toast.success(t("invoices.toast_published", { number: invoice.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "unpublish") {
        await api.unpublishInvoice(id!);
        toast.success(t("invoices.toast_unpublished", { number: invoice.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "void") {
        await api.voidInvoice(id!);
        toast.success(t("invoices.toast_voided", { number: invoice.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "undo-write-off") {
        await api.undoWriteOff(id!);
        toast.success(t("invoices.toast_write_off_undone", { number: invoice.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "undo-refund") {
        await api.undoRefund(id!);
        toast.success(t("invoices.toast_refund_undone", { number: invoice.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "remove-dispute") {
        await api.endDispute(id!);
        toast.success(t("invoices.toast_dispute_removed", { number: invoice.invoice_number }));
        fetchInvoice();
      } else if (confirmAction.type === "mark-paid") {
        const res = await api.markPaid(id!, confirmation.value);
        toastPayment(
          t("invoices.toast_marked_paid", { number: invoice.invoice_number }),
          res.confirmation,
          t,
        );
        fetchInvoice();
      } else if (confirmAction.type === "mark-complete") {
        await api.markComplete(id!);
        toast.success(words("invoice_completed"));
        fetchInvoice();
      } else if (confirmAction.type === "delete") {
        await api.deleteInvoice(id!);
        toast.success(
          t("invoices.toast_moved_to_trash", { number: numberLabel(invoice.invoice_number) }),
        );
        onBack();
      }
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setActionLoading(false);
      setConfirmAction(null);
    }
  };

  const handleMarkPaid = () => {
    confirmation.reset();
    setConfirmAction({
      type: "mark-paid",
      title: words("mark_paid"),
      description: words("confirm_mark_paid"),
    });
  };

  const handleUndoWriteOff = () => {
    setConfirmAction({
      type: "undo-write-off",
      title: t("write_off.confirm_undo_title"),
      description: t("write_off.confirm_undo"),
    });
  };

  const canUndoRefund =
    ["paid", "complete"].includes(invoice.status) &&
    invoice.refunded_amount > 0 &&
    can("invoices", "update");
  const handleUndoRefund = () => {
    setConfirmAction({
      type: "undo-refund",
      title: t("refund.confirm_undo_title"),
      description: t("refund.confirm_undo"),
    });
  };

  const handleRemoveDispute = () => {
    setConfirmAction({
      type: "remove-dispute",
      title: t("dispute.confirm_remove_title"),
      description: t("dispute.confirm_remove"),
    });
  };

  const handleMarkComplete = () => {
    setConfirmAction({
      type: "mark-complete",
      title: t("invoices.mark_complete"),
      description: words("confirm_mark_complete"),
    });
  };

  const handleDuplicate = async () => {
    try {
      const res = await api.duplicateInvoice(id!);
      toast.success(
        t("invoices.toast_duplicated", { number: numberLabel(invoice.invoice_number) }),
      );
      navigate(`/invoices/${res.data.id}`);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleDuplicateAsQuote = async () => {
    try {
      const res = await api.duplicateInvoiceAsQuote(id!);
      toast.success(t("invoices.duplicated_as_quote"));
      navigate(`/quotes/${res.data.id}`);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handleCreditNoteCreated = (creditNote: { id: string; invoice_number: string }) => {
    setCreditNoteOpen(false);
    toast.success(
      t("invoices.credit_note_created", { number: numberLabel(creditNote.invoice_number) }),
    );
    navigate(`/invoices/${creditNote.id}`);
  };

  const handleConsolidated = (invoiceId: string) => {
    navigate(`/invoices/${invoiceId}`);
  };

  const handleRestore = async () => {
    try {
      await api.restoreInvoice(id!);
      toast.success(plural("invoices.batch_done.restore", 1));
      fetchInvoice();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const handlePublish = async () => {
    try {
      await api.publishInvoice(id!);
      toast.success(t("invoices.toast_published", { number: invoice.invoice_number }));
      fetchInvoice();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const copyShareLink = () => {
    if (invoice.share_token) {
      navigator.clipboard.writeText(
        `${window.location.origin}/public/invoice/${invoice.share_token}`,
      );
      toast.success(t("invoices.link_copied"));
    }
  };

  const handlePreview = async () => {
    setPreviewOpen(true);
    setPreviewLoading(true);
    try {
      const html = await api.previewInvoice(id!);
      setPreviewHtml(html);
    } catch (_err: any) {
      toast.error(t("invoices.failed_preview"));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handlePrint = async () => {
    try {
      // One from before may be older than the last payment.
      const html = (previewOpen && previewHtml) || (await api.previewInvoice(id!));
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
      // Wait for content to render before printing
      setTimeout(() => {
        iframe.contentWindow?.print();
      }, 300);
    } catch (_err: any) {
      toast.error(words("failed_print"));
    }
  };

  // With a PDF renderer the server prints the PDF; without one, print the preview.
  const handleDownload = async () => {
    setDownloading(true);
    try {
      await api.downloadPdf(`/invoices/${id}/pdf`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "PDF_RENDERER_NOT_CONFIGURED")
        await handlePrint();
      else toast.error(t("common.pdf_failed"));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-6">
      {/* Header, with the invoice's tags under the title */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
            <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em] truncate">
              {isDraftNumber(invoice.invoice_number) ? (
                <span className="text-muted-foreground">{numberLabel(invoice.invoice_number)}</span>
              ) : (
                invoice.invoice_number
              )}
            </h1>
            <StatusBadge status={invoice.status}>{t(invoiceStatusKey(invoice))}</StatusBadge>
            <DisputedBadge since={invoice.disputed_at} />
            {invoice.first_viewed_at && (
              <Badge
                variant="secondary"
                className="border-transparent bg-success-soft text-success"
                title={t("invoices.viewed_on", {
                  date: formatDate(invoice.last_viewed_at || invoice.first_viewed_at),
                })}
              >
                <Eye className="h-3 w-3 mr-1" />
                {t("invoices.viewed")}
              </Badge>
            )}
            {invoice.payment_processing && invoice.status !== "paid" && (
              <Badge
                variant="secondary"
                title={t("invoices.payment_processing_hint", {
                  date: formatDate(invoice.payment_processing.since),
                })}
              >
                <Clock className="h-3 w-3 mr-1" />
                {t("invoices.payment_processing")}
              </Badge>
            )}
            <span className="text-sm text-muted-foreground truncate">{invoice.customer?.name}</span>
          </div>

          {!inTrash && (
            <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
              {isInvoiceFormEditable(invoice) && can("invoices", "update") && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(`/invoices/${id}/edit`)}
                >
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
                  <Printer className="h-4 w-4 mr-1" /> {t("invoices.print")}
                </Button>
              )}

              {invoice.status === "draft" && can("invoices", "update") && (
                <Button
                  size="sm"
                  onClick={() =>
                    setConfirmAction({
                      type: "mark-sent",
                      title: t("invoices.mark_sent"),
                      description: [
                        words("confirm_mark_sent"),
                        invoice.missing_fields?.length > 0 &&
                          t("custom_fields.missing", {
                            fields: invoice.missing_fields.join(", "),
                          }),
                      ]
                        .filter(Boolean)
                        .join(" "),
                    })
                  }
                >
                  <Send className="h-4 w-4 mr-1" /> {t("invoices.mark_sent")}
                </Button>
              )}
              {["draft", "sent"].includes(invoice.status) && can("invoices", "publish") && (
                <Button size="sm" variant="outline" onClick={() => setSendDialogOpen(true)}>
                  <Send className="h-4 w-4 mr-1" /> {t("invoices.send")}
                </Button>
              )}
              {/* A bad debt can still be paid late. */}
              {(isOpen || invoice.status === "written_off") &&
                invoice.open_amount > 0 &&
                can("invoices", "update") && (
                  <Button size="sm" variant="outline" onClick={() => setPaymentDialogOpen(true)}>
                    {t("invoices.record_payment")}
                  </Button>
                )}
              {isOpen &&
                can("invoices", "update") &&
                // A credit note with something to pay back asks when that went back.
                (invoice.refundable_amount > 0 ? (
                  <Button size="sm" onClick={() => setRefundOpen(true)}>
                    <CheckCircle className="h-4 w-4 mr-1" /> {t("refund.mark")}
                  </Button>
                ) : (
                  <Button size="sm" onClick={handleMarkPaid}>
                    <CheckCircle className="h-4 w-4 mr-1" /> {words("mark_paid")}
                  </Button>
                ))}
              {invoice.status === "paid" && can("invoices", "update") && (
                <Button size="sm" variant="outline" onClick={handleMarkComplete}>
                  <CheckCircle className="h-4 w-4 mr-1" /> {t("invoices.mark_complete")}
                </Button>
              )}

              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="outline"
                      size="icon-sm"
                      aria-label={t("invoices.more_actions")}
                    />
                  }
                >
                  <MoreHorizontal className="h-4 w-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto">
                  {canConsolidate && (
                    <DropdownMenuItem
                      disabled={consolidateBlocked}
                      onClick={() => setConsolidateOpen(true)}
                      // Dim the action, not the note that says why it is off.
                      className="items-start data-disabled:opacity-100"
                    >
                      <Layers
                        className={cn("mt-0.5 h-4 w-4 mr-2", consolidateBlocked && "opacity-50")}
                      />
                      <span className="flex flex-col">
                        <span className={cn(consolidateBlocked && "opacity-50")}>
                          {t("invoices.consolidate")}
                        </span>
                        {consolidateBlocked && (
                          <span className="text-xs text-muted-foreground">
                            {t("invoices.consolidate_needs_two")}
                          </span>
                        )}
                      </span>
                    </DropdownMenuItem>
                  )}
                  {/* Sent before: the customer asks for it again, or lost it. Or paid first,
                      on a pro forma invoice, and this is the invoice for it. */}
                  {["partially_paid", "overdue", "paid"].includes(invoice.status) &&
                    invoice.type !== "credit_note" &&
                    can("invoices", "publish") && (
                      <DropdownMenuItem onClick={() => setSendDialogOpen(true)}>
                        <Send className="h-4 w-4 mr-2" /> {t("invoices.send")}
                      </DropdownMenuItem>
                    )}
                  {invoice.type !== "credit_note" && can("invoices", "create") && (
                    <DropdownMenuItem onClick={handleDuplicate}>
                      <Copy className="h-4 w-4 mr-2" /> {t("invoices.duplicate")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(JSON.stringify(invoice, null, 2));
                        toast.success(t("invoices.copied_json"));
                      } catch {
                        toast.error(t("invoices.copy_failed"));
                      }
                    }}
                  >
                    <Braces className="h-4 w-4 mr-2" /> {t("invoices.copy_as_json")}
                  </DropdownMenuItem>
                  {invoice.type !== "credit_note" && can("invoices", "create") && (
                    <DropdownMenuItem onClick={handleDuplicateAsQuote}>
                      <ClipboardList className="h-4 w-4 mr-2" /> {t("invoices.duplicate_as_quote")}
                    </DropdownMenuItem>
                  )}
                  {["sent", "partially_paid", "paid", "overdue", "complete"].includes(
                    invoice.status,
                  ) &&
                    invoice.type !== "credit_note" &&
                    can("invoices", "create") && (
                      <DropdownMenuItem onClick={() => setCreditNoteOpen(true)}>
                        <ReceiptText className="h-4 w-4 mr-2" /> {t("invoices.create_credit_note")}
                      </DropdownMenuItem>
                    )}
                  {isOpen &&
                    invoice.type !== "credit_note" &&
                    invoice.open_amount > 0 &&
                    can("invoices", "void") && (
                      <DropdownMenuItem onClick={() => setWriteOffOpen(true)}>
                        <CircleMinus className="h-4 w-4 mr-2" /> {t("invoices.write_off")}
                      </DropdownMenuItem>
                    )}
                  {isOpen &&
                    invoice.type !== "credit_note" &&
                    invoice.open_amount > 0 &&
                    !invoice.disputed_at &&
                    can("invoices", "update") && (
                      <DropdownMenuItem onClick={() => setDisputeOpen(true)}>
                        <MessageCircleWarning className="h-4 w-4 mr-2" />{" "}
                        {t("invoices.mark_disputed")}
                      </DropdownMenuItem>
                    )}
                  {invoice.disputed_at && can("invoices", "update") && (
                    <DropdownMenuItem onClick={handleRemoveDispute}>
                      <MessageCircleWarning className="h-4 w-4 mr-2" />{" "}
                      {t("invoices.remove_dispute")}
                    </DropdownMenuItem>
                  )}
                  {canUndoRefund && (
                    <DropdownMenuItem onClick={handleUndoRefund}>
                      <Undo2 className="h-4 w-4 mr-2" /> {t("invoices.undo_refund")}
                    </DropdownMenuItem>
                  )}
                  {invoice.status === "sent" && can("invoices", "void") && (
                    <DropdownMenuItem
                      onClick={() =>
                        setConfirmAction({
                          type: "void",
                          title: words("void_invoice"),
                          description: words("confirm_void"),
                        })
                      }
                    >
                      <Ban className="h-4 w-4 mr-2" /> {t("invoices.void")}
                    </DropdownMenuItem>
                  )}
                  {[
                    "sent",
                    "partially_paid",
                    "paid",
                    "overdue",
                    "complete",
                    "written_off",
                  ].includes(invoice.status) &&
                    !invoice.is_published &&
                    can("invoices", "publish") && (
                      <DropdownMenuItem onClick={handlePublish}>
                        <Globe className="h-4 w-4 mr-2" /> {t("invoices.publish")}
                      </DropdownMenuItem>
                    )}
                  {!!invoice.is_published && (
                    <>
                      {can("invoices", "publish") && (
                        <DropdownMenuItem
                          onClick={() =>
                            setConfirmAction({
                              type: "unpublish",
                              title: t("invoices.unpublish"),
                              description: words("confirm_unpublish"),
                            })
                          }
                        >
                          <Globe className="h-4 w-4 mr-2" /> {t("invoices.unpublish")}
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onClick={copyShareLink}>
                        <Share2 className="h-4 w-4 mr-2" /> {t("invoices.copy_link")}
                      </DropdownMenuItem>
                    </>
                  )}
                  {can("invoices", "delete") && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() =>
                          setConfirmAction({
                            type: "delete",
                            title: words("delete_invoice"),
                            description: words("confirm_delete_invoice"),
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4 mr-2" /> {t("common.delete")}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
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
          action={
            mayDo("invoices", "delete")
              ? { label: t("invoices.restore"), onClick: handleRestore }
              : undefined
          }
        >
          {t("invoices.in_trash_since", {
            date: formatDate(toLocalIsoDate(new Date(serverTime(invoice.deleted_at)))),
          })}
        </Notice>
      )}

      {invoice.merged_into && (
        <Notice
          icon={<Layers className="mt-0.5 h-4 w-4 shrink-0 text-info" />}
          className="border-info/25 bg-info-soft"
        >
          {t("invoices.merged_into")}:{" "}
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => navigate(`/invoices/${invoice.merged_into.id}`)}
          >
            {numberLabel(invoice.merged_into.invoice_number)}
          </button>
        </Notice>
      )}

      <InvoiceNotices
        invoice={invoice}
        onUndoWriteOff={
          invoice.status !== "complete" && can("invoices", "void") ? handleUndoWriteOff : undefined
        }
        onRemoveDispute={can("invoices", "update") ? handleRemoveDispute : undefined}
        onUndoRefund={canUndoRefund ? handleUndoRefund : undefined}
      />

      {/* Public share link panel */}
      {!!invoice.is_published && invoice.share_token && !inTrash && (
        <div className="flex items-center gap-3 rounded-lg border border-success/25 bg-success-soft/50 px-3 py-2 text-sm">
          <Globe className="h-3.5 w-3.5 text-success shrink-0" />
          <span className="text-success text-[11px] font-semibold shrink-0">
            {t("invoices.share_link")}
          </span>
          <code className="flex-1 truncate text-xs font-mono text-muted-foreground select-all">
            {`${window.location.origin}/public/invoice/${invoice.share_token}`}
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

      {/* Credit Note Banner */}
      {invoice.type === "credit_note" && (
        <div className="flex items-center gap-2 rounded-lg border border-warning/25 bg-warning-soft px-4 py-3 text-sm">
          <ReceiptText className="h-4 w-4 shrink-0 text-warning" />
          <div>
            {invoice.reference_invoice_number ? (
              <>
                {t("invoices.credit_note_for")}{" "}
                <button
                  className="font-medium text-primary hover:underline"
                  onClick={() => navigate(`/invoices/${invoice.reference_invoice_id}`)}
                >
                  {invoice.reference_invoice_number}
                </button>
              </>
            ) : (
              t("invoices.credit_note_without_invoice")
            )}
            <CardFeeRefund refund={invoice.card_fee_refund} currency={invoice.currency} />
          </div>
        </div>
      )}

      {/* Consolidated invoice banner */}
      {invoice.consolidation && invoice.consolidation.sources.length > 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-info/25 bg-info-soft px-4 py-3 text-sm">
          <Layers className="h-4 w-4 text-info shrink-0" />
          <span className="text-muted-foreground">{t("invoices.consolidated_from")}:</span>
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {invoice.consolidation.sources.map((s: any) => (
              <button
                key={s.id}
                className="font-medium text-primary hover:underline"
                onClick={() => navigate(`/invoices/${s.id}`)}
              >
                {isDraftNumber(s.invoice_number)
                  ? t("invoices.draft_of", { date: formatDate(s.issue_date) })
                  : s.invoice_number}{" "}
                ({formatCurrency(s.total, invoice.currency)})
              </button>
            ))}
          </span>
        </div>
      )}

      {/* Invoice Details */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{words("invoice_details")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("invoices.issue_date")}</span>
              <span>{formatDate(invoice.issue_date)}</span>
            </div>
            {invoice.due_date && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("invoices.due_date")}</span>
                <span>{formatDate(invoice.due_date)}</span>
              </div>
            )}
            {invoice.service_date && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("invoices.service_date")}</span>
                <span>{formatDate(invoice.service_date)}</span>
              </div>
            )}
            {invoice.service_period_start && invoice.service_period_end && (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">{t("invoices.service_period")}</span>
                <span className="text-right">
                  {t("invoices.service_period_range", {
                    start: formatDate(invoice.service_period_start),
                    end: formatDate(invoice.service_period_end),
                  })}
                </span>
              </div>
            )}
            <CustomFieldRows
              fields={customFields}
              place="document"
              values={invoice.custom_fields}
              labels={invoice.custom_field_labels}
            />
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("invoices.currency")}</span>
              <span>{invoice.currency}</span>
            </div>
            {invoice.currency.toUpperCase() !== baseCurrency.toUpperCase() && (
              <div className="flex justify-between gap-4">
                <span className="text-muted-foreground">{t("invoices.exchange_rate")}</span>
                <span className="flex flex-wrap justify-end gap-x-3">
                  <span
                    className={cn("tabular-nums", invoice.exchange_rate === 1 && "text-warning")}
                  >
                    1 {invoice.currency} ={" "}
                    {formatNumber(invoice.exchange_rate, { maximumFractionDigits: 6 })}{" "}
                    {baseCurrency}
                  </span>
                  {canChangeRate && (
                    <button
                      type="button"
                      className="font-medium text-primary hover:underline"
                      onClick={() => setRateOpen(true)}
                    >
                      {t("invoices.change_rate")}
                    </button>
                  )}
                </span>
              </div>
            )}
            {invoice.payment_terms && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">{t("invoices.payment_terms")}</span>
                <div>
                  <DocumentText
                    text={paymentTermsLabel(invoice.payment_terms, t)}
                    markdown={!!invoice.markdown}
                  />
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("invoices.customer")}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <p className="font-medium">{invoice.customer?.name}</p>
            {invoice.recipients?.map((address: string) => (
              <p key={address} className="text-muted-foreground mt-0.5 break-all">
                {address}
              </p>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Line Items */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{words("line_items")}</CardTitle>
        </CardHeader>
        <CardContent>
          <LinesTable
            fields={customFields}
            lines={invoice.items ?? []}
            currency={invoice.currency}
            pricesIncludeTax={!!invoice.prices_include_tax}
            markdown={!!invoice.markdown}
          />
        </CardContent>
      </Card>

      {/* Totals */}
      <Card>
        <CardContent className="pt-6">
          <div className="w-full max-w-xs ml-auto space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">{t("invoices.subtotal")}</span>
              <span className="tabular-nums">
                {formatCurrency(invoice.subtotal, invoice.currency)}
              </span>
            </div>
            {invoice.discount_amount !== 0 && (
              <>
                <div className="flex justify-between text-sm text-muted-foreground">
                  <span>{t("invoices.discount")}</span>
                  <span className="tabular-nums">
                    {invoice.discount_amount < 0 ? "+" : "-"}
                    {formatCurrency(Math.abs(invoice.discount_amount), invoice.currency)}
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">
                    {t("invoices.subtotal_after_discount")}
                  </span>
                  <span className="tabular-nums">
                    {formatCurrency(invoice.subtotal - invoice.discount_amount, invoice.currency)}
                  </span>
                </div>
              </>
            )}
            {invoice.tax_summary?.length > 0
              ? invoice.tax_summary.map((row: TaxSummaryRow) => (
                  <div key={`${row.tax_id}-${row.rate}`} className="flex justify-between text-sm">
                    <span className="text-muted-foreground">
                      {taxSummaryLabel(row, t("invoices.tax"))}
                    </span>
                    <span className="tabular-nums">
                      {formatCurrency(row.amount, invoice.currency)}
                    </span>
                  </div>
                ))
              : invoice.tax_total !== 0 && (
                  <div className="flex justify-between text-sm">
                    <span className="text-muted-foreground">{t("invoices.tax")}</span>
                    <span className="tabular-nums">
                      {formatCurrency(invoice.tax_total, invoice.currency)}
                    </span>
                  </div>
                )}
            <Separator />
            <div className="flex justify-between font-semibold text-lg">
              <span>{t("common.total")}</span>
              <span className="tabular-nums">
                {formatCurrency(invoice.total, invoice.currency)}
              </span>
            </div>
            {showBalance && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">{t("invoices.balance_due")}</span>
                <span className="tabular-nums">
                  {formatCurrency(invoice.open_amount, invoice.currency)}
                </span>
              </div>
            )}
            {offer && (
              <div className="text-sm">
                <p className="text-muted-foreground">{t("invoices.cash_discount")}</p>
                <p className="tabular-nums">
                  {t("invoices.discount_offer", {
                    reduced: formatCurrency(offer.reduced_amount, invoice.currency),
                    full: formatCurrency(offer.full_amount, invoice.currency),
                    date: formatDate(offer.until),
                  })}
                </p>
                {showBalance && offer.running && offer.to_pay < invoice.open_amount && (
                  <p className="tabular-nums">
                    {t("record_payment.balance_due", {
                      amount: t("public.early_payment", {
                        reduced: formatCurrency(offer.to_pay, invoice.currency),
                        date: formatDate(offer.until),
                        full: formatCurrency(invoice.open_amount, invoice.currency),
                      }),
                    })}
                  </p>
                )}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <InvoiceFilesCard
        key={id}
        invoiceId={id!}
        canEdit={can("invoices", "update")}
        titleClassName="text-sm"
      />

      {/* Payment History */}
      <PaymentHistory
        invoiceId={id!}
        payments={payments}
        total={invoice.total}
        amountPaid={invoice.amount_paid || 0}
        openAmount={invoice.open_amount}
        currency={invoice.currency}
        recipients={invoice.recipients}
        readOnly={inTrash}
        onChanged={fetchInvoice}
      />

      <SentRemindersCard about="invoice" id={id!} />

      <InvoiceMessagesCard
        key={`messages-${id}`}
        invoiceId={id!}
        canWrite={can("invoices", "update")}
      />

      {/* E-invoice (XRechnung / ZUGFeRD) */}
      {einvoiceEnabled && !inTrash && (
        <EinvoicePanel
          invoiceId={id!}
          customerId={invoice.customer_id}
          draft={invoice.status === "draft"}
        />
      )}

      {/* E-invoice transport (send + delivery state) */}
      {(peppolEnabled || franceEnabled) && !inTrash && (
        <TransmissionPanel invoiceId={id!} draft={invoice.status === "draft"} />
      )}

      <RefundDialog
        open={refundOpen}
        onOpenChange={setRefundOpen}
        creditNote={invoice}
        onSuccess={fetchInvoice}
      />

      {/* Record Payment Dialog */}
      <RecordPaymentDialog
        open={paymentDialogOpen}
        onOpenChange={setPaymentDialogOpen}
        invoiceId={id!}
        balanceDue={invoice.open_amount}
        currency={invoice.currency}
        offer={invoice.discount_offer}
        cashDiscount={
          invoice.cash_discount_days > 0
            ? {
                type: invoice.cash_discount_type || null,
                value: invoice.cash_discount_value || 0,
                days: invoice.cash_discount_days,
                issueDate: invoice.issue_date,
              }
            : null
        }
        recipients={invoice.recipients}
        onSuccess={fetchInvoice}
      />

      {/* Linked Credit Notes */}
      {creditNotes.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <ReceiptText className="h-4 w-4" /> {t("invoices.tab_credit_notes")} (
              {creditNotes.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {creditNotes.map((cn: any) => (
                <div
                  key={cn.id}
                  className="flex items-center justify-between py-2 px-3 rounded-md hover:bg-accent/50 cursor-pointer transition-colors"
                  onClick={() => navigate(`/invoices/${cn.id}`)}
                >
                  <div className="flex items-center gap-3">
                    <FileText className="h-4 w-4 text-muted-foreground" />
                    <span className="font-medium text-sm">{cn.invoice_number}</span>
                    <StatusBadge status={cn.status}>
                      {t(`invoices.on_credit_note.status_${cn.status}`)}
                    </StatusBadge>
                  </div>
                  <span className="text-sm font-medium tabular-nums text-destructive">
                    {formatCurrency(cn.total, cn.currency)}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {invoice.notes && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t("invoices.notes")}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-sm whitespace-pre-line text-muted-foreground">
              <DocumentText text={invoice.notes} markdown={!!invoice.markdown} />
            </div>
          </CardContent>
        </Card>
      )}

      {/* Confirm Dialog (US4) */}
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
            void: words("void_invoice"),
            unpublish: t("invoices.unpublish"),
            "undo-write-off": t("write_off.undo"),
            "undo-refund": t("refund.undo"),
            "remove-dispute": t("dispute.remove"),
          }[confirmAction?.type ?? ""] ?? t("common.confirm")
        }
        // "Cancel" is the word for voiding in French.
        cancelLabel={confirmAction?.type === "void" ? t("common.back") : undefined}
        variant={
          confirmAction?.type === "delete" ||
          confirmAction?.type === "void" ||
          confirmAction?.type === "unpublish"
            ? "destructive"
            : "default"
        }
        onConfirm={executeAction}
        loading={actionLoading}
      >
        {/* With nothing open no payment is recorded, so there is none to confirm. */}
        {confirmAction?.type === "mark-paid" && invoice.open_amount > 0 && confirmation.offered && (
          <ConfirmationCheckbox
            recipients={invoice.recipients}
            checked={confirmation.checked}
            onChange={confirmation.setChecked}
          />
        )}
      </ConfirmDialog>

      {/* Preview Dialog (US5) */}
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

      {/* Send Invoice Dialog */}
      <SendInvoiceDialog
        open={sendDialogOpen}
        onOpenChange={setSendDialogOpen}
        invoiceId={id!}
        customerId={invoice.customer_id}
        customerEmail={invoice.recipients?.[0] ?? null}
        customerCc={invoice.recipients?.slice(1).join(", ")}
        invoiceNumber={invoice.invoice_number}
        onSuccess={fetchInvoice}
        type={invoice.type === "credit_note" ? "credit_note" : "invoice"}
      />

      {invoice.type !== "credit_note" && (
        <CreditNoteDialog
          open={creditNoteOpen}
          onOpenChange={setCreditNoteOpen}
          invoice={invoice}
          existing={creditNotes}
          onCreated={handleCreditNoteCreated}
        />
      )}

      <WriteOffDialog
        open={writeOffOpen}
        onOpenChange={setWriteOffOpen}
        invoice={invoice}
        onSuccess={fetchInvoice}
      />
      <ExchangeRateDialog
        open={rateOpen}
        onOpenChange={setRateOpen}
        title={t("invoices.exchange_rate")}
        description={t("invoices.change_rate_hint", { number: invoice.invoice_number })}
        currency={invoice.currency}
        baseCurrency={baseCurrency}
        rate={invoice.exchange_rate}
        amount={invoice.total}
        onSave={async (rate) => {
          await api.setInvoiceRate(id!, rate);
          toast.success(t("invoices.toast_rate_changed", { number: invoice.invoice_number }));
          fetchInvoice();
        }}
      />

      <DisputeDialog
        open={disputeOpen}
        onOpenChange={setDisputeOpen}
        invoice={invoice}
        onSuccess={fetchInvoice}
      />

      {/* Consolidate Drafts Dialog */}
      <ConsolidateInvoiceDialog
        open={consolidateOpen}
        onOpenChange={setConsolidateOpen}
        defaultCustomerId={invoice.customer?.id ?? null}
        currentInvoiceId={invoice.id}
        onConsolidated={handleConsolidated}
      />

      {/* Hidden iframe for printing */}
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
