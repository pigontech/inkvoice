import { LINE_UNITS } from "@/components/invoice-form/types";
import { useTranslation } from "@/i18n";

/**
 * Names a line or product unit. The units every install starts with (stored as
 * keys such as `lump_sum`) have a translated label; a unit someone added shows
 * as it was named.
 */
export function useUnitLabel(): (unit: string) => string {
  const { t } = useTranslation();
  return (unit) =>
    (LINE_UNITS as readonly string[]).includes(unit) ? t(`invoices.unit_${unit}`) : unit;
}
