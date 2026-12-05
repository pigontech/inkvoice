import { LINE_UNITS } from "@/components/invoice-form/types";
import { useTranslation } from "@/i18n";

const BUILTIN_UNITS: readonly string[] = LINE_UNITS;

/** Unit names with the built-in ones first, in the invoice form's order, then the rest as given. */
export function builtinUnitsFirst(names: string[]): string[] {
  return [
    ...BUILTIN_UNITS.filter((name) => names.includes(name)),
    ...names.filter((name) => !BUILTIN_UNITS.includes(name)),
  ];
}

/** Whether a unit is one every install starts with, which has a translated label. */
export function isBuiltinUnit(name: string): boolean {
  return BUILTIN_UNITS.includes(name);
}

/**
 * Names a line or product unit. The units every install starts with (stored as
 * keys such as `lump_sum`) have a translated label; a unit someone added shows
 * as it was named.
 */
export function useUnitLabel(): (unit: string) => string {
  const { t } = useTranslation();
  return (unit) => (isBuiltinUnit(unit) ? t(`invoices.unit_${unit}`) : unit);
}
