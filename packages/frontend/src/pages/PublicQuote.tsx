import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useOutletContext, useParams } from "react-router-dom";
import { toast } from "sonner";
import { DocumentFrame } from "@/components/DocumentFrame";
import { AcceptQuoteDialog } from "@/components/quotes/AcceptQuoteDialog";
import { OptionList, type QuoteOption } from "@/components/quotes/OptionList";
import { useTranslation } from "@/i18n";
import { isItem } from "@/lib/line-kinds";
import { isAway, readAgain } from "@/lib/read-again";
import { cn, formatCurrency, formatDate, setAmountLocale } from "@/lib/utils";

interface QuotePage {
  /** The document itself. */
  html: string;
  /** It asks for a payment, so there is nothing to accept or decline. */
  isProforma: boolean;
  /** The invoice that a pro forma has become went out. */
  invoiceIssued: boolean;
  status: string | null;
  number: string;
  validUntil: string | null;
  companyName: string;
  total: number;
  taxTotal: number;
  currency: string;
  /** What the amounts of the document are written in. */
  amountLocale?: string;
  markdown: boolean;
  /** What is in the quote whatever is ticked. */
  lines: Omit<QuoteOption, "adds">[];
  options: QuoteOption[];
  /** Stands for the lines on this page, so that nobody accepts others. */
  version?: string;
}

type Loaded = { page: QuotePage } | { status: number; away: boolean };

/** The document and the figures of a quote, with the options that are ticked. */
async function loadQuote(url: string, query = ""): Promise<Loaded> {
  const [previewRes, jsonRes] = await Promise.all([
    readAgain(() => fetch(`${url}/preview${query}`)),
    readAgain(() => fetch(`${url}${query}`)),
  ]);
  const json = await jsonRes.json().catch(() => null);
  if (!previewRes.ok) return { status: previewRes.status, away: isAway(previewRes) };
  const quote = json?.data?.quote;
  return {
    page: {
      html: await previewRes.text(),
      isProforma: quote?.kind === "proforma",
      invoiceIssued: !!json?.data?.invoice_issued,
      status: quote?.status ?? null,
      number: quote?.quote_number ?? "",
      validUntil: quote?.valid_until ?? null,
      companyName: json?.data?.settings?.company_name || "",
      total: quote?.total ?? 0,
      taxTotal: quote?.tax_total ?? 0,
      currency: quote?.currency ?? "",
      amountLocale: json?.data?.amount_locale,
      markdown: !!quote?.markdown,
      lines: (quote?.items ?? []).filter(
        (item: Parameters<typeof isItem>[0] & { is_optional?: number }) =>
          isItem(item) && !item.is_optional,
      ),
      options: json?.data?.options ?? [],
      version: json?.data?.version,
    },
  };
}

