import { CircleCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { CardFeesPaid } from "@/components/invoices/CardFeeLines";
import { useTranslation } from "@/i18n";
import type { CardFeePaid } from "@/lib/card-fee";
import { setAmountLocale } from "@/lib/utils";

interface PaidInvoice {
  invoice_number: string;
  status: string;
  currency: string;
  card_fees_paid: CardFeePaid[];
  business: string;
}

/** Where a customer comes back to after they paid an invoice online. */
export default function PaymentSuccess() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const token = params.get("token");
  const [invoice, setInvoice] = useState<PaidInvoice | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(`/api/v1/public/invoices/${encodeURIComponent(token)}`)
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
  }, [token]);

  useEffect(() => {
    const previous = document.title;
    document.title = `${t("payment.success_message")} | Inkvoice`;
    return () => {
      document.title = previous;
    };
  }, [t]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <div className="w-full max-w-md text-center">
        <CircleCheck className="mx-auto h-12 w-12 text-success" aria-hidden="true" />
        <h1 className="pt-4 text-xl font-semibold">{t("payment.success_message")}</h1>
        {invoice && (
          <>
            <p className="pt-2 text-muted-foreground">
              {t(invoice.status === "paid" ? "public.payment_paid" : "public.payment_soon", {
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
