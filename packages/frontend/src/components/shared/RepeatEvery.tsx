import { FormField } from "@/components/shared/FormField";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import type { RunFrequency } from "@/lib/date";

const UNITS: Record<RunFrequency, string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
  yearly: "year",
};

interface Props {
  interval: number;
  frequency: string;
  onIntervalChange: (interval: number) => void;
  onFrequencyChange: (frequency: string) => void;
}

/** "Repeat every 2 weeks", for the schedule of an invoice or an expense. */
export function RepeatEvery({ interval, frequency, onIntervalChange, onFrequencyChange }: Props) {
  const { t } = useTranslation();
  const plural = usePlural();
  return (
    <FormField label={t("recurring.repeat_every")} group>
      <div className="flex gap-2">
        <NumberInput
          aria-label={t("recurring.interval")}
          className="w-20"
          value={interval}
          min={1}
          integer
          onValueChange={onIntervalChange}
        />
        <NativeSelect
          aria-label={t("recurring.frequency")}
          className="w-40"
          value={frequency}
          onChange={(e) => onFrequencyChange(e.target.value)}
        >
          {(Object.keys(UNITS) as RunFrequency[]).map((f) => (
            <option key={f} value={f}>
              {plural(`recurring.unit_${UNITS[f]}`, interval)}
            </option>
          ))}
        </NativeSelect>
      </div>
    </FormField>
  );
}
