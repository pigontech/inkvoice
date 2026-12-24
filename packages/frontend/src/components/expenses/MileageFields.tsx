import { FormField } from "@/components/shared/FormField";
import { MoneyInput } from "@/components/shared/MoneyInput";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { useTranslation } from "@/i18n";
import { DISTANCE_UNITS, type Mileage } from "@/lib/mileage";
import { round2 } from "@/lib/utils";

interface Props {
  value: Mileage;
  currency: string;
  onChange: (value: Partial<Mileage>) => void;
  errors: { distance?: string; distance_rate?: string };
}

/** The distance of a mileage expense, its unit and what one of it costs. */
export function MileageFields({ value, currency, onChange, errors }: Props) {
  const { t } = useTranslation();
  const { distance, distance_unit, distance_rate } = value;
  return (
    <div className="space-y-1">
      <div className="grid grid-cols-[1fr_auto] gap-4 sm:grid-cols-3">
        <FormField label={t("expenses.distance")} error={errors.distance} required>
          <NumberInput
            live
            value={distance}
            min={0}
            maxDecimals={2}
            onValueChange={(v) => onChange({ distance: v })}
            aria-invalid={!!errors.distance}
            className="tabular-nums"
          />
        </FormField>
        <FormField label={t("expenses.distance_unit")}>
          <NativeSelect
            value={distance_unit}
            onChange={(e) => onChange({ distance_unit: e.target.value })}
          >
            {DISTANCE_UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {unit}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <FormField
          label={t("expenses.distance_rate", { unit: distance_unit })}
          error={errors.distance_rate}
          required
          className="col-span-2 sm:col-span-1"
        >
          <MoneyInput
            live
            currency={currency}
            value={distance_rate}
            min={0}
            maxDecimals={4}
            onValueChange={(v) => onChange({ distance_rate: v })}
            aria-invalid={!!errors.distance_rate}
          />
        </FormField>
      </div>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-6 px-0"
        disabled={!distance}
        onClick={() => onChange({ distance: round2(distance * 2) })}
      >
        {t("expenses.way_back")}
      </Button>
    </div>
  );
}
