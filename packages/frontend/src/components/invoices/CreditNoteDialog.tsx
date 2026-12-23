import { Info, Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ChoiceChips } from "@/components/invoice-form/ChoiceChips";
import { computeTotals, editablePrices, type TaxRounding } from "@/components/invoice-form/totals";
import { FormDialog } from "@/components/shared/FormDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import { markdownText } from "@/lib/document-markdown";
import { creditLimitText, formatApiError } from "@/lib/format-api-error";
import { isItem, type LineKind } from "@/lib/line-kinds";
import { formatUnitPrice } from "@/lib/unit-price";
import { formatCurrency, round2 } from "@/lib/utils";

interface InvoiceLine {
  id: string;
  description: string;
  quantity: number;
  unit_price: number;
  tax_id?: string | null;
  tax_rate: number;
  kind?: LineKind;
  /** A combined tax's parts. */
  taxes?: { tax_id: string | null; tax_rate: number }[];
}

interface CreditNoteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: {
    id: string;
    invoice_number: string;
    currency: string;
    total: number;
    items: InvoiceLine[];
    discount_type?: string | null;
    discount_value?: number | null;
    prices_include_tax?: number | boolean | null;
    tax_rounding?: TaxRounding;
    markdown?: number;
  };
  /** The invoice's credit notes, drafts too: all of them together can't be more than the invoice. */
  existing: { total: number; status: string }[];
  onCreated: (creditNote: { id: string; invoice_number: string }) => void;
}

/**
 * Asks what to credit before a credit note exists: the whole invoice or some
 * of its lines (each up to its invoiced quantity), with an optional reason
 * that is printed on the credit note.
 */
