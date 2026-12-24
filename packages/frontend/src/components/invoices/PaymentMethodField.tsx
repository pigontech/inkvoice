import { FormField } from "@/components/shared/FormField";
import { NativeSelect } from "@/components/ui/native-select";
import { useTranslation } from "@/i18n";
import { paymentMethods } from "@/lib/payment-methods";

interface Props {
  value: string;
  onChange: (method: string) => void;
  /** Leaves out customer credit, for money that can't come from it. */
  withoutCredit?: boolean;
}

/** How money came in or went back, for every dialog that records it. */
export function PaymentMethodField({ value, onChange, withoutCredit }: Props) {
  const { t } = useTranslation();
  return (
    <FormField label={t("record_payment.method")}>
      <NativeSelect value={value} onChange={(e) => onChange(e.target.value)}>
        {paymentMethods()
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