export default function PublicQuote() {
  const { t } = useTranslation();
  const { shareToken } = useParams();
  const url = `/api/v1/public/quotes/${shareToken}`;
  const optionsTitleId = useId();
  const [error, setError] = useState("");
  const [page, setPage] = useState<QuotePage | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  // The figures for what was just ticked are on their way.
  const [pricing, setPricing] = useState(false);
  const [changed, setChanged] = useState(false);
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // Only the answer to the last request counts.
  const requestRef = useRef(0);
  // The header above the page names the document too.
  const setIsProforma = useOutletContext<((yes: boolean) => void) | undefined>();
  const isProforma = !!page?.isProforma;
  useEffect(() => setIsProforma?.(isProforma), [setIsProforma, isProforma]);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    try {
      const loaded = await loadQuote(url);
      if (request !== requestRef.current) return;
      if ("page" in loaded) {
        setAmountLocale(loaded.page.amountLocale);
        setPage(loaded.page);
        setChosen([]);
        setChanged(false);
        setError("");
      } else {
        setError(
          t(
            loaded.status === 404 && !loaded.away
              ? "public.quote_not_found"
              : "public.document_unavailable",
          ),
        );
      }
    } catch {
      if (request === requestRef.current) setError(t("public.document_unavailable"));
    }
  }, [url, t]);

  useEffect(() => {
    load();
    return () => {
      requestRef.current++;
      setAmountLocale(null);
    };
  }, [load]);

  if (error) {
    return (
      <div className="text-center py-20">
        <h2 className="text-xl text-muted-foreground">{error}</h2>
      </div>
    );
  }

  if (!page) {
    return (
      <div className="flex justify-center py-20" role="status">
        <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </div>
    );
  }

  const { status, validUntil, companyName, lines, options, version } = page;

  /** Shows the ticks at once and then what the server makes of them. */
  const handleChoice = async (next: string[]) => {
    const before = chosen;
    const request = ++requestRef.current;
    setChosen(next);
    setPricing(true);
    try {
      const query = new URLSearchParams({ options: next.join(","), version: version ?? "" });
      const loaded = await loadQuote(url, `?${query}`);
      if (request !== requestRef.current) return;
      if ("page" in loaded) setPage(loaded.page);
      else if (loaded.status === 409) setChanged(true);
      else throw new Error();
    } catch {
      if (request !== requestRef.current) return;
      setChosen(before);
      toast.error(t("public.options_failed"));
    }
    setPricing(false);
  };

  /** Accepting takes a second button, which says what it means. */
  const handleCheck = () => {
    if (lines.length === 0 && options.length > 0 && chosen.length === 0) {
      toast.error(t("public.option_required"));
    } else {
      setChecking(true);
    }
  };

  const handleDecision = async (decision: "accept" | "reject") => {
    setSubmitting(true);
    try {
      const res = await fetch(`${url}/${decision}`, {
        method: "POST",
        ...(decision === "accept" && {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ option_ids: chosen, version }),
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const answer = data.data?.status || (decision === "accept" ? "accepted" : "rejected");
        setPage({ ...page, status: answer });
        // The document says what was taken now.
        if (options.length > 0) await load();
      } else if (data?.code === "QUOTE_EXPIRED") {
        // Its last day ended while the page was open.
        setPage({ ...page, status: "expired" });
      } else if (data?.code === "QUOTE_CHANGED") {
        setChanged(true);
      } else if (data?.code === "QUOTE_OPTION_REQUIRED") {
        toast.error(t("public.option_required"));
      } else if (data?.code === "QUOTE_CLOSED") {
        toast.error(t("public.quote_closed"));
        await load();
      } else {
        throw new Error();
      }
      setChecking(false);
    } catch {
      toast.error(decision === "accept" ? t("public.accept_failed") : t("public.reject_failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const canDecide = !isProforma && (status === "draft" || status === "sent") && !changed;

  return (
    <div>
      <DocumentFrame
        grow
        html={page.html}
        className="min-h-[900px] w-full border-0"
        title={t(isProforma ? "public.proforma" : "public.quote")}
      />
      {canDecide && options.length > 0 && (
        <section className="mx-auto max-w-xl pt-6">
          <h2 id={optionsTitleId} className="text-lg font-semibold">
            {t("public.options")}
          </h2>
          <p className="mt-1 mb-3 text-sm text-muted-foreground">{t("public.options_hint")}</p>
          <OptionList
            aria-labelledby={optionsTitleId}
            options={options}
            chosen={chosen}
            onChange={handleChoice}
            currency={page.currency}
            markdown={page.markdown}
            disabled={submitting}
          />
          <p
            aria-live="polite"
            aria-busy={pricing}
            className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 px-3 sm:px-4"
          >
            <span className="font-semibold">{t("common.total")}</span>
            <span className={cn("ml-auto text-right", pricing && "opacity-50")}>
              <span className="text-xl font-semibold tabular-nums">
                {formatCurrency(page.total, page.currency)}
              </span>
              {page.taxTotal !== 0 && (
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {t("public.total_includes_tax", {
                    amount: formatCurrency(page.taxTotal, page.currency),
                  })}
                </span>
              )}
            </span>
          </p>
        </section>
      )}
      {canDecide && (
        <div className="flex justify-center gap-3 py-6">
          <button
            type="button"
            onClick={handleCheck}
            disabled={submitting || pricing}
            className="px-8 py-3 border border-brand-edge bg-brand text-brand-foreground font-semibold rounded-lg hover:bg-brand-hover disabled:opacity-50 text-lg"
          >
            {t("public.accept_quote")}
          </button>
          <button
            type="button"
            onClick={() => handleDecision("reject")}
            disabled={submitting}
            className="px-8 py-3 border border-input font-semibold rounded-lg hover:bg-accent disabled:opacity-50 text-lg"
          >
            {t("public.reject_quote")}
          </button>
        </div>
      )}
      <AcceptQuoteDialog
        open={checking}
        onOpenChange={setChecking}
        onAccept={() => handleDecision("accept")}
        submitting={submitting}
        quoteNumber={page.number}
        companyName={companyName}
        lines={lines}
        chosen={options.length > 0 ? options.filter(({ id }) => chosen.includes(id)) : null}
        total={page.total}
        taxTotal={page.taxTotal}
        currency={page.currency}
        markdown={page.markdown}
      />
      {changed && (
        <div role="alert" className="mx-auto max-w-xl px-4 py-6 text-center">
          <p className="font-medium text-balance">{t("public.quote_changed")}</p>
          <button
            type="button"
            onClick={load}
            className="mt-4 rounded-lg border border-input px-6 py-3 font-semibold hover:bg-accent"
          >
            {t("public.show_new_version")}
          </button>
        </div>
      )}
      {page.invoiceIssued && (
        <div className="flex justify-center px-4 py-6">
          <p className="text-center text-muted-foreground font-semibold text-lg text-balance">
            {t("public.proforma_invoiced")}
          </p>
        </div>
      )}
      {status === "accepted" && (
        <div className="flex justify-center py-6" role="status">
          <p className="text-success font-semibold text-lg">{t("public.quote_accepted")}</p>
        </div>
      )}
      {status === "rejected" && (
        <div className="flex justify-center py-6" role="status">
          <p className="text-muted-foreground font-semibold text-lg">
            {t("public.quote_rejected")}
          </p>
        </div>
      )}
      {status === "expired" && (
        <div className="flex justify-center px-4 py-6">
          <p className="text-center text-muted-foreground font-semibold text-lg text-balance wrap-anywhere">
            {validUntil
              ? t("public.quote_expired_on", { date: formatDate(validUntil) })
              : t("public.quote_expired")}
            {companyName && ` ${t("public.quote_ask_new", { company: companyName })}`}
          </p>
        </div>
      )}
    </div>
  );
}
