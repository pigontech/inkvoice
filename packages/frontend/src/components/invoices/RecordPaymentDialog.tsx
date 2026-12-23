import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { toastPayment } from "@/lib/payment-confirmation";
import type { DiscountOffer } from "@/lib/portal-payment";
import { formatCurrency, formatDate, round2 } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoiceId: string;
  balanceDue: number;
  currency: string;
  /** The early-payment discount the invoice offered its customer: what it says counts. */
  offer?: DiscountOffer | null;
  /** The discount set on an invoice that says nothing of it, when configured. */
  cashDiscount?: {
    type: string | null;
    value: number;
    days: number;
    issueDate: string;
  } | null;
  /** Who the invoice's emails go to. */
  recipients: string[];
  onSuccess: () => void;
}

function addDaysIso(from: string, days: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().split("T")[0];
}

export function RecordPaymentDialog({
  open,
  onOpenChange,
  invoiceId,
  balanceDue,
  currency,
  offer = null,
  cashDiscount = null,
  recipients,
  onSuccess,
}: Props) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState(balanceDue);
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [applyDiscount, setApplyDiscount] = useState(false);
  const [loading, setLoading] = useState(false);
  const [amountError, setAmountError] = useState("");
  // Customer credit used up is no money received.
  const confirmation = useConfirmationChoice(recipients, method !== "credit");
  const { reset: resetConfirmation } = confirmation;
  const { dirty, markSaved } = useDirty({ amount, paymentDate, reference, notes, applyDiscount });

  const discountInfo = useMemo(() => {
    if (offer) {
      return {
        available: offer.to_pay > 0 && offer.to_pay < balanceDue,
        amount: round2(balanceDue - offer.to_pay),
        deadline: offer.until,
      };
    }
    if (!cashDiscount || !cashDiscount.type || cashDiscount.days <= 0) {
      return { available: false, amount: 0, deadline: null };
    }
    const amount =
      cashDiscount.type === "amount"
        ? Math.min(cashDiscount.value, balanceDue)
        : round2((balanceDue * cashDiscount.value) / 100);
    return {
      available: balanceDue > 0,
      amount,
      deadline: addDaysIso(cashDiscount.issueDate, cashDiscount.days),
    };
  }, [offer, cashDiscount, balanceDue]);

  const eligibleOn = (day: string) =>
    discountInfo.available && !!discountInfo.deadline && day <= discountInfo.deadline;
  const discountEligible = eligibleOn(paymentDate);

  useEffect(() => {
    if (open) {
      const initial = {
        amount: balanceDue,
        paymentDate: todayIso(),
        reference: "",
        notes: "",
        applyDiscount: false,
      };
      setAmount(initial.amount);
      setPaymentDate(initial.paymentDate);
      setReference(initial.reference);
      setNotes(initial.notes);
      setApplyDiscount(initial.applyDiscount);
      setAmountError("");
      markSaved(initial);
      resetConfirmation();
    }
  }, [open, balanceDue, markSaved, resetConfirmation]);

  const reducedAmount = round2(Math.max(0, balanceDue - discountInfo.amount));

  const handleToggleDiscount = (checked: boolean) => {
    setApplyDiscount(checked);
    setAmount(checked ? reducedAmount : balanceDue);
  };

  const handleSubmit = async () => {
    if (!amount || amount <= 0) {
      setAmountError(t("record_payment.amount_error"));
      return;
    }
    setLoading(true);
    try {
      const res = await api.recordPayment(invoiceId, {
        amount,
        payment_date: paymentDate,
        method,
        reference: reference || undefined,
        notes: notes || undefined,
        // Without the discount an offer is turned down, whatever the amount.
        apply_cash_discount: applyDiscount || (offer ? false : undefined),
        send_confirmation: confirmation.value,
      });
      toastPayment(t("record_payment.recorded"), res.confirmation, t);
      onOpenChange(false);
      onSuccess();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={dirty && !loading}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("record_payment.title")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <FormField
            label={t("record_payment.amount")}
            hint={t("record_payment.balance_due", { amount: formatCurrency(balanceDue, currency) })}
            error={amountError || undefined}
          >
            <MoneyInput
              currency={currency}
              value={amount}
              min={0.01}
              live
              onValueChange={(v) => {
                setAmount(v);
                if (v > 0) setAmountError("");
                // Exactly what the invoice asked for: the customer takes the offer.
                if (offer) setApplyDiscount(discountEligible && v === reducedAmount);
              }}
            />
            {amount > balanceDue && (
              <p className="text-xs text-warning mt-1">{t("record_payment.exceeds_balance")}</p>
            )}
          </FormField>
          <FormField label={t("record_payment.payment_date")}>
            <DatePicker
              value={paymentDate}
              presets={["today", "yesterday"]}
              onChange={(nextDate) => {
                setPaymentDate(nextDate);
                // The amount is what came in, so it stays when only the day is too late.
                if (offer) setApplyDiscount(eligibleOn(nextDate) && amount === reducedAmount);
                else if (applyDiscount && !eligibleOn(nextDate)) handleToggleDiscount(false);
              }}
            />
          </FormField>
          {discountInfo.available && discountInfo.deadline && (
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={applyDiscount}
                disabled={!discountEligible}
                onCheckedChange={handleToggleDiscount}
              />
              <span>
                <span className="font-medium">{t("record_payment.apply_cash_discount")}</span>{" "}
                <span className="text-xs text-muted-foreground">
                  {t("record_payment.cash_discount_detail", {
                    amount: formatCurrency(discountInfo.amount, currency),
                    deadline: formatDate(discountInfo.deadline),
                  })}
                  {!discountEligible && ` · ${t("record_payment.cash_discount_expired")}`}
                </span>
              </span>
            </label>
          )}
          <FormField label={t("record_payment.method")}>
            <NativeSelect value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="bank_transfer">{t("record_payment.method_bank")}</option>
              <option value="cash">{t("record_payment.method_cash")}</option>
              <option value="card">{t("record_payment.method_card")}</option>
              <option value="check">{t("record_payment.method_check")}</option>
              <option value="credit">{t("record_payment.method_credit")}</option>
              <option value="other">{t("record_payment.method_other")}</option>
            </NativeSelect>
          </FormField>
          <FormField label={t("record_payment.reference")}>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder={t("common.optional")}
            />
          </FormField>
          <FormField label={t("record_payment.notes")}>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder={t("common.optional")}
            />
          </FormField>
          {confirmation.offered && (
            <ConfirmationCheckbox
              recipients={recipients}
              checked={confirmation.checked}
              onChange={confirmation.setChecked}
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={loading}>
            {loading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("record_payment.record")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
