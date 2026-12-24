import { FileText, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { useTranslation } from "@/i18n";
import { DOCUMENT_SANDBOX } from "@/lib/document-frame";
import { type QuoteKind, quoteWords } from "@/lib/quote-kind";
import { cn } from "@/lib/utils";

/** A4 width in CSS pixels; the template is laid out at this width and scaled to fit. */
const PAGE_WIDTH = 794;
/** A4 height in CSS pixels, the least the preview shows. */
const PAGE_HEIGHT = 1123;

interface Frame {
  key: number;
  html: string;
  ready: boolean;
}

interface InvoicePreviewPanelProps {
  kind?: "invoice" | QuoteKind;
  /** The saved invoice or quote to render; null until the draft exists. */
  documentId: string | null;
  /** Bump after each save to load the new version. */
  refreshKey: number;
  className?: string;
}

/**
 * The invoice or quote as its template renders it, scaled to the column width. A new
 * version loads in a hidden frame and replaces the old one once it is ready,
 * so the preview never flashes blank while you type.
 */
export function InvoicePreviewPanel({
  kind = "invoice",
  documentId,
  refreshKey,
  className,
}: InvoicePreviewPanelProps) {
  const { t } = useTranslation();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [scale, setScale] = useState(0.5);
  const [docHeight, setDocHeight] = useState(PAGE_HEIGHT);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey only asks for a reload
  useEffect(() => {
    if (!documentId) {
      setFrames([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    (kind === "invoice" ? api.previewInvoice(documentId) : api.previewQuote(documentId))
      .then((html) => {
        if (cancelled) return;
        setFailed(false);
        // The template's print margins don't apply on screen; pad like the invoice page does.
        const padded = html.replace("</head>", "<style>body{padding:40px}</style></head>");
        setFrames((prev) => [
          ...prev.filter((f) => f.ready).slice(-1),
          { key: Date.now(), html: padded, ready: false },
        ]);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind, documentId, refreshKey]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setScale(entry.contentRect.width / PAGE_WIDTH);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleLoad = (key: number, iframe: HTMLIFrameElement) => {
    const measure = () => {
      const height = iframe.contentDocument?.documentElement.scrollHeight;
      if (height) setDocHeight(Math.max(PAGE_HEIGHT, height));
    };
    measure();
    // Safari can get to the fonts of the document only after the load event.
    iframe.contentDocument?.fonts.ready.then(measure);
    // Show this version and drop the older ones; a newer frame still loading stays hidden.
    setFrames((prev) =>
      prev.filter((f) => f.key >= key).map((f) => (f.key === key ? { ...f, ready: true } : f)),
    );
  };

  return (
    <div className={cn("space-y-2", className)}>
      <div
        ref={wrapRef}
        // White only for the paper itself; the empty state follows the theme.
        className={cn(
          "relative overflow-hidden rounded-md border border-border shadow-xs",
          frames.length > 0 ? "bg-white" : "bg-card",
        )}
        style={{ height: frames.length > 0 ? docHeight * scale : undefined }}
      >
        {frames.length === 0 ? (
          <div className="flex aspect-[210/297] flex-col items-center justify-center gap-3 px-8 text-center text-sm text-muted-foreground">
            <FileText className="h-8 w-8 opacity-40" aria-hidden="true" />
            {failed
              ? t("invoice_form.preview_failed")
              : kind === "invoice"
                ? t("invoice_form.preview_empty")
                : quoteWords(kind, t)("quote_form.preview_empty")}
          </div>
        ) : (
          frames.map((frame) => (
            <iframe
              key={frame.key}
              sandbox={DOCUMENT_SANDBOX}
              srcDoc={frame.html}
              title={t("invoice_form.preview")}
              tabIndex={-1}
              onLoad={(e) => handleLoad(frame.key, e.currentTarget)}
              className={cn(
                "absolute top-0 left-0 origin-top-left border-0 bg-white transition-opacity duration-150",
                frame.ready ? "opacity-100" : "opacity-0",
              )}
              style={{ width: PAGE_WIDTH, height: docHeight, transform: `scale(${scale})` }}
            />
          ))
        )}
        {loading && frames.length > 0 && (
          <Loader2
            className="absolute top-2 right-2 h-4 w-4 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
        )}
      </div>
      {failed && frames.length > 0 && (
        <p className="text-xs text-destructive">{t("invoice_form.preview_failed")}</p>
      )}
    </div>
  );
}
