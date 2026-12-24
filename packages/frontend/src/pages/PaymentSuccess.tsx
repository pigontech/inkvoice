import { CircleAlert, CircleCheck, Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CardFeesPaid } from "@/components/invoices/CardFeeLines";
import { useTranslation } from "@/i18n";
import type { CardFeePaid } from "@/lib/card-fee";
import { type CheckoutReturn, finishCheckout } from "@/lib/checkout-return";
import { readAgain } from "@/lib/read-again";
import { cn, setAmountLocale } from "@/lib/utils";

interface PaidInvoice {
  invoice_number: string;
  status: string;
  currency: string;
  card_fees_paid: CardFeePaid[];
  business: string;
}

const ICONS = {
  open: [CircleAlert, "text-muted-foreground"],
  processing: [Clock, "text-muted-foreground"],
  paid: [CircleCheck, "text-success"],
} as const;

/** Where a customer comes back to from the page of Stripe or PayPal. */
export default function PaymentSuccess() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get("token");
  // Only Stripe's page sends a session along.
  const [sessionId] = useState(() => (token ? params.get("session_id") : null));
  const [state, setState] = useState<CheckoutReturn | null>(sessionId ? null : "paid");
  const [invoice, setInvoice] = useState<PaidInvoice | null>(null);

  useEffect(() => {
    if (!token || !sessionId) return;
    let cancelled = false;
    finishCheckout(token, sessionId).then((found) => {
      if (cancelled) return;
      setState(found);
      // Until it is paid, loading the page again asks once more.
      if (found !== "paid") return;
      const done = `?token=${encodeURIComponent(token)}`;
      window.history.replaceState(window.history.state, "", done);
    });
    return () => {
      cancelled = true;
    };
  }, [token, sessionId]);

  const known = state !== null && state !== "unknown";
  useEffect(() => {
    if (!token || !known) return;
    let cancelled = false;
    readAgain(() => fetch(`/api/v1/public/invoices/${encodeURIComponent(token)}`))
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json?.data) return;
        setAmountLocale(json.data.amount_locale);
        setInvoice({ ...json.data.invoice, business: json.data.settings?.company_name || "" });
      })
      .catch(() => {
        // The thanks are true without the invoice.
      });
    return () => {
      cancelled = true;
      setAmountLocale(null);
    };
  }, [token, known]);

  const title = t(
    state === "open"
      ? "payment.not_paid"
      : state === "processing"
        ? "public.payment_processing"
        : "payment.success_message",
  );
  useEffect(() => {
    if (!state) return;
    const previous = document.title;
    document.title = `${title} | Inkvoice`;
    return () => {
      document.title = previous;
    };
  }, [state, title]);

  if (!state) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background">
        <p className="text-muted-foreground" role="status">
          {t("common.loading")}
        </p>
      </main>
    );
  }

  const [Icon, color] = ICONS[state === "open" || state === "processing" ? state : "paid"];
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <div className="w-full max-w-md text-center">
        <Icon className={cn("mx-auto h-12 w-12", color)} aria-hidden="true" />
        <h1 className="pt-4 text-xl font-semibold">{title}</h1>
        {invoice && (
          <>
            <p className="pt-2 text-muted-foreground">
              {state === "open"
                ? t("payment.cancel_message")
                : state === "processing"
                  ? t("public.payment_processing_hint")
                  : t(invoice.status === "paid" ? "public.payment_paid" : "public.payment_soon", {
                      number: invoice.invoice_number,
                    })}
            </p>
            <CardFeesPaid
              payments={invoice.card_fees_paid.slice(-1)}
              currency={invoice.currency}
              business={invoice.business}
              number={invoice.invoice_number}
            />
            {/* A new page, as only the invoice's own may load Stripe's card form. */}
            <a
              href={`/public/invoice/${token}`}
              className="inline-block pt-6 text-primary underline underline-offset-4 hover:no-underline"
            >
              {t("payment.view_invoice")}
            </a>
          </>
        )}
      </div>
    </main>
  );
}
