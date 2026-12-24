import { CircleMinus, MessageCircleWarning, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { paymentMethodName } from "@/lib/payment-methods";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import type { WriteOffKind } from "@/lib/write-off";

interface Props {
  invoice: {
    currency: string;
    write_off: { kind: WriteOffKind; date: string; amount: number; note: string | null } | null;
    disputed_at: string | null;
    dispute_note: string | null;
    refunded_amount: number;
    refunded_on: string | null;
    refund_method: string | null;
  };
  /** Left out when the user may not undo it. */
  onUndoWriteOff?: () => void;
  /** Left out when the user may not remove it. */
  onRemoveDispute?: () => void;
  /** Left out when the user may not undo it. */
  onUndoRefund?: () => void;
}

/**
 * What the business noted on an invoice for itself: that it is written off, or
 * disputed, or that the money for a credit note went back to the customer.
 */
export function InvoiceNotices({ invoice, onUndoWriteOff, onRemoveDispute, onUndoRefund }: Props) {
  const { t } = useTranslation();
  const writeOff = invoice.write_off;
  const refundMethod = paymentMethodName(invoice.refund_method);
  return (
    <>
      {writeOff && (
        <Notice
          icon={<CircleMinus className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
          className="border-border bg-muted"
          note={writeOff.note}
          action={onUndoWriteOff && { label: t("write_off.undo"), onClick: onUndoWriteOff }}
        >
          {t(`write_off.line_${writeOff.kind}`, {
            amount: formatCurrency(writeOff.amount, invoice.currency),
            date: formatDate(writeOff.date),
          })}
        </Notice>
      )}
      {invoice.disputed_at && (
        <Notice
          icon={<MessageCircleWarning className="mt-0.5 h-4 w-4 shrink-0 text-warning" />}
          className="border-warning/25 bg-warning-soft"
          note={invoice.dispute_note}
          action={onRemoveDispute && { label: t("dispute.remove"), onClick: onRemoveDispute }}
        >
          {t("invoices.disputed_since", { date: formatDate(invoice.disputed_at) })}.{" "}
          {t("dispute.paused")}
        </Notice>
      )}
      {invoice.refunded_on && (
        <Notice
          icon={<Undo2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
          className="border-border bg-muted"
          note={null}
          action={onUndoRefund && { label: t("refund.undo"), onClick: onUndoRefund }}
        >
          {t("refund.line", {
            amount: formatCurrency(invoice.refunded_amount, invoice.currency),
            date: formatDate(invoice.refunded_on),
          })}
          {refundMethod && ` · ${t(refundMethod)}`}
        </Notice>
      )}
    </>
  );
}

/** A line above a document that says something about its state, with at most one thing to do about it. */
export function Notice({
  icon,
  className,
  note,
  action,
  children,
}: {
  icon: ReactNode;
  className: string;
  note?: string | null;
  action?: { label: string; onClick: () => void };
  children: ReactNode;
}) {
  return (
    <div className={cn("flex items-start gap-2 rounded-lg border px-4 py-3 text-sm", className)}>
      {icon}
      <div className="min-w-0 flex-1">
        <p>{children}</p>
        {note && (
          <p className="mt-0.5 break-words whitespace-pre-line text-muted-foreground">{note}</p>
        )}
      </div>
      {action && (
        <Button variant="outline" size="xs" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  );
}
