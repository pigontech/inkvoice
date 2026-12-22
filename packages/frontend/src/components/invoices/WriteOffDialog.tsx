import { Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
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
import { Textarea } from "@/components/ui/textarea";
import { useDirty } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";
import { todayIso } from "@/lib/date";
import { formatApiError } from "@/lib/format-api-error";
import { cn, formatCurrency } from "@/lib/utils";
import { canBeSmallDifference, suggestedWriteOffKind, type WriteOffKind } from "@/lib/write-off";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: {
    id: string;
    invoice_number: string;
    issue_date: string;
    currency: string;
    total: number;
    amount_paid: number;
    open_amount: number;
  };
  onSuccess: () => void;
}

/** Writes off all that is open on an invoice, once it is clear which of the two kinds it is. */
export function WriteOffDialog({ open, onOpenChange, invoice, onSuccess }: Props) {
  const { t } = useTranslation();
  const kindName = useId();
  const suggested = suggestedWriteOffKind(invoice);
  const [kind, setKind] = useState<WriteOffKind>(suggested);
  const [date, setDate] = useState(todayIso());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const { dirty, markSaved } = useDirty({ kind, date, note });

  useEffect(() => {
    if (open) {
      const initial = { kind: suggested, date: todayIso(), note: "" };
      setKind(initial.kind);
      setDate(initial.date);
      setNote(initial.note);
      markSaved(initial);
    }
  }, [open, suggested, markSaved]);

  const choices = [
    {
      value: "small_difference" as const,
      hint: canBeSmallDifference(invoice)
        ? t("write_off.small_difference_hint")
        : t("write_off.small_difference_off"),
      disabled: !canBeSmallDifference(invoice),
    },
    { value: "bad_debt" as const, hint: t("write_off.bad_debt_hint"), disabled: false },
  ];

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await api.writeOffInvoice(invoice.id, { kind, date, note: note.trim() || undefined });
      toast.success(t("invoices.toast_written_off", { number: invoice.invoice_number }));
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
          <DialogTitle>{t("write_off.title")}</DialogTitle>
          <DialogDescription>
            {t("write_off.description", {
              amount: formatCurrency(invoice.open_amount, invoice.currency),
              number: invoice.invoice_number,
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <FormField label={t("write_off.kind")} group>
            <div className="grid gap-1.5">
              {choices.map((choice) => (
                <label
                  key={choice.value}
                  className={cn(
                    "flex items-start gap-3 rounded-md border px-3 py-2 transition-colors",
                    "has-[:checked]:border-primary has-[:checked]:bg-primary/5",
                    "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
                    choice.disabled ? "cursor-not-allowed" : "cursor-pointer hover:bg-accent/50",
                  )}
                >
                  <input
                    type="radio"
                    name={kindName}
                    value={choice.value}
                    checked={kind === choice.value}
                    onChange={() => setKind(choice.value)}
                    disabled={choice.disabled}
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span className="min-w-0">
                    {/* Dim the choice, not the note that says why it is off. */}
                    <span
                      className={cn(
                        "block text-sm font-medium leading-5",
                        choice.disabled && "opacity-50",
                      )}
                    >
                      {t(`write_off.${choice.value}`)}
                    </span>
                    <span className="block text-xs text-muted-foreground">{choice.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </FormField>
          <FormField label={t("write_off.date")}>
            <DatePicker
              value={date}
              min={invoice.issue_date}
              max={todayIso()}
              presets={["today", "yesterday"]}
              onChange={setDate}
            />
          </FormField>
          <FormField label={t("write_off.note")} hint={t("write_off.note_hint")}>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder={t("common.optional")}
            />
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("invoices.write_off")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
