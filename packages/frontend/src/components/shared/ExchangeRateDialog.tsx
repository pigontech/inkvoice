import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { ExchangeRateField } from "@/components/shared/ExchangeRateField";
import { FormDialog } from "@/components/shared/FormDialog";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** What gets the rate, and what stays as it is. */
  description: string;
  currency: string;
  baseCurrency: string;
  /** The rate so far. At 1 the dialog starts with the one the server knows. */
  rate: number;
  /** Shown in the base currency as the rate is typed. */
  amount?: number;
  onSave: (rate: number) => Promise<void>;
}

/** Asks for the rate of documents that are out already. */
export function ExchangeRateDialog({
  open,
  onOpenChange,
  title,
  description,
  currency,
  baseCurrency,
  rate,
  amount,
  onSave,
}: Props) {
  const { t } = useTranslation();
  const [value, setValue] = useState(rate);
  const [start, setStart] = useState(rate);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setValue(rate);
    setStart(rate);
    if (rate !== 1) return;
    let current = true;
    api
      .getSuggestedRate(currency)
      .then(({ data }) => {
        const suggested = data.rate;
        if (!current || suggested === null) return;
        setValue((typed) => (typed === 1 ? suggested : typed));
        setStart(suggested);
      })
      .catch(() => {
        // It stays 1, and the field says what that means.
      });
    return () => {
      current = false;
    };
  }, [open, rate, currency]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(value);
      onOpenChange(false);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} dirty={value !== start && !saving}>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <ExchangeRateField
              fromCurrency={currency}
              baseCurrency={baseCurrency}
              rate={value}
              onChange={setValue}
              amount={amount}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={saving || !(value > 0) || value === rate}>
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </FormDialog>
  );
}
