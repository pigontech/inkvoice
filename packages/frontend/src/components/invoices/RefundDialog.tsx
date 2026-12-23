import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { PaymentMethodField } from "@/components/invoices/PaymentMethodField";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  creditNote: {
    id: string;
    invoice_number: string;
    issue_date: string;
    currency: string;
    /** What goes back to the customer. The server works it out. */
    refundable_amount: number;
    /** The card fee that was paid on its invoice, and the part that goes back too. */
    card_fee_refund?: { fee: number; share: number } | null;
  };
  onSuccess: () => void;
}

/** Says that a part of the card fee goes back with a credit note; nothing where there was none. */
export function CardFeeRefund({
  refund,
  currency,
}: {
  refund?: { fee: number; share: number } | null;
  currency: string;
}) {
  const { t } = useTranslation();
  if (!refund || refund.share <= 0) return null;
  return (
    <p className="text-sm">
      {t("card_fee.refund", {
        fee: formatCurrency(refund.fee, currency),
        share: formatCurrency(refund.share, currency),
      })}
    </p>
  );
}

/** Marks a credit note as paid once its money went back to the customer, with the day it did and how. */
export function RefundDialog({ open, onOpenChange, creditNote, onSuccess }: Props) {
  const { t } = useTranslation();
  const [date, setDate] = useState(todayIso());
  const [method, setMethod] = useState("bank_transfer");
  const [saving, setSaving] = useState(false);
  const { dirty, markSaved } = useDirty({ date, method });

  useEffect(() => {
    if (open) {
      const initial = { date: todayIso(), method: "bank_transfer" };
      setDate(initial.date);
      setMethod(initial.method);
      markSaved(initial);
    }
  }, [open, markSaved]);

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await api.markRefunded(creditNote.id, date, method || undefined);
      toast.success(t("refund.toast", { number: creditNote.invoice_number }));
      onOpenChange(false);
      onSuccess();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={dirty && !saving}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("refund.mark")}</DialogTitle>
          <DialogDescription>
            {t("refund.description", {
              amount: formatCurrency(creditNote.refundable_amount, creditNote.currency),
              number: creditNote.invoice_number,
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <CardFeeRefund refund={creditNote.card_fee_refund} currency={creditNote.currency} />
          <FormField label={t("refund.date")}>
            <DatePicker
              value={date}
              min={creditNote.issue_date}
              max={todayIso()}
              presets={["today", "yesterday"]}
              onChange={setDate}
            />
          </FormField>
          <PaymentMethodField value={method} onChange={setMethod} withoutCredit refund />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("refund.mark")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
