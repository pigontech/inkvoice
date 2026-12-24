import { useTranslation } from "@/i18n";
import { type CardFeeCards, type CardFeePaid, formatFeePercent } from "@/lib/card-fee";
import { cn, formatCurrency } from "@/lib/utils";

interface Props {
  payment: { amount: number; fee: number; total: number; cards: CardFeeCards };
  percent?: number | null;
  currency: string;
}

/** The invoice's amount, the card fee and both together, one below the other. */
export function CardFeeLines({ payment, percent, currency }: Props) {
  const { t } = useTranslation();
  const name = t(payment.cards === "all" ? "public.card_fee_all" : "public.card_fee_credit");
  const lines = [
    [t("public.card_fee_invoice"), payment.amount],
    [percent ? `${name} (${formatFeePercent(percent)})` : name, payment.fee],
    [t("public.card_fee_total"), payment.total],
  ] as const;
  return (
    <dl className="tabular-nums">
      {lines.map(([label, value], i) => (
        <div
          key={label}
          className={cn("flex justify-between gap-6 py-1", i === 2 && "border-t font-semibold")}
        >
          <dt>{label}</dt>
          <dd>{formatCurrency(value, currency)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The card payments of an invoice that had a fee, and who charged it. */
export function CardFeesPaid({
  payments,
  currency,
  business,
  number,
}: {
  payments: CardFeePaid[];
  currency: string;
  business: string;
  number: string;
}) {
  const { t } = useTranslation();
  return payments.map((payment, i) => (
    // Payments of the past never change their order.
    // biome-ignore lint/suspicious/noArrayIndexKey: two payments can be the same.
    <div key={i} className="mx-auto max-w-md pt-6 text-left">
      <CardFeeLines payment={payment} currency={currency} />
      <p className="pt-2 text-sm text-muted-foreground">
        {t(payment.cards === "all" ? "public.card_fee_paid_all" : "public.card_fee_paid_credit", {
          business,
          number,
        })}
      </p>
    </div>
  ));
}
