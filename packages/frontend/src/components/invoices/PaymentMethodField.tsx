import { FormField } from "@/components/shared/FormField";
import { NativeSelect } from "@/components/ui/native-select";
import { useTranslation } from "@/i18n";
import { cashNote, paymentMethods } from "@/lib/payment-methods";
import { useSettingsStore } from "@/stores/settings.store";

interface Props {
  value: string;
  onChange: (method: string) => void;
  /** Leaves out customer credit, for money that can't come from it. */
  withoutCredit?: boolean;
  /** For money that goes back to the customer. */
  refund?: boolean;
}

/** How money came in or went back, for every dialog that records it. */
export function PaymentMethodField({ value, onChange, withoutCredit, refund }: Props) {
  const { t } = useTranslation();
  const settings = useSettingsStore((s) => s.settings);
  const note = cashNote(settings, value, refund);
  return (
    <FormField label={t("record_payment.method")} hint={note ? t(note) : undefined}>
      <NativeSelect value={value} onChange={(e) => onChange(e.target.value)}>
        {paymentMethods(settings, refund)
          .filter(([method]) => !(withoutCredit && method === "credit"))
          .map(([method, name]) => (
            <option key={method} value={method}>
              {t(name)}
            </option>
          ))}
      </NativeSelect>
    </FormField>
  );
}
