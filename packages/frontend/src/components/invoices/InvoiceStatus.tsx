import { StatusBadge } from "@/components/shared/StatusBadge";
import { useTranslation } from "@/i18n";
import { portalBalance } from "@/lib/portal-payment";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

/** Whole days an overdue invoice is past its due date; 0 for any other invoice. */
export function overdueDays(invoice: { status: string; due_date?: string | null }): number {
  if (invoice.status !== "overdue" || !invoice.due_date) return 0;
  return Math.max(
    0,
    Math.floor((Date.now() - new Date(invoice.due_date).getTime()) / (1000 * 60 * 60 * 24)),
  );
}

/** The mark on an invoice the customer contests; nothing on any other. */
export function DisputedBadge({ since }: { since?: string | null }) {
  const { t } = useTranslation();
  if (!since) return null;
  return (
    <StatusBadge
      status="disputed"
      title={t("invoices.disputed_since", { date: formatDate(since) })}
    >
      {t("invoices.disputed")}
    </StatusBadge>
  );
}

/** The text key of an invoice's status. Credit notes have words of their own in some languages. */
export function invoiceStatusKey({ status, type }: { status: string; type?: string | null }) {
  return type === "credit_note"
    ? `invoices.on_credit_note.status_${status}`
    : `invoices.status_${status}`;
}

/** The status badge, whether it is disputed, and for an overdue invoice how long it is overdue. */
export function InvoiceStatusCell({
  invoice,
  daysClassName,
}: {
  invoice: {
    status: string;
    type?: string | null;
    due_date?: string | null;
    disputed_at?: string | null;
  };
  /** Classes for the days overdue, such as to leave them out where room is short. */
  daysClassName?: string;
}) {
  const { t } = useTranslation();
  const days = overdueDays(invoice);
  return (
    <div className="flex items-center gap-2">
      <StatusBadge status={invoice.status}>{t(invoiceStatusKey(invoice))}</StatusBadge>
      <DisputedBadge since={invoice.disputed_at} />
      {days > 0 && (
        <span className={cn("text-xs text-destructive tabular-nums", daysClassName)}>
          {t("invoices.days_overdue", { count: String(days) })}
        </span>
      )}
    </div>
  );
}

/** What is open on an invoice, under its total, where that isn't all of it or nothing. */
export function InvoiceOpenAmount({
  invoice,
}: {
  invoice: { status: string; total: number; open_amount: number; currency: string };
}) {
  const { t } = useTranslation();
  const open = portalBalance(invoice);
  if (!open || open === invoice.total) return null;
  return (
    <span className="block text-xs font-normal text-muted-foreground">
      {t("record_payment.balance_due", { amount: formatCurrency(open, invoice.currency) })}
    </span>
  );
}

/**
 * An invoice total. When it is in another currency than the base currency the
 * dashboard and reports total in, its code follows in muted type, since a
 * symbol such as $ can stand for several currencies.
 */
export function InvoiceAmount({
  amount,
  currency,
  baseCurrency,
}: {
  amount: number;
  currency: string;
  baseCurrency?: string | null;
}) {
  const foreign = Boolean(baseCurrency && currency && currency !== baseCurrency);
  // A foreign amount names its currency by code, so its symbol drops the country ("$", not "CA$").
  // A currency without a symbol has the code in the amount already ("CHF 80.00").
  const formatted = formatCurrency(
    amount,
    currency,
    undefined,
    foreign ? { currencyDisplay: "narrowSymbol" } : {},
  );
  return (
    <>
      {formatted}
      {foreign && !formatted.includes(currency) && (
        <span className="ml-1 text-xs font-normal text-muted-foreground">{currency}</span>
      )}
    </>
  );
}
