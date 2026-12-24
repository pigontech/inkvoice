import { Mail, Trash2 } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { MAIN_COLUMN, PhoneLine, WIDE_ONLY } from "@/components/shared/PhoneRow";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { confirmationError, type PaymentConfirmation } from "@/lib/payment-confirmation";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings.store";

interface Payment {
  id: string;
  amount: number;
  payment_date: string;
  method: string;
  reference: string | null;
  notes: string | null;
  confirmation: PaymentConfirmation | null;
  /** What the customer paid on top of it for using a card. */
  surcharge_amount?: number;
  /** Set when the payment is part of one that covered several invoices. */
  payment_group_id?: string | null;
  group_total?: number | null;
  group_invoices?: { id: string; invoice_number: string; amount: number }[];
}

interface Props {
  invoiceId: string;
  payments: Payment[];
  total: number;
  amountPaid: number;
  /** What is still open, less the credit notes and the early-payment discount too. */
  openAmount: number;
  currency: string;
  /** Who the invoice's emails go to. */
  recipients: string[];
  /** Shows the payments without anything to do about them. */
  readOnly?: boolean;
  /** A payment was deleted, or its confirmation sent. */
  onChanged: () => void;
}

const day = (timestamp: string) => formatDate(toLocalIsoDate(new Date(serverTime(timestamp))));

