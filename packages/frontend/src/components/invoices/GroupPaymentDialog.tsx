import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, type PayableInvoice } from "@/api/client";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { PaymentMethodField } from "@/components/invoices/PaymentMethodField";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { changeShare, reducedOn, shareOut, staysOpen, sumOf } from "@/lib/group-payment";
import { formatCurrency, formatDate, round2 } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerId: string;
  /** The currency of the picked invoices; only invoices in it are listed. */
  currency: string;
  /** The invoices picked in the list; they start out ticked. */
  initialInvoiceIds: string[];
  onSuccess: () => void;
}

export function GroupPaymentDialog({
  open,
  onOpenChange,
  customerId,
  currency,
  initialInvoiceIds,
  onSuccess,
}: Props) {
  const { t } = useTranslation();
  const [invoices, setInvoices] = useState<PayableInvoice[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Typed by hand, the amount received stays as it is. A share changed by hand only
  // keeps it from following what the ticked invoices owe.
  const [receivedTyped, setReceivedTyped] = useState(false);
  const [shareChanged, setShareChanged] = useState(false);
  const [received, setReceived] = useState(0);
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const idsKey = initialInvoiceIds.join(",");
  const confirmation = useConfirmationChoice();
  const { reset: resetConfirmation } = confirmation;
  const { dirty, markSaved } = useDirty({
    selected: [...selected],
    received,
    amounts,
    reference,
    paymentDate,
  });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingList(true);
    setReceivedTyped(false);
    setShareChanged(false);
    const today = todayIso();
    setReference("");
    setPaymentDate(today);
    setMethod("bank_transfer");
    resetConfirmation();
    const fill = (list: PayableInvoice[], picked: Set<string>) => {
      // Start from what the picked invoices owe.
      const owed = round2(list.filter((i) => picked.has(i.id)).reduce((n, i) => n + i.balance, 0));
      const shares = shareOut(list, picked, owed, today);
      setInvoices(list);
      setSelected(picked);
      setReceived(owed);
      setAmounts(shares);
      markSaved({
        selected: [...picked],
        received: owed,
        amounts: shares,
        reference: "",
        paymentDate: today,
      });
    };
    fill([], new Set());
    api
      .listPayableInvoices(customerId, currency)
      .then((res) => {
        if (cancelled) return;
        const picked = new Set(
          res.data.filter((i) => idsKey.split(",").includes(i.id)).map((i) => i.id),
        );
        fill(res.data, picked);
      })
      .catch((err: unknown) => toast.error(formatApiError(err, t)))
      .finally(() => !cancelled && setLoadingList(false));
    return () => {
      cancelled = true;
    };
  }, [open, customerId, currency, idsKey, t, markSaved, resetConfirmation]);

  const totalOf = (ids: Set<string>) =>
    round2(invoices.filter((i) => ids.has(i.id)).reduce((sum, i) => sum + i.balance, 0));

  const applied = sumOf(amounts);
  const unapplied = round2(received - applied);
  const canRecord = !loadingList && selected.size >= 1 && applied > 0 && unapplied === 0 && !saving;

  // The shares are handed out again only when the ticked invoices or the amount
  // received change. A share typed in by hand stays as typed.
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    const nextReceived = receivedTyped || shareChanged ? received : totalOf(next);
    setSelected(next);
    setReceived(nextReceived);
    setAmounts(shareOut(invoices, next, nextReceived, paymentDate));
  };

  const changeReceived = (value: number) => {
    if (value === received) return;
    setReceived(value);
    setAmounts(shareOut(invoices, selected, value, paymentDate));
  };

  // The day decides which discounts still count. Shares typed in by hand stay.
  const changeDate = (day: string) => {
    const before = shareOut(invoices, selected, received, paymentDate);
    if ([...selected].every((id) => before[id] === amounts[id])) {
      setAmounts(shareOut(invoices, selected, received, day));
    }
    setPaymentDate(day);
  };

  const setAmount = (invoice: PayableInvoice, value: number) => {
    const next = changeShare({ shares: amounts, received, typed: receivedTyped }, invoice, value);
    if (next.shares[invoice.id] === (amounts[invoice.id] ?? 0)) return;
    setShareChanged(true);
    setAmounts(next.shares);
    setReceived(next.received);
  };

  const handleSubmit = async () => {
    setSaving(true);
    const allocations = invoices
      .filter((i) => selected.has(i.id) && (amounts[i.id] ?? 0) > 0)
      .map((i) => ({ invoice_id: i.id, amount: amounts[i.id] }));
    try {
      await api.recordGroupPayment({
        payment_date: paymentDate,
        method,
        reference: reference || undefined,
        allocations,
        send_confirmation: confirmation.value,
      });
      toast.success(
        t(allocations.length > 1 ? "group_payment.recorded" : "record_payment.recorded"),
        {
          description: confirmation.value ? t("payment_confirmation.toast_background") : undefined,
        },
      );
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
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("invoices.record_payment")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <FormField label={t("group_payment.received")} hint={t("group_payment.received_hint")}>
            <MoneyInput
              currency={currency}
              value={received}
              min={0}
              disabled={loadingList}
              // Also for the amount that is there already: typing it again is a choice.
              onInput={() => setReceivedTyped(true)}
              onValueChange={changeReceived}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t("record_payment.payment_date")}>
              <DatePicker
                value={paymentDate}
                presets={["today", "yesterday"]}
                onChange={changeDate}
              />
            </FormField>
            <PaymentMethodField value={method} onChange={setMethod} withoutCredit />
          </div>
          <FormField label={t("record_payment.reference")}>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder={t("common.optional")}
            />
          </FormField>

          <div>
            <p className="mb-2 text-sm font-medium">{t("group_payment.invoices")}</p>
            {loadingList ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : invoices.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("group_payment.none")}</p>
            ) : (
              <ul className="divide-y rounded-md border">
                {invoices.map((inv) => {
                  const on = selected.has(inv.id);
                  const reduced = reducedOn(inv, paymentDate);
                  const left = on ? staysOpen(inv, amounts[inv.id] ?? 0, paymentDate) : 0;
                  const money = (amount: number) => formatCurrency(amount, inv.currency);
                  return (
                    <li key={inv.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <Checkbox
                        checked={on}
                        onCheckedChange={(v) => toggle(inv.id, v === true)}
                        aria-label={inv.invoice_number}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium">{inv.invoice_number}</div>
                        <div className="text-xs text-muted-foreground">
                          {formatDate(inv.issue_date)} ·{" "}
                          {t("group_payment.owes", { amount: money(inv.balance) })}
                        </div>
                        {reduced !== null && (
                          <div className="text-xs text-muted-foreground">
                            {on && amounts[inv.id] === reduced
                              ? t("group_payment.discount", {
                                  amount: money(round2(inv.balance - reduced)),
                                })
                              : t("group_payment.offer", {
                                  amount: money(reduced),
                                  date: formatDate(inv.reduced_until ?? ""),
                                })}
                          </div>
                        )}
                        {left > 0 && (
                          <div className="text-xs text-warning">
                            {t("group_payment.stays_open", { amount: money(left) })}
                          </div>
                        )}
                      </div>
                      <div className="w-32">
                        {on && (
                          <MoneyInput
                            aria-label={t("group_payment.amount_for", {
                              number: inv.invoice_number,
                            })}
                            currency={inv.currency}
                            value={amounts[inv.id] ?? 0}
                            min={0}
                            onValueChange={(v) => setAmount(inv, v)}
                          />
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="space-y-1 text-sm" aria-live="polite">
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("group_payment.applied")}</span>
              <span className="tabular-nums">{formatCurrency(applied, currency)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">{t("group_payment.unapplied")}</span>
              <span className={`tabular-nums ${unapplied !== 0 ? "text-warning" : ""}`}>
                {formatCurrency(unapplied, currency)}
              </span>
            </div>
            {unapplied !== 0 && (
              <p className="text-xs text-warning">
                {t(unapplied > 0 ? "group_payment.unapplied_blocked" : "group_payment.overapplied")}
              </p>
            )}
          </div>
          {confirmation.offered && (
            <ConfirmationCheckbox
              label={t("group_payment.confirm")}
              checked={confirmation.checked}
              onChange={confirmation.setChecked}
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={!canRecord}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("record_payment.record")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
