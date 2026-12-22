import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, type PayableInvoice } from "@/api/client";
import { DatePicker } from "@/components/shared/DatePicker";
import { FormDialog } from "@/components/shared/FormDialog";
import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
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

/** Hands `received` to the ticked invoices, oldest first, each up to what it still owes. */
function allocate(invoices: PayableInvoice[], selected: Set<string>, received: number) {
  const amounts: Record<string, number> = {};
  let left = round2(received);
  for (const inv of invoices) {
    if (!selected.has(inv.id)) continue;
    const take = Math.max(0, Math.min(left, inv.balance));
    amounts[inv.id] = take;
    left = round2(left - take);
  }
  return amounts;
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
  const [receivedTouched, setReceivedTouched] = useState(false);
  const [received, setReceived] = useState(0);
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [paymentDate, setPaymentDate] = useState(todayIso());
  const [method, setMethod] = useState("check");
  const [reference, setReference] = useState("");
  const [saving, setSaving] = useState(false);
  const idsKey = initialInvoiceIds.join(",");
  const { dirty } = useDirty({ selected: [...selected], received, reference, paymentDate });

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingList(true);
    setInvoices([]);
    setReceivedTouched(false);
    setReference("");
    setPaymentDate(todayIso());
    api
      .listPayableInvoices(customerId, currency)
      .then((res) => {
        if (cancelled) return;
        const picked = new Set(
          res.data.filter((i) => idsKey.split(",").includes(i.id)).map((i) => i.id),
        );
        setInvoices(res.data);
        setSelected(picked);
        // Start from what the picked invoices owe, handed out oldest first.
        const owed = round2(
          res.data.filter((i) => picked.has(i.id)).reduce((n, i) => n + i.balance, 0),
        );
        setReceived(owed);
        setAmounts(allocate(res.data, picked, owed));
      })
      .catch((err: unknown) => toast.error(formatApiError(err, t)))
      .finally(() => !cancelled && setLoadingList(false));
    return () => {
      cancelled = true;
    };
  }, [open, customerId, currency, idsKey, t]);

  const totalOf = (ids: Set<string>) =>
    round2(invoices.filter((i) => ids.has(i.id)).reduce((sum, i) => sum + i.balance, 0));

  const applied = round2(Object.values(amounts).reduce((sum, v) => sum + v, 0));
  const unapplied = round2(received - applied);
  const canRecord = !loadingList && selected.size >= 1 && applied > 0 && unapplied === 0 && !saving;

  // The shares are handed out again only when the ticked invoices or the amount
  // received change. A share typed in by hand stays as typed.
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    // Until the amount received is typed in, it follows what the ticked invoices owe.
    const nextReceived = receivedTouched ? received : totalOf(next);
    setSelected(next);
    setReceived(nextReceived);
    setAmounts(allocate(invoices, next, nextReceived));
  };

  const changeReceived = (value: number) => {
    if (value === received) return;
    setReceivedTouched(true);
    setReceived(value);
    setAmounts(allocate(invoices, selected, value));
  };

  const setAmount = (id: string, value: number) => {
    const inv = invoices.find((i) => i.id === id);
    const capped = Math.min(Math.max(0, value), inv?.balance ?? value);
    if (capped === (amounts[id] ?? 0)) return;
    const next = { ...amounts, [id]: capped };
    // A hand-edited share changes what was received, so the figures stay in step.
    setReceivedTouched(true);
    setAmounts(next);
    setReceived(
      round2(
        Object.entries(next)
          .filter(([k]) => selected.has(k))
          .reduce((n, [, v]) => n + v, 0),
      ),
    );
  };

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await api.recordGroupPayment({
        payment_date: paymentDate,
        method,
        reference: reference || undefined,
        allocations: invoices
          .filter((i) => selected.has(i.id) && (amounts[i.id] ?? 0) > 0)
          .map((i) => ({ invoice_id: i.id, amount: amounts[i.id] })),
      });
      toast.success(t("group_payment.recorded"));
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
              onValueChange={changeReceived}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={t("record_payment.payment_date")}>
              <DatePicker
                value={paymentDate}
                presets={["today", "yesterday"]}
                onChange={setPaymentDate}
              />
            </FormField>
            <FormField label={t("record_payment.method")}>
              <NativeSelect value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="bank_transfer">{t("record_payment.method_bank")}</option>
                <option value="cash">{t("record_payment.method_cash")}</option>
                <option value="card">{t("record_payment.method_card")}</option>
                <option value="check">{t("record_payment.method_check")}</option>
                <option value="other">{t("record_payment.method_other")}</option>
              </NativeSelect>
            </FormField>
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
                          {t("group_payment.owes", {
                            amount: formatCurrency(inv.balance, inv.currency),
                          })}
                        </div>
                      </div>
                      <div className="w-32">
                        {on && (
                          <MoneyInput
                            currency={inv.currency}
                            value={amounts[inv.id] ?? 0}
                            min={0}
                            onValueChange={(v) => setAmount(inv.id, v)}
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
            {unapplied > 0 && (
              <p className="text-xs text-warning">{t("group_payment.unapplied_blocked")}</p>
            )}
          </div>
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
