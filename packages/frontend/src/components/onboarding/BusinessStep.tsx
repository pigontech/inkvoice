import { CountrySlot } from "@/components/layout/slot-registry";
import { CountryCombobox } from "@/components/shared/CountryCombobox";
import { FormField } from "@/components/shared/FormField";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { STATE_COUNTRIES } from "@/lib/company-details";
import { taxIdOf } from "@/lib/country-taxes";
import type { BusinessAnswers } from "@/lib/onboarding";

interface BusinessStepProps {
  business: BusinessAnswers;
  onChange: (change: Partial<BusinessAnswers>) => void;
}

/** The first setup's questions about the business: everything an invoice says about its sender. */
export function BusinessStep({ business, onChange }: BusinessStepProps) {
  const { t } = useTranslation();
  const set = (key: keyof BusinessAnswers) => (e: React.ChangeEvent<HTMLInputElement>) =>
    onChange({ [key]: e.target.value });
  const country = business.company_country;
  const taxId = taxIdOf(country);
  const generic = t(taxId?.vat ? "settings.vat_id" : "settings.onboarding_tax_id");

  return (
    <>
      <p className="text-sm text-muted-foreground">{t("settings.onboarding_business_hint")}</p>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField label={t("settings.company_name")}>
          <Input
            value={business.company_name}
            onChange={set("company_name")}
            autoComplete="organization"
            autoFocus
          />
        </FormField>
        <FormField label={t("settings.country")}>
          <CountryCombobox
            value={country}
            onChange={(company_country) => onChange({ company_country })}
          />
        </FormField>
      </div>
      <CountrySlot country={country} />
      <FormField label={t("settings.street")}>
        <Input
          value={business.company_street}
          onChange={set("company_street")}
          autoComplete="address-line1"
        />
      </FormField>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <FormField label={t("settings.postal_code")}>
          <Input
            value={business.company_postal_code}
            onChange={set("company_postal_code")}
            autoComplete="postal-code"
          />
        </FormField>
        <FormField label={t("settings.city")} className="sm:col-span-2">
          <Input
            value={business.company_city}
            onChange={set("company_city")}
            autoComplete="address-level2"
          />
        </FormField>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {STATE_COUNTRIES.has(country) && (
          <FormField label={t("settings.state")}>
            <Input
              value={business.company_state}
              onChange={set("company_state")}
              autoComplete="address-level1"
            />
          </FormField>
        )}
        <FormField
          label={taxId && taxId.name !== generic ? `${generic} (${taxId.name})` : generic}
          hint={
            taxId?.example
              ? t("settings.onboarding_example", { example: taxId.example })
              : undefined
          }
        >
          <Input
            value={business.company_tax_id}
            onChange={set("company_tax_id")}
            autoCapitalize="characters"
          />
        </FormField>
        {country === "DE" && (
          <FormField
            label={t("settings.tax_number")}
            hint={t("settings.onboarding_tax_number_hint")}
          >
            <Input value={business.company_tax_number} onChange={set("company_tax_number")} />
          </FormField>
        )}
      </div>
    </>
  );
}
