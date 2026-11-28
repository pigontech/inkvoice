import { PAYMENT_TERM_PRESETS, paymentTermsToDays } from "@/components/shared/PaymentTermsPicker";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface DuePickerProps {
  /** The stored payment terms, such as "Net 30". */
  terms: string;
  /** True while the due date is picked by hand instead of from a preset. */
  custom: boolean;
  onPreset: (terms: string) => void;
  onCustom: () => void;
  labelledBy: string;
}

/** One click due dates: the payment-term presets plus "Pick a date". */
export function DuePicker({ terms, custom, onPreset, onCustom, labelledBy }: DuePickerProps) {
  const { t } = useTranslation();

  const option = (pressed: boolean) =>
    cn(
      "h-7 rounded-[5px] px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
      pressed
        ? "bg-brand text-brand-foreground"
        : "text-muted-foreground hover:bg-muted hover:text-foreground",
    );

  return (
    <fieldset
      aria-labelledby={labelledBy}
      className="inline-flex max-w-full min-w-0 flex-wrap gap-[3px] rounded-md border border-border p-[3px]"
    >
      {PAYMENT_TERM_PRESETS.map((preset) => {
        const days = paymentTermsToDays(preset) ?? 0;
        const pressed = !custom && terms === preset;
        return (
          <button
            key={preset}
            type="button"
            aria-pressed={pressed}
            onClick={() => onPreset(preset)}
            className={option(pressed)}
          >
            {days === 0 ? t("invoice_form.due_on_receipt") : t("invoice_form.due_days", { days })}
          </button>
        );
      })}
      <button type="button" aria-pressed={custom} onClick={onCustom} className={option(custom)}>
        {t("invoice_form.pick_date")}
      </button>
    </fieldset>
  );
}
