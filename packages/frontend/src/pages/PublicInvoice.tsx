import { useEffect, useState } from "react";
import { useOutletContext, useParams } from "react-router-dom";
import { toast } from "sonner";
import { DocumentFrame } from "@/components/DocumentFrame";
import { CardFeesPaid } from "@/components/invoices/CardFeeLines";
import { CardFeePayment } from "@/components/invoices/CardFeePayment";
import { CustomerFiles } from "@/components/invoices/CustomerFiles";
import { Checkbox } from "@/components/ui/checkbox";
import { useTranslation } from "@/i18n";
import type { CardFeeNotice } from "@/lib/card-fee";
import type { CustomerFile } from "@/lib/invoice-files";
import { type DiscountOffer, payProblem } from "@/lib/portal-payment";
import { isAway, readAgain } from "@/lib/read-again";
import { formatCurrency, formatDate, setAmountLocale } from "@/lib/utils";

export default function PublicInvoice() {
  const { t } = useTranslation();
  const { shareToken } = useParams();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [html, setHtml] = useState("");
  const [invoiceData, setInvoiceData] = useState<any>(null);
  const [paymentMethods, setPaymentMethods] = useState<Array<{ id: string; label: string }>>([]);
  const [paying, setPaying] = useState<string | null>(null);
  const [companyName, setCompanyName] = useState("");
  const [saveCard, setSaveCard] = useState(false);
  const [sepaOffered, setSepaOffered] = useState(false);
  const [cardFee, setCardFee] = useState<CardFeeNotice | null>(null);
  // Counts up to read the invoice again.
  const [version, setVersion] = useState(0);
  const [files, setFiles] = useState<CustomerFile[]>([]);
  // The header above the page names the document too.
  const setIsCreditNote = useOutletContext<((yes: boolean) => void) | undefined>();
  const isCreditNote = invoiceData?.type === "credit_note";
  useEffect(() => setIsCreditNote?.(isCreditNote), [setIsCreditNote, isCreditNote]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const previewRes = await readAgain(() =>
          fetch(`/api/v1/public/invoices/${shareToken}/preview`),
        );
        if (!previewRes.ok) {
          const notFound = previewRes.status === 404 && !isAway(previewRes);
          if (!cancelled) {
            setError(t(notFound ? "public.invoice_not_found" : "public.document_unavailable"));
            setLoading(false);
          }
          return;
        }
        const previewText = await previewRes.text();
        // The document is worth showing without what belongs to it.
        const jsonData = await readAgain(() => fetch(`/api/v1/public/invoices/${shareToken}`))
          .then((res) => res.json())
          .catch(() => null);
        if (!cancelled) {
          setHtml(previewText);
          if (jsonData?.data) {
            setAmountLocale(jsonData.data.amount_locale);
            setInvoiceData(jsonData.data.invoice);
            setCompanyName(jsonData.data.settings?.company_name || "");
            setSepaOffered(jsonData.data.sepa_debit_offered === true);
            setCardFee(jsonData.data.card_fee ?? null);
            // Prefer the multi-gateway list; fall back to the legacy flag.
            const methods: Array<{ id: string; label: string }> = jsonData.data.payment_methods
              ?.length
              ? jsonData.data.payment_methods
              : jsonData.data.stripe_enabled
                ? [{ id: "stripe", label: "Stripe" }]
                : [];
            setPaymentMethods(methods);
          }
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setError(t("public.document_unavailable"));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      setAmountLocale(null);
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: version asks for it again.
  }, [shareToken, t, version]);

  useEffect(() => {
    let cancelled = false;
    setFiles([]);
    readAgain(() => fetch(`/api/v1/public/invoices/${shareToken}/attachments`))
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled) setFiles(json?.data ?? []);
      })
      .catch(() => {
        // The invoice is complete without its files.
      });
    return () => {
      cancelled = true;
    };
  }, [shareToken]);

  if (error) {
    return (
      <div className="text-center py-20">
        <h2 className="text-xl text-muted-foreground">{error}</h2>
      </div>
    );
  }

  if (loading) {
    return (
      <output className="flex justify-center py-20">
        <div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </output>
    );
  }

  const balanceDue = invoiceData?.open_amount ?? 0;
  // Until its last day, the reduced amount settles an invoice with a discount for paying early.
  const offer: DiscountOffer | null = invoiceData?.discount_offer ?? null;
  const early = offer?.running && offer.to_pay < balanceDue ? offer : null;
  const credited = invoiceData?.credited_amount ?? 0;
  const creditNotes: { invoice_number: string; share_token: string | null }[] =
    invoiceData?.credit_notes ?? [];

  const handlePay = async (gateway: string) => {
    setPaying(gateway);
    try {
      const body: Record<string, unknown> = { gateway };
      if (gateway === "stripe" && saveCard) {
        body.save_card = true;
        body.consent_text = t(
          sepaOffered ? "public.save_payment_consent" : "public.save_card_consent",
          {
            company: companyName,
          },
        );
      }
      const res = await fetch(`/api/v1/public/invoices/${shareToken}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.success && data.data?.url) {
        window.location.href = data.data.url;
      } else {
        toast.error(t(payProblem(data.code)));
      }
    } catch {
      toast.error(t(payProblem()));
    } finally {
      setPaying(null);
    }
  };

  // Where a card fee comes on top, the card is typed in here and never kept.
  const byCard = cardFee && paymentMethods.some((m) => m.id === "stripe") ? cardFee : null;
  const payButtons = paymentMethods
    .filter((m) => !byCard || m.id !== "stripe")
    .map((m) => (
      <button
        key={m.id}
        type="button"
        onClick={() => handlePay(m.id)}
        disabled={paying !== null}
        className="px-8 py-3 border border-brand-edge bg-brand text-brand-foreground font-semibold rounded-lg hover:bg-brand-hover disabled:opacity-50 text-lg"
      >
        {paying === m.id ? t("public.redirecting") : t("public.pay_with", { method: m.label })}
      </button>
    ));

  return (
    <div>
      {credited > 0 && (
        <div className="mx-auto max-w-2xl px-4 pb-6 text-center text-sm">
          <p className="font-medium tabular-nums">
            {t(balanceDue > 0 ? "public.credited_open" : "public.credited_settled", {
              credited: formatCurrency(credited, invoiceData.currency),
              open: formatCurrency(balanceDue, invoiceData.currency),
            })}
          </p>
          <p className="mt-1 flex flex-wrap justify-center gap-x-3">
            {creditNotes.map(({ invoice_number, share_token }) =>
              share_token ? (
                <a
                  key={invoice_number}
                  href={`/public/invoice/${share_token}`}
                  className="underline underline-offset-4"
                >
                  {t("public.credit_note")} {invoice_number}
                </a>
              ) : (
                <span key={invoice_number}>
                  {t("public.credit_note")} {invoice_number}
                </span>
              ),
            )}
          </p>
        </div>
      )}
      <DocumentFrame
        grow
        html={html}
        className="min-h-[900px] w-full border-0"
        title={t(isCreditNote ? "public.credit_note" : "public.invoice")}
      />
      <CustomerFiles
        files={files}
        url={(file) => `/api/v1/public/invoices/${shareToken}/attachments/${file.id}`}
        className="pt-6"
      />
      {invoiceData?.payment_processing && invoiceData?.status !== "paid" && (
        <output className="mx-auto block max-w-md py-6 text-center text-sm text-muted-foreground">
          <span className="block font-medium text-foreground">
            {t("public.payment_processing")}
          </span>
          {t("public.payment_processing_hint")}
        </output>
      )}
      {credited === 0 && balanceDue > 0 && balanceDue !== invoiceData.total && (
        <p className="pt-6 text-center font-medium tabular-nums">
          {t("record_payment.balance_due", {
            amount: formatCurrency(balanceDue, invoiceData.currency),
          })}
        </p>
      )}
      {early && (
        <p className="px-4 pt-6 text-center">
          <span className="block text-sm text-muted-foreground">{t("invoices.cash_discount")}</span>
          <span className="font-medium tabular-nums">
            {t("public.early_payment", {
              reduced: formatCurrency(early.to_pay, invoiceData.currency),
              date: formatDate(early.until),
              full: formatCurrency(balanceDue, invoiceData.currency),
            })}
          </span>
        </p>
      )}
      {paymentMethods.length > 0 &&
        (early ? early.to_pay : balanceDue) > 0 &&
        invoiceData?.status !== "paid" &&
        !invoiceData?.payment_processing &&
        (byCard ? (
          <CardFeePayment
            shareToken={shareToken!}
            notice={byCard}
            currency={invoiceData.currency}
            business={companyName}
            payOnStripesPage={() => handlePay("stripe")}
            onChanged={() => setVersion((v) => v + 1)}
            busy={paying !== null}
          >
            {payButtons}
          </CardFeePayment>
        ) : (
          <div className="flex flex-col items-center gap-3 py-6">
            {paymentMethods.some((m) => m.id === "stripe") && (
              <label className="flex items-start gap-2 max-w-md text-left text-sm text-muted-foreground">
                <Checkbox checked={saveCard} onCheckedChange={setSaveCard} className="mt-1" />
                <span>
                  <span className="block font-medium text-foreground">
                    {t(sepaOffered ? "public.save_payment_details" : "public.save_card")}
                  </span>
                  {t(sepaOffered ? "public.save_payment_consent" : "public.save_card_consent", {
                    company: companyName,
                  })}
                </span>
              </label>
            )}
            <div className="flex flex-wrap justify-center gap-3">{payButtons}</div>
          </div>
        ))}
      {invoiceData?.card_fees_paid?.length > 0 && (
        <CardFeesPaid
          payments={invoiceData.card_fees_paid}
          currency={invoiceData.currency}
          business={companyName}
          number={invoiceData.invoice_number}
        />
      )}
    </div>
  );
}
