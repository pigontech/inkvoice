// Records money that came in on one invoice or on several of one customer. It
// opens with the suggestion of the booking, which nothing records by itself.

import { Loader2, Plus, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmationCheckbox } from "@/components/invoices/ConfirmationCheckbox";
import { FormDialog } from "@/components/shared/FormDialog";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useConfirmationChoice } from "@/hooks/use-confirmation-choice";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency, formatDate, round2 } from "@/lib/utils";
import { type BankTransaction, bankApi, type InvoiceChoice } from "./api";

type Line = InvoiceChoice & { amount: number };

/**
 * Hands the money to the invoices in their order, each up to what it has open.
 * A single one gets all of it: that much arrived, also when it is too much.
 */
function share(invoices: InvoiceChoice[], amount: number): Line[] {
  if (invoices.length === 1) return [{ ...invoices[0], amount }];
  let left = amount;
  return invoices.map((invoice) => {
    const own = Math.min(left, invoice.balance);
    left = round2(left - own);
    return { ...invoice, amount: round2(own) };
  });
}

interface Props {
  transaction: BankTransaction;
  onClose: () => void;
  onBooked: () => void;
}

export function BookDialog({ transaction, onClose, onBooked }: Props) {
  const { t } = useTranslation();
  const { id, amount, currency, date, name, texts } = transaction;
  const [lines, setLines] = useState<Line[]>(transaction.suggestion?.invoices ?? []);
  const [touched, setTouched] = useState(false);
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<InvoiceChoice[] | null>(null);
  const [saving, setSaving] = useState(false);
  const confirmation = useConfirmationChoice();
  const money = (value: number) => formatCurrency(value, currency);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(
      () =>
        bankApi
          .searchInvoices(currency, search)
          .then((invoices) => !stale && setFound(invoices))
          .catch((err: unknown) => toast.error(formatApiError(err, t))),
      search ? 250 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [currency, search, t]);

  const pick = (next: InvoiceChoice[]) => {
    setTouched(true);
    setLines(share(next, amount));
  };
  const setAmount = (invoiceId: string, value: number) => {
    if (lines.some((line) => line.id === invoiceId && line.amount === value)) return;
    setTouched(true);
    setLines(lines.map((line) => (line.id === invoiceId ? { ...line, amount: value } : line)));
  };

  // A payment for several invoices has one payer.
  const choices = found?.filter(
    (invoice) =>
      !lines.some((line) => line.id === invoice.id) &&
      (!lines.length || lines[0].customer_id === invoice.customer_id),
  );
  const used = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  const rest = round2(amount - used);
  const over = lines.length === 1 ? round2(lines[0].amount - lines[0].balance) : 0;
  const tooMuch = lines.length > 1 && lines.some((line) => line.amount > line.balance);
  const ready = lines.length > 0 && lines.every((line) => line.amount > 0) && rest >= 0 && !tooMuch;

  const book = async () => {
    setSaving(true);
    try {
      await bankApi.book(
        id,
        lines.map((line) => ({ invoice_id: line.id, amount: line.amount })),
        confirmation.value,
      );
      toast.success(t(lines.length > 1 ? "group_payment.recorded" : "record_payment.recorded"), {
        description: confirmation.value ? t("payment_confirmation.toast_background") : undefined,
      });
      onBooked();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(open) => !open && onClose()} dirty={touched && !saving}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("invoices.record_payment")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="rounded-md bg-muted px-3 py-2.5 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                {name ?? texts[0]}
              </span>
              <span className="shrink-0 font-semibold tabular-nums">{money(amount)}</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {[formatDate(date), ...(name ? texts : texts.slice(1))].join(" · ")}
            </p>
          </div>

          {lines.length > 0 && (
            <ul className="divide-y rounded-md border">
              {lines.map((line) => (
                <li key={line.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <InvoiceText invoice={line} />
                  <div className="w-32 shrink-0">
                    <MoneyInput
                      aria-label={t("group_payment.amount_for", { number: line.invoice_number })}
                      currency={currency}
                      value={line.amount}
                      min={0}
                      onValueChange={(value) => setAmount(line.id, value)}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("bank_import.remove", { number: line.invoice_number })}
                    onClick={() => pick(lines.filter((other) => other.id !== line.id))}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-1 text-xs" aria-live="polite">
            {over > 0 && rest >= 0 && (
              <p className="text-warning">{t("bank_import.over", { amount: money(over) })}</p>
            )}
            {tooMuch && <p className="text-warning">{t("bank_import.too_much")}</p>}
            {lines.length > 0 && rest > 0 && (
              <p className="text-warning">{t("bank_import.rest", { amount: money(rest) })}</p>
            )}
            {rest < 0 && (
              <p className="text-destructive">
                {t("bank_import.more_than_booked", { amount: money(-rest) })}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="search"
                className="pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label={t("bank_import.search")}
                placeholder={t("bank_import.search")}
              />
            </div>
            {!choices ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : choices.length > 0 ? (
              <ul className="max-h-56 divide-y overflow-y-auto rounded-md border">
                {choices.map((invoice) => (
                  <li key={invoice.id}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent"
                      onClick={() => {
                        pick([...lines, invoice]);
                        setSearch("");
                      }}
                    >
                      <InvoiceText invoice={invoice} />
                      <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              (!lines.length || search) && (
                <p className="text-sm text-muted-foreground">
                  {t("bank_import.no_invoice_found", { currency })}
                </p>
              )
            )}
            <p className="text-xs text-muted-foreground">{t("bank_import.one_customer")}</p>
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
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={book} disabled={!ready || saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("record_payment.record")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}

/** An invoice's number and customer, and what it has open. */
function InvoiceText({ invoice }: { invoice: InvoiceChoice }) {
  const { t } = useTranslation();
  const { invoice_number, customer_name, currency, balance, due_date } = invoice;
  return (
    <span className="min-w-0 flex-1">
      <span className="block font-medium">
        {invoice_number}
        {customer_name && <span className="font-normal"> · {customer_name}</span>}
      </span>
      <span className="block text-xs text-muted-foreground">
        {t("group_payment.owes", { amount: formatCurrency(balance, currency) })}
        {due_date && ` · ${t("bank_import.due", { date: formatDate(due_date) })}`}
      </span>
    </span>
  );
}
