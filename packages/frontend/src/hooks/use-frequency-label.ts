import { useFormatCount } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";

// The unit an "every N ..." schedule counts in, per frequency.
const INTERVAL_UNITS: Record<string, string> = {
  daily: "days",
  weekly: "weeks",
  monthly: "months",
  yearly: "years",
};

/** How often a schedule runs, such as "Monthly" or "Every 2 weeks". */
export function useFrequencyLabel() {
  const { t } = useTranslation();
  const formatCount = useFormatCount();
  return ({ frequency, interval_value }: { frequency: string; interval_value: number }): string => {
    const units = INTERVAL_UNITS[frequency];
    if (!units) return frequency;
    return interval_value > 1
      ? t(`recurring.every_${units}`, { count: formatCount(interval_value) })
      : t(`recurring.freq_${frequency}`);
  };
}
