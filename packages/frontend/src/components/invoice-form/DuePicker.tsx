import { ChoiceChips } from "@/components/invoice-form/ChoiceChips";
import { PAYMENT_TERM_PRESETS, paymentTermsToDays } from "@/components/shared/PaymentTermsPicker";
import { useTranslation } from "@/i18n";

const CUSTOM = "__custom__";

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
  const choices = [
    ...PAYMENT_TERM_PRESETS.map((preset) => {
      const days = paymentTermsToDays(preset) ?? 0;
      return {
        value: preset,
        label: days === 0 ? t("invoice_form.due_on_receipt") : t("invoice_form.due_days", { days }),
      };
    }),
    { value: CUSTOM, label: t("invoice_form.pick_date") },
  ];

  return (
    <ChoiceChips
      choices={choices}
      value={custom ? CUSTOM : terms}
      onChange={(value) => (value === CUSTOM ? onCustom() : onPreset(value))}
      labelledBy={labelledBy}
    />
  );
}
