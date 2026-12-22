import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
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
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: { id: string; invoice_number: string };
  onSuccess: () => void;
}

/** Marks an invoice the customer contests, with a note on what it is about. */
export function DisputeDialog({ open, onOpenChange, invoice, onSuccess }: Props) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setNote("");
  }, [open]);

  const handleSubmit = async () => {
    setSaving(true);
    try {
      await api.disputeInvoice(invoice.id, note.trim() || undefined);
      toast.success(t("invoices.toast_disputed", { number: invoice.invoice_number }));
      onOpenChange(false);
      onSuccess();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={note.trim() !== "" && !saving}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("invoices.mark_disputed")}</DialogTitle>
          <DialogDescription>
            {t("dispute.description", { number: invoice.invoice_number })}
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <FormField label={t("dispute.note")} hint={t("dispute.note_hint")}>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={500}
              placeholder={t("dispute.note_placeholder")}
            />
          </FormField>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handleSubmit} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {t("invoices.mark_disputed")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </FormDialog>
  );
}