export function CreditNoteDialog({
  open,
  onOpenChange,
  invoice,
  existing,
  onCreated,
}: CreditNoteDialogProps) {
  const { t } = useTranslation();
  const scopeId = useId();
  const reasonId = useId();
  const [scope, setScope] = useState<"full" | "lines">("full");
  // Quantity to credit per line; a line is chosen when it has an entry.
  const [chosen, setChosen] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const dirty = scope !== "full" || Object.keys(chosen).length > 0 || reason.trim() !== "";

  useEffect(() => {
    if (open) {
      setScope("full");
      setChosen({});
      setReason("");
    }
  }, [open]);

  const money = (n: number) => formatCurrency(n, invoice.currency);
  const items = invoice.items.filter(isItem);
  const lines =
    scope === "full"
      ? items.map((item) => ({ item, quantity: item.quantity }))
      : items
          .filter((item) => chosen[item.id] !== undefined)
          .map((item) => ({ item, quantity: chosen[item.id] }));

  // A fixed discount shrinks with the credited share, as the server does it.
  let discountValue = invoice.discount_value ?? 0;
  if (scope === "lines" && invoice.discount_type === "amount" && discountValue) {
    const net = (rows: { item: InvoiceLine; quantity: number }[]) =>
      rows.reduce((sum, r) => sum + Math.abs(r.quantity * r.item.unit_price), 0);
    const full = net(items.map((item) => ({ item, quantity: item.quantity })));
    discountValue = full > 0 ? round2(discountValue * (net(lines) / full)) : 0;
  }
  // Tax-inclusive lines are priced from their gross prices, as the server does it.
  const inclusive = !!invoice.prices_include_tax;
  const totals = computeTotals(
    editablePrices(
      lines.map(({ item, quantity }) => ({
        quantity,
        unit_price: item.unit_price,
        tax_id: item.tax_id ?? "",
        tax_rate: item.tax_rate,
        taxes: (item.taxes ?? []).map((tax) => ({
          tax_id: tax.tax_id ?? "",
          tax_rate: tax.tax_rate,
        })),
      })),
      inclusive,
    ),
    inclusive,
    invoice.discount_type ?? "",
    discountValue,
    // The credit note is rounded like the invoice, so it reverses what was charged.
    invoice.tax_rounding,
  );
  // In full it is the invoice's own total, which its lines can miss by a cent: the last instalment
  // of a quote takes the odd cents of the others.
  const total = scope === "full" ? invoice.total : totals.total;

  const live = existing.filter((cn) => cn.status !== "voided");
  const left = Math.max(0, round2(live.reduce((sum, cn) => sum + cn.total, invoice.total)));
  // Lines can still be changed to what is left, so for those the server says when it is too much.
  const tooMuch = live.length > 0 && (left === 0 || (scope === "full" && left < invoice.total));
  const badQuantity = lines.some(
    ({ item, quantity }) => !(quantity > 0) || quantity > Math.abs(item.quantity),
  );
  const canCreate = lines.length > 0 && !badQuantity && !tooMuch && !saving;

  const toggle = (item: InvoiceLine, on: boolean) =>
    setChosen((c) => {
      const next = { ...c };
      if (on) next[item.id] = Math.abs(item.quantity);
      else delete next[item.id];
      return next;
    });

  const create = async () => {
    setSaving(true);
    try {
      const body = {
        reason: reason.trim() || undefined,
        items:
          scope === "lines"
            ? lines.map(({ item, quantity }) => ({ item_id: item.id, quantity }))
            : undefined,
      };
      const res = await api.createCreditNote(invoice.id, body);
      onCreated(res.data);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => !saving && onOpenChange(o)}
      dirty={dirty && !saving}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("credit_note_dialog.title")}</DialogTitle>
          <DialogDescription>
            {t("credit_note_dialog.description", { number: invoice.invoice_number })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {live.length > 0 && (
            <p className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              {creditLimitText(left, invoice.currency, t)}
            </p>
          )}

          <div className="space-y-1.5">
            <p id={scopeId} className="text-sm font-medium">
              {t("credit_note_dialog.what")}
            </p>
            <ChoiceChips
              labelledBy={scopeId}
              value={scope}
              onChange={(v) => setScope(v as "full" | "lines")}
              choices={[
                { value: "full", label: t("credit_note_dialog.whole_invoice") },
                { value: "lines", label: t("credit_note_dialog.some_lines") },
              ]}
            />
          </div>

          {scope === "lines" && (
            <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
              {items.map((item) => {
                const name = invoice.markdown ? markdownText(item.description) : item.description;
                const on = chosen[item.id] !== undefined;
                const boxId = `cn-line-${item.id}`;
                return (
                  <li key={item.id} className="flex items-center gap-3 px-3 py-2">
                    <Checkbox
                      id={boxId}
                      checked={on}
                      onCheckedChange={(checked) => toggle(item, checked)}
                    />
                    <Label htmlFor={boxId} className="min-w-0 flex-1 cursor-pointer font-normal">
                      <span className="block truncate">{name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t("credit_note_dialog.line_detail", {
                          quantity: Math.abs(item.quantity),
                          price: formatUnitPrice(
                            { ...item, unit_price: Math.abs(item.unit_price) },
                            invoice.currency,
                            inclusive,
                          ),
                        })}
                      </span>
                    </Label>
                    {on && (
                      <NumberInput
                        className="h-8 w-20 text-right"
                        aria-label={t("credit_note_dialog.quantity_for", {
                          line: name,
                        })}
                        aria-invalid={
                          !(chosen[item.id] > 0) || chosen[item.id] > Math.abs(item.quantity)
                        }
                        value={chosen[item.id]}
                        min={0}
                        max={Math.abs(item.quantity)}
                        onValueChange={(v) => setChosen((c) => ({ ...c, [item.id]: v }))}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="space-y-1.5">
            <Label htmlFor={reasonId}>{t("credit_note_dialog.reason")}</Label>
            <Textarea
              id={reasonId}
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("credit_note_dialog.reason_placeholder")}
            />
            <p className="text-xs text-muted-foreground">{t("credit_note_dialog.reason_hint")}</p>
          </div>

          <div className="flex items-baseline justify-between border-t pt-3">
            <span className="text-sm text-muted-foreground">{t("credit_note_dialog.total")}</span>
            <span className="text-base font-semibold tabular-nums">
              {money(lines.length ? -Math.abs(total) : 0)}
            </span>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={create} disabled={!canCreate}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {t("invoices.create_credit_note")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
