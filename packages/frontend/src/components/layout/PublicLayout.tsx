import { Download, FileText, Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useParams } from "react-router-dom";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { usePdfDownload } from "@/hooks/use-pdf-download";
import { useTranslation } from "@/i18n";

export function PublicLayout() {
  const { t } = useTranslation();
  const { shareToken } = useParams();
  const location = useLocation();
  const printIframeRef = useRef<HTMLIFrameElement>(null);

  // The layout is shared by the public invoice and quote pages — pick the
  // label (header + document title) and preview endpoint by route.
  const isQuote = location.pathname.startsWith("/public/quote/");
  // Only the page itself knows that its invoice is a credit note, or its quote a
  // pro forma invoice, and says so.
  const [isOtherKind, setIsOtherKind] = useState(false);
  const docLabel = t(
    isQuote
      ? isOtherKind
        ? "public.proforma"
        : "public.quote"
      : isOtherKind
        ? "public.credit_note"
        : "public.invoice",
  );

  useEffect(() => {
    const previous = document.title;
    document.title = `${docLabel} — Inkvoice`;
    return () => {
      document.title = previous;
    };
  }, [docLabel]);

  const pdfDownload = usePdfDownload();
  const [downloading, setDownloading] = useState(false);

  // With a PDF renderer the server prints the PDF; without one, print the page here.
  async function handleDownload() {
    setDownloading(true);
    try {
      await api.downloadPdf(`/public/${isQuote ? "quotes" : "invoices"}/${shareToken}/pdf`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "PDF_RENDERER_NOT_CONFIGURED")
        await handlePrint();
      else toast.error(t("common.pdf_failed"));
    } finally {
      setDownloading(false);
    }
  }

  async function handlePrint() {
    try {
      const res = await fetch(
        `/api/v1/public/${isQuote ? "quotes" : "invoices"}/${shareToken}/preview`,
      );
      if (!res.ok) return;
      const html = await res.text();
      const iframe = printIframeRef.current;
      if (!iframe) return;
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) return;
      const printHtml = html.includes("</head>")
        ? html.replace(
            "</head>",
            "<style>@page { size: A4; margin: 10mm; } body { padding: 10mm; }</style></head>",
          )
        : html;
      doc.open();
      doc.write(printHtml);
      doc.close();
      setTimeout(() => {
        iframe.contentWindow?.print();
      }, 300);
    } catch {}
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center justify-between px-6 h-14 border-b bg-card print:hidden">
        <div className="flex items-center gap-2">
          <FileText className="h-5 w-5" />
          <span className="font-semibold">{docLabel}</span>
        </div>
        {shareToken && (
          <button
            type="button"
            onClick={pdfDownload ? handleDownload : handlePrint}
            disabled={downloading}
            className="inline-flex items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-sm font-medium hover:bg-accent hover:text-accent-foreground cursor-pointer"
          >
            {pdfDownload ? <Download className="h-4 w-4" /> : <Printer className="h-4 w-4" />}
            {pdfDownload ? t("public.download_pdf") : t("public.print_save_pdf")}
          </button>
        )}
      </header>
      <main className="max-w-4xl mx-auto py-8 px-4">
        <Outlet context={setIsOtherKind} />
      </main>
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