export function PaymentHistory({
  invoiceId,
  payments,
  total,
  amountPaid,
  openAmount,
  currency,
  recipients,
  readOnly = false,
  onChanged,
}: Props) {
  const { t } = useTranslation();
  const can = useCan();
  const canEdit = can("invoices", "update") && !readOnly;
  const emailReady = useSettingsStore((s) => s.settings.email_configured === "true");
  const canSend = can("invoices", "publish") && emailReady && recipients.length > 0 && !readOnly;
  const [sendFor, setSendFor] = useState<Payment | null>(null);
  const [sending, setSending] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const METHOD_LABELS: Record<string, string> = {
    bank_transfer: t("record_payment.method_bank"),
    cash: t("record_payment.method_cash"),
    card: t("record_payment.method_card"),
    direct_debit: t("record_payment.method_direct_debit"),
    check: t("record_payment.method_check"),
    credit: t("record_payment.method_credit"),
    other: t("record_payment.method_other"),
  };

  const deleting_payment = payments.find((p) => p.id === deleteId);
  // Only a payment that still covers other invoices offers to delete them too.
  const grouped = (deleting_payment?.group_invoices?.length ?? 0) > 0;

  const handleDelete = async () => {
    if (!deleteId) return;
    setDeleting(true);
    try {
      await api.deletePayment(invoiceId, deleteId);
      toast.success(t("payment_history.deleted"));
      setDeleteId(null);
      onChanged();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setDeleting(false);
    }
  };

  const handleSend = async () => {
    if (!sendFor) return;
    setSending(true);
    try {
      await api.sendPaymentConfirmation(invoiceId, sendFor.id);
      toast.success(t("payment_confirmation.sent"));
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSending(false);
      setSendFor(null);
      onChanged();
    }
  };

  const sendLabel = (p: Payment | null) =>
    t(p?.confirmation?.sent_at ? "payment_confirmation.send_again" : "payment_confirmation.send");

  const confirmationLine = (confirmation: PaymentConfirmation) => {
    if (confirmation.status === "failed") {
      return confirmationError(confirmation, "payment_confirmation.log_failed", t);
    }
    return t(`payment_confirmation.log_${confirmation.status}`, {
      to: confirmation.sent_to ?? "",
      date: confirmation.sent_at ? day(confirmation.sent_at) : "",
    });
  };

  /** The other invoices that a payment for several of them covered. */
  const groupLine = (p: Payment) =>
    p.group_total != null && p.group_invoices?.length
      ? t("group_payment.also_covers", {
          total: formatCurrency(p.group_total, currency),
          invoices: p.group_invoices.map((g) => g.invoice_number).join(", "),
        })
      : null;

  const cardFeeLine = (p: Payment) =>
    p.surcharge_amount
      ? t("card_fee.on_payment", {
          fee: formatCurrency(p.surcharge_amount, currency),
          total: formatCurrency(p.amount + p.surcharge_amount, currency),
        })
      : null;

  if (payments.length === 0) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center justify-between">
          <span>{t("payment_history.title")}</span>
          <span className="text-xs font-normal text-muted-foreground">
            {t("payment_history.paid")} {formatCurrency(amountPaid, currency)} /{" "}
            {formatCurrency(total, currency)}
            {openAmount > 0 && (
              <>
                {" "}
                &mdash; {t("payment_history.balance")} {formatCurrency(openAmount, currency)}
              </>
            )}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className={MAIN_COLUMN}>{t("payment_history.date")}</TableHead>
              <TableHead className={WIDE_ONLY}>{t("payment_history.method")}</TableHead>
              <TableHead className={WIDE_ONLY}>{t("payment_history.reference")}</TableHead>
              <TableHead className="text-right">{t("payment_history.amount")}</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">{t("common.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {payments.map((p) => (
              <Fragment key={p.id}>
                <TableRow className={cn(p.confirmation && "border-b-0")}>
                  <TableCell className={cn(MAIN_COLUMN, "text-muted-foreground")}>
                    {formatDate(p.payment_date)}
                    <PhoneLine>
                      {[METHOD_LABELS[p.method] || p.method, p.reference]
                        .filter(Boolean)
                        .join(" · ")}
                    </PhoneLine>
                    {groupLine(p) && <PhoneLine>{groupLine(p)}</PhoneLine>}
                    {cardFeeLine(p) && <PhoneLine>{cardFeeLine(p)}</PhoneLine>}
                  </TableCell>
                  <TableCell className={WIDE_ONLY}>
                    {METHOD_LABELS[p.method] || p.method}
                    {cardFeeLine(p) && (
                      <div className="text-xs whitespace-normal text-muted-foreground">
                        {cardFeeLine(p)}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className={cn(WIDE_ONLY, "text-muted-foreground")}>
                    {p.reference || "-"}
                    {groupLine(p) && (
                      <div className="text-xs whitespace-normal">{groupLine(p)}</div>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-medium">
                    {formatCurrency(p.amount, currency)}
                  </TableCell>
                  <TableCell className="pl-0">
                    <div className="flex justify-end">
                      {canSend && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={sendLabel(p)}
                          title={sendLabel(p)}
                          disabled={p.confirmation?.status === "sending"}
                          onClick={() => setSendFor(p)}
                        >
                          <Mail className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={t("common.delete")}
                          onClick={() => setDeleteId(p.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
                {p.confirmation && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={5}
                      className={cn(
                        "pt-0 text-xs whitespace-normal",
                        p.confirmation.status === "failed"
                          ? "text-warning"
                          : "text-muted-foreground",
                      )}
                    >
                      {/* Stays in view and wraps when a phone scrolls the table sideways. */}
                      <div className="sticky left-3.5 -mt-1.5 w-fit max-w-[min(100%,calc(100vw-6rem))] break-words">
                        {confirmationLine(p.confirmation)}
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </CardContent>

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(open) => {
          if (!open) setDeleteId(null);
        }}
        title={t("payment_history.delete_title")}
        description={
          grouped
            ? t("group_payment.delete_description", {
                total: formatCurrency(deleting_payment?.group_total ?? 0, currency),
                invoices: (deleting_payment?.group_invoices ?? [])
                  .map((g) => g.invoice_number)
                  .join(", "),
              })
            : t("payment_history.delete_description")
        }
        confirmLabel={grouped ? t("group_payment.delete_from_all") : t("common.delete")}
        variant="destructive"
        onConfirm={handleDelete}
        loading={deleting}
      />
      <ConfirmDialog
        open={!!sendFor}
        onOpenChange={(open) => {
          if (!open) setSendFor(null);
        }}
        title={sendLabel(sendFor)}
        description={t("payment_confirmation.send_to", { to: recipients.join(", ") })}
        confirmLabel={t("invoices.send")}
        onConfirm={handleSend}
        loading={sending}
      />
    </Card>
  );
}
