import { Layers, Loader2 } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { useInvoiceNumberLabel } from "@/components/invoices/InvoiceNumber";
import { CustomerCombobox } from "@/components/shared/CustomerCombobox";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { formatCurrency, formatDate } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Customer of the invoice the action was launched from; preselected. */
  defaultCustomerId: string | null;
  /** The draft the action was launched from; ticked once the list loads. */
  currentInvoiceId?: string;
  /** Called with the id of the new consolidated draft. */
  onConsolidated: (invoiceId: string) => void;
}

export function ConsolidateInvoiceDialog({
  open,
  onOpenChange,
  defaultCustomerId,
  currentInvoiceId,
  onConsolidated,
}: Props) {
  const { t } = useTranslation();
  const plural = usePlural();
  const numberLabel = useInvoiceNumberLabel();
  const customerFieldId = useId();
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<any[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCustomerId(defaultCustomerId);
    setSelected(new Set());
  }, [open, defaultCustomerId]);

  const loadDrafts = useCallback(
    (customer: string | null) => {
      setDrafts([]);
      if (!customer) return;
      setLoading(true);
      api
        .listInvoices({ status: "draft", type: "invoice", customer_id: customer, limit: "100" })
        .then((r) => {
          const items: any[] = (r.data as any).items || [];
          setDrafts(items);
          // Start with the draft the action was launched from.
          if (currentInvoiceId && items.some((d) => d.id === currentInvoiceId)) {
            setSelected((prev) => (prev.size === 0 ? new Set([currentInvoiceId]) : prev));
          }
        })
        .catch(() => setDrafts([]))
        .finally(() => setLoading(false));
    },
    [currentInvoiceId],
  );

  useEffect(() => {
    if (open) loadDrafts(customerId);
  }, [open, customerId, loadDrafts]);

  const toggle = (id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const chosen = drafts.filter((d) => selected.has(d.id));
  // Only a discount in percent that every draft has stays.
  const discountLost =
    chosen.some((d) => d.discount_amount) &&
    !chosen.every(
      (d) => d.discount_type === "percentage" && d.discount_value === chosen[0].discount_value,
    );

  const handleConsolidate = async () => {
    if (!customerId || selected.size < 2) return;
    setSaving(true);
    try {
      const res = await api.consolidateInvoices({
        customer_id: customerId,
        // The merged invoice starts with the oldest work; the list has the newest first.
        invoice_ids: [...chosen]
          .reverse()
          .sort((a, b) => a.issue_date.localeCompare(b.issue_date))
          .map((d) => d.id),
      });
      toast.success(t("invoices.consolidated"));
      onOpenChange(false);
      onConsolidated(res.data.id);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-4 w-4" /> {t("invoices.consolidate")}
          </DialogTitle>
        </DialogHeader>
        {/* min-w-0: a long customer name is cut, instead of making the dialog wider. */}
        <div className="min-w-0 space-y-4 py-2">
          <div className="space-y-1.5">
            <label htmlFor={customerFieldId} className="block text-sm font-medium">
              {t("invoices.customer")}
            </label>
            <CustomerCombobox
              id={customerFieldId}
              value={customerId ?? ""}
              onChange={(id) => {
                if (id === customerId) return;
                setCustomerId(id || null);
                setSelected(new Set());
              }}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium">
                {t("invoices.consolidate_source_invoices")}
              </span>
              <span className="text-xs text-muted-foreground">
                {plural("common.selected", selected.size)}
              </span>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-lg border">
              {loading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : drafts.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {t("invoices.no_drafts_to_consolidate")}
                </p>
              ) : (
                drafts.map((d) => (
                  <label
                    key={d.id}
                    htmlFor={`consolidate-${d.id}`}
                    className="flex items-center gap-3 border-b px-3 py-2 last:border-b-0 hover:bg-accent/50 cursor-pointer"
                  >
                    <Checkbox
                      id={`consolidate-${d.id}`}
                      checked={selected.has(d.id)}
                      onCheckedChange={(checked) => toggle(d.id, checked === true)}
                    />
                    <span className="text-sm font-medium truncate">
                      {numberLabel(d.invoice_number)}
                    </span>
                    {/* Drafts have no number yet: the date tells them apart, here and on the PDF. */}
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatDate(d.issue_date)}
                    </span>
                    <span className="ml-auto shrink-0 text-sm tabular-nums font-medium">
                      {formatCurrency(d.total, d.currency)}
                    </span>
                  </label>
                ))
              )}
            </div>
            <p className="text-xs text-muted-foreground">{t("invoices.consolidate_hint")}</p>
            {discountLost && (
              <p className="rounded-md bg-warning-soft p-3 text-xs text-warning">
                {t("invoices.consolidate_discount_lost")}
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleConsolidate} disabled={saving || selected.size < 2 || !customerId}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("invoices.consolidate_action")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
