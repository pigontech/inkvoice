import { NativeSelect } from "@/components/ui/native-select";
import { useTranslation } from "@/i18n";

interface SchemeSelectProps {
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (code: string) => void;
  /** For a label's htmlFor; FormField passes it. */
  id?: string;
  "aria-describedby"?: string;
}

/** Picks an EAS scheme. A value that isn't in the list is an option of its own, as stored. */
export function SchemeSelect({ value, options, onChange, ...props }: SchemeSelectProps) {
  const { t } = useTranslation();
  return (
    <NativeSelect {...props} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("peppol.scheme_none")}</option>
      {value && !options.some((o) => o.value === value) && <option value={value}>{value}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </NativeSelect>
  );
}
