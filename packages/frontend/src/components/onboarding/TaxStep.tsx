import { useId } from "react";
import { taxLabel } from "@/components/invoice-form/types";
import { FormField } from "@/components/shared/FormField";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import type { CountryTaxes } from "@/lib/country-taxes";
import { cn } from "@/lib/utils";

export interface TaxChoice {
  /** Empty until somebody chooses. */
  charges: "" | "yes" | "no";
  /** The rates of the country that are ticked. */
  rates: number[];
  /** The one tax of a business whose country has no list here. */
  own: { name: string; rate: number | "" };
  /** What the notes of new invoices say when no tax is charged. */
  note: string;
}

interface TaxStepProps {
  /** What the country charges, the standard rate first; null or without rates where there is no list. */
  taxes: CountryTaxes | null;
  choice: TaxChoice;
  /** Whether the country has a sentence for small businesses, which `choice.note` starts with. */
  proposed: boolean;
  /** Whether the answer names a tax to create. */
  complete: boolean;
  onChange: (change: Partial<TaxChoice>) => void;
}

const optionClass =
  "rounded-md border px-3 py-2.5 transition-colors has-[input[type=radio]:checked]:border-primary has-[input[type=radio]:checked]:bg-primary/5";
const radioClass = "mt-0.5 size-4 shrink-0 accent-primary";

/**
 * The first setup's question about tax. Both answers weigh the same and none
 * is picked for anybody: a wrong rate on an invoice is owed to the tax office.
 */
export function TaxStep({ taxes, choice, proposed, complete, onChange }: TaxStepProps) {
  const { t } = useTranslation();
  const name = useId();
  // Nothing is ticked before "I charge": a tick says that the rate is created.
  const ticked = choice.charges === "yes" ? choice.rates : [];
  const word = taxes?.name || t("settings.onboarding_tax_word");

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="mb-2 text-sm text-muted-foreground">
        {t("settings.onboarding_tax_hint")}
      </legend>

      <div className={optionClass}>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="radio"
            name={name}
            checked={choice.charges === "yes"}
            onChange={() => onChange({ charges: "yes" })}
            className={radioClass}
          />
          <span className="text-sm font-medium leading-5">
            {t("settings.onboarding_tax_yes", { tax: word })}
          </span>
        </label>
        {taxes && taxes.rates.length > 0 ? (
          <div className="mt-2 space-y-2 pl-7">
            {taxes.rates.map((rate, i) => (
              <label key={rate} className="flex cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={ticked.includes(rate)}
                  onCheckedChange={(checked) =>
                    onChange({
                      charges: "yes",
                      rates: taxes.rates.filter((r) =>
                        r === rate ? !!checked : ticked.includes(r),
                      ),
                    })
                  }
                />
                {taxLabel({ name: taxes.name, rate })}
                <span className="text-xs text-muted-foreground">
                  {t(
                    i === 0
                      ? "settings.onboarding_tax_standard"
                      : "settings.onboarding_tax_reduced",
                  )}
                </span>
              </label>
            ))}
          </div>
        ) : (
          choice.charges === "yes" && (
            <div className="mt-3 grid grid-cols-[minmax(0,1fr)_7rem] gap-3 pl-7">
              <FormField label={t("settings.tax_name")}>
                <Input
                  value={choice.own.name}
                  maxLength={100}
                  onChange={(e) => onChange({ own: { ...choice.own, name: e.target.value } })}
                />
              </FormField>
              <FormField label={t("settings.tax_rate")}>
                <NumberInput
                  value={choice.own.rate}
                  min={0}
                  max={100}
                  maxDecimals={3}
                  onValueChange={(rate) => onChange({ own: { ...choice.own, rate } })}
                  onEmpty={() => onChange({ own: { ...choice.own, rate: "" } })}
                />
              </FormField>
            </div>
          )
        )}
        {taxes?.warning && (
          <p className="mt-2 pl-7 text-xs text-muted-foreground">{t(taxes.warning)}</p>
        )}
      </div>

      <div className={optionClass}>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="radio"
            name={name}
            checked={choice.charges === "no"}
            onChange={() => onChange({ charges: "no" })}
            className={radioClass}
          />
          <span className="text-sm font-medium leading-5">
            {t("settings.onboarding_tax_no", { tax: word })}
          </span>
        </label>
        {choice.charges === "no" && (
          <div className="mt-3 pl-7">
            <FormField
              label={t("settings.onboarding_tax_note")}
              hint={t(
                proposed
                  ? "settings.onboarding_tax_note_small"
                  : "settings.onboarding_tax_note_hint",
              )}
            >
              <Textarea
                rows={2}
                value={choice.note}
                onChange={(e) => onChange({ note: e.target.value })}
              />
            </FormField>
          </div>
        )}
      </div>

      <p className={cn("text-xs text-muted-foreground", choice.charges === "no" && "hidden")}>
        {complete ? t("settings.onboarding_tax_default") : t("settings.onboarding_tax_later")}
      </p>
    </fieldset>
  );
}
