import { Download, Loader2, Mail, Printer } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { ChoiceChips } from "@/components/invoice-form/ChoiceChips";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCan } from "@/hooks/use-can";
import { usePdfDownload } from "@/hooks/use-pdf-download";
import { useTranslation } from "@/i18n";
import { parseFiscalYearStartMonth } from "@/lib/fiscal-year";
import { formatApiError } from "@/lib/format-api-error";
import {
  STATEMENT_PERIODS as PERIODS,
  type StatementPeriod as Period,
  statementPeriod,
} from "@/lib/statement-period";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

const PERIOD_LABELS: Record<Period, string> = {
  "this-year": "date_range.this_year",
  "last-year": "date_range.last_year",
  "last-12-months": "date_range.last_12_months",
};

export function CustomerStatementDialog({
  open,
  onOpenChange,
  customerId,
  customerEmails,
  onSent,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  customerId: string;
  /** All the addresses the statement goes to, the main one first. */
  customerEmails: string[];
  /** A send went through or failed, and is in the customer's log. */
  onSent?: () => void;
}) {
  const { t } = useTranslation();
  const periodsId = useId();
  // Emailing the statement sends customer data out, like sending an invoice.
  const canEmail = useCan()("customers", "publish");
  const fiscalStartMonth = useSettingsStore((s) =>
    parseFiscalYearStartMonth(s.settings.fiscal_year_start_month),
  );
  const [range, setRange] = useState(() => statementPeriod("this-year", fiscalStartMonth));
  const { from, to } = range;
  const valid = !!from && !!to && from <= to;
  const [html, setHtml] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const pdfDownload = usePdfDownload();
  const [downloading, setDownloading] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  // Only the answer to the latest request is shown.
  const latest = useRef(0);

  const active = PERIODS.find((period) => {
    const r = statementPeriod(period, fiscalStartMonth);
    return r.from === from && r.to === to;
  });

  // The statement shows as soon as the dialog opens, and again for every
  // new period.
  useEffect(() => {
    if (!open || !valid) return;
    const ticket = ++latest.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await api.previewStatement(customerId, from, to);
        if (ticket !== latest.current) return;
        setHtml(result);
        setFailed(false);
      } catch {
        if (ticket === latest.current) setFailed(true);
      } finally {
        if (ticket === latest.current) setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [open, valid, customerId, from, to]);

  const handlePrint = async () => {
    let content = html;
    if (!content) {
      try {
        content = await api.previewStatement(customerId, from, to);
      } catch (err) {
        toast.error(formatApiError(err, t));
        return;
      }
    }
    const iframe = iframeRef.current;
    if (!content || !iframe) return;
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) return;
    doc.open();
    doc.write(content);
    doc.close();
    setTimeout(() => iframe.contentWindow?.print(), 300);
  };

  // With a PDF renderer the server prints the statement; without one, print it here.
  const handleDownload = async () => {
    setDownloading(true);
    try {
      await api.downloadPdf(`/customers/${customerId}/statement/pdf?from=${from}&to=${to}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "PDF_RENDERER_NOT_CONFIGURED")
        await handlePrint();
      else toast.error(t("common.pdf_failed"));
    } finally {
      setDownloading(false);
    }
  };

  const handleEmail = async () => {
    setSending(true);
    try {
      await api.sendStatement(customerId, { from, to });
      toast.success(t("statements.sent"));
    } catch (err) {
      toast.error(formatApiError(err, t));
    } finally {
      setSending(false);
      onSent?.();
    }
  };

  const showDocument = valid && !failed && !!html;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("statements.title")}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-3">
          <FormField label={t("statements.from")}>
            <DatePicker
              value={from}
              max={to || undefined}
              onChange={(value) => setRange((r) => ({ ...r, from: value }))}
              className="w-40"
            />
          </FormField>
          <FormField label={t("statements.to")}>
            <DatePicker
              value={to}
              min={from || undefined}
              onChange={(value) => setRange((r) => ({ ...r, to: value }))}
              className="w-40"
            />
          </FormField>
          <div className="space-y-1.5">
            <div
              id={periodsId}
              className="leading-none select-none text-xs font-semibold text-foreground"
            >
              {t("statements.periods")}
            </div>
            <ChoiceChips
              labelledBy={periodsId}
              value={active ?? ""}
              onChange={(period) => setRange(statementPeriod(period as Period, fiscalStartMonth))}
              choices={PERIODS.map((period) => ({
                value: period,
                label: t(PERIOD_LABELS[period]),
              }))}
            />
          </div>
        </div>

        {/* A sheet of paper on a muted stage, in light and dark mode alike. */}
        <div className="relative h-[420px] overflow-hidden rounded-md border bg-muted/40">
          {showDocument ? (
            <iframe
              ref={iframeRef}
              title={t("statements.title")}
              // No scripts in the statement; same-origin so Print can write
              // into it, modals so the print dialog may open.
              sandbox="allow-same-origin allow-modals"
              srcDoc={html}
              className="h-full w-full bg-white"
            />
          ) : (
            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
              {!valid
                ? t("date_range.invalid_order")
                : failed
                  ? t("statements.preview_failed")
                  : null}
              {/* Hidden iframe used for printing before a preview is shown. */}
              <iframe ref={iframeRef} title="print" className="hidden" />
            </div>
          )}
          {loading && valid && (
            <div
              className={cn(
                "absolute inset-0 flex items-center justify-center",
                showDocument && "bg-background/30",
              )}
            >
              <Loader2
                className="h-5 w-5 animate-spin text-muted-foreground"
                aria-label={t("common.loading")}
              />
            </div>
          )}
        </div>

        {canEmail && (
          <p className="text-xs text-muted-foreground">
            {customerEmails.length > 0
              ? t("statements.email_to", { email: customerEmails.join(", ") })
              : t("statements.no_email")}
          </p>
        )}

        <DialogFooter showCloseButton>
          {pdfDownload ? (
            <Button variant="outline" onClick={handleDownload} disabled={!valid || downloading}>
              <Download className="h-4 w-4" /> {t("invoices.download_pdf")}
            </Button>
          ) : (
            <Button variant="outline" onClick={handlePrint} disabled={!valid}>
              <Printer className="h-4 w-4" /> {t("statements.print")}
            </Button>
          )}
          {canEmail && (
            <Button
              onClick={handleEmail}
              disabled={sending || customerEmails.length === 0 || !valid}
            >
              <Mail className="h-4 w-4" />
              {sending ? t("common.loading") : t("statements.email")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
