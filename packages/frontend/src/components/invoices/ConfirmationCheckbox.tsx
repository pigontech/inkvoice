import { Checkbox } from "@/components/ui/checkbox";
import { useTranslation } from "@/i18n";

/** "Email a confirmation to ...", for every place that records a payment. */
export function ConfirmationCheckbox({
  recipients,
  label,
  checked,
  onChange,
}: {
  /** The customer's addresses; left out for several customers at once. */
  recipients?: string[];
  /** Another text than the usual one. */
  label?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={onChange} />
      <span className="min-w-0 break-words">
        {label ??
          (recipients
            ? t("payment_confirmation.box", { to: recipients.join(", ") })
            : t("payment_confirmation.box_each"))}
      </span>
    </label>
  );
}
