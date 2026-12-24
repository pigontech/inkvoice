import { Loader2, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import type { TaxDef } from "@/components/invoice-form/types";
import { BusinessStep } from "@/components/onboarding/BusinessStep";
import { type TaxChoice, TaxStep } from "@/components/onboarding/TaxStep";
import { CurrencyCombobox } from "@/components/shared/CurrencyCombobox";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useTranslation } from "@/i18n";
import { detectDefaultCountry, onboardingRegion, regionOf } from "@/i18n/region-presets";
import { type CountryTaxes, exemptionNote, exemptionOf, taxesOf } from "@/lib/country-taxes";
import { formatApiError } from "@/lib/format-api-error";
import { type BusinessAnswers, missingTaxes, onboardingSettings, startTax } from "@/lib/onboarding";
import { REGION_PRESETS, regionOptions } from "@/lib/region-presets";
import { useSettingsStore } from "@/stores/settings.store";

const TITLES = [
  "settings.onboarding_business_title",
  "settings.onboarding_tax_title",
  "settings.onboarding_logo_title",
  "settings.onboarding_customer_title",
] as const;

/** The tax step for a country: its standard rate is ticked, and neither answer is given. */
function startingTax(
  country: string,
  locale: string,
  taxes: CountryTaxes | null,
  word: string,
): TaxChoice {
  return {
    charges: "",
    rates: taxes ? taxes.rates.slice(0, 1) : [],
    // Where several taxes can be meant, the name is left open.
    own: { name: country === "US" ? "Sales tax" : taxes ? "" : word, rate: "" },
    note: exemptionNote(country, locale),
  };
}

export default function OnboardingWizard() {
  const { t, language } = useTranslation();
  const navigate = useNavigate();
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const initialSettings = useSettingsStore((s) => s.settings);

  const [step, setStep] = useState(1);
  const [busy, setBusy] = useState(false);
  const [business, setBusiness] = useState<BusinessAnswers>(() => ({
    company_name:
      initialSettings.company_name && initialSettings.company_name !== "My Company"
        ? initialSettings.company_name
        : "",
    company_country: initialSettings.company_country || detectDefaultCountry(language),
    company_street: initialSettings.company_street ?? "",
    company_postal_code: initialSettings.company_postal_code ?? "",
    company_city: initialSettings.company_city ?? "",
    company_state: initialSettings.company_state ?? "",
    company_tax_id: initialSettings.company_tax_id ?? "",
    company_tax_number: initialSettings.company_tax_number ?? "",
  }));
  const country = business.company_country;
  const [countryChosen, setCountryChosen] = useState(false);
  const [region, setRegion] = useState(() =>
    onboardingRegion(initialSettings, regionOf(country, language)),
  );
  const postalCode = business.company_postal_code;
  const taxes = useMemo(
    () => taxesOf(country, region.locale, postalCode),
    [country, region.locale, postalCode],
  );
  const [tax, setTax] = useState(() =>
    startingTax(country, region.locale, taxes, t("invoices.tax")),
  );
  const regions = useMemo(() => regionOptions(language, region.locale), [language, region.locale]);
  const [logo, setLogo] = useState<string | null>(initialSettings.company_logo || null);
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");

  const changeBusiness = (change: Partial<BusinessAnswers>) => {
    setBusiness((b) => ({ ...b, ...change }));
    const next = change.company_country || country;
    const nextRegion = next === country ? region : regionOf(next, language);
    if (next !== country) {
      setCountryChosen(true);
      setRegion(nextRegion);
    }
    // A few postal codes have other rates than their country.
    const nextTaxes = taxesOf(next, nextRegion.locale, change.company_postal_code ?? postalCode);
    if (next !== country || String(nextTaxes?.rates) !== String(taxes?.rates)) {
      setTax(startingTax(next, nextRegion.locale, nextTaxes, t("invoices.tax")));
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await api.uploadLogo(file);
      setLogo(res.data.logo);
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    }
  };

  const exemption = tax.charges === "no" ? exemptionOf(country, tax.note) : {};

  /** The taxes that the tax step says, the one for new lines first. */
  const chosenTaxes = () => {
    if (exemption.tax) return [exemption.tax];
    if (tax.charges !== "yes") return [];
    const charged = (name: string, rate: number) => ({ name, rate, category_code: "S" });
    if (taxes?.rates.length) return tax.rates.map((rate) => charged(taxes.name, rate));
    const name = tax.own.name.trim();
    return name && tax.own.rate ? [charged(name, tax.own.rate)] : [];
  };

  /** Creates the taxes that were ticked and says which one new lines start with. */
  const saveTaxes = async (): Promise<Record<string, string>> => {
    const chosen = chosenTaxes();
    if (chosen.length === 0 && tax.charges !== "no") return {};
    const existing: TaxDef[] = (await api.listTaxDefinitions()).data;
    for (const missing of missingTaxes(chosen, existing)) {
      const created = await api.createTaxDefinition(missing);
      existing.push(created.data);
    }
    const start = startTax(chosen, existing);
    return start === undefined ? {} : { default_tax_id: start };
  };

  /** Saves the first `done` steps and closes the setup. */
  const save = async (done: number) => {
    setBusy(true);
    try {
      const defaultTax = done >= 2 ? await saveTaxes() : {};
      await api.updateSettings({
        ...onboardingSettings(
          initialSettings,
          {
            business,
            countryChosen,
            region,
            tax: {
              charges: tax.charges,
              note: tax.note,
              exemptSetting: exemption.setting,
            },
          },
          done,
        ),
        ...defaultTax,
      });

      if (done >= TITLES.length && customerName.trim()) {
        await api.createCustomer({
          name: customerName.trim(),
          email: customerEmail.trim() || undefined,
        });
      }

      await fetchSettings();
      if (done >= TITLES.length) toast.success(t("settings.onboarding_completed_toast"));
      navigate("/", { replace: true });
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-xl space-y-4">
        <div className="flex items-baseline justify-between">
          <div>
            <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
              {t("settings.onboarding_title")}
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              {t("settings.onboarding_subtitle")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => save(step - 1)}
            disabled={busy}
            className="text-sm text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
          >
            {t("settings.onboarding_skip")}
          </button>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center justify-between">
              <span>{t(TITLES[step - 1])}</span>
              <span className="text-xs text-muted-foreground font-normal">
                {t("settings.onboarding_step", {
                  step: String(step),
                  total: String(TITLES.length),
                })}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {step === 1 && <BusinessStep business={business} onChange={changeBusiness} />}

            {step === 2 && (
              <>
                <TaxStep
                  taxes={taxes}
                  choice={tax}
                  proposed={exemptionNote(country, region.locale) !== ""}
                  complete={chosenTaxes().length > 0}
                  onChange={(change) => setTax((c) => ({ ...c, ...change }))}
                />
                <div className="grid grid-cols-1 gap-4 border-t pt-4 sm:grid-cols-2">
                  <FormField label={t("settings.currency")}>
                    <CurrencyCombobox
                      value={region.currency}
                      onChange={(currency) => setRegion((r) => ({ ...r, currency }))}
                    />
                  </FormField>
                  <FormField label={t("settings.locale")}>
                    <NativeSelect
                      value={region.locale}
                      onChange={(e) => {
                        const formats = REGION_PRESETS[e.target.value];
                        setRegion((r) => ({
                          ...r,
                          locale: e.target.value,
                          date_format: formats?.date ?? r.date_format,
                          number_format: formats?.number ?? r.number_format,
                        }));
                      }}
                    >
                      {regions.map((option) => (
                        <option key={option.code} value={option.code}>
                          {option.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </FormField>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("settings.onboarding_region_hint")}
                </p>
              </>
            )}

            {step === 3 && (
              <>
                <p className="text-sm text-muted-foreground">
                  {t("settings.onboarding_logo_hint")}
                </p>
                <div className="flex items-center gap-4">
                  {logo && (
                    <img
                      src={logo}
                      alt={t("settings.logo")}
                      loading="lazy"
                      className="h-16 w-auto border rounded-lg"
                    />
                  )}
                  <label className="cursor-pointer">
                    <input
                      type="file"
                      accept="image/*"
                      className="peer sr-only"
                      onChange={handleLogoUpload}
                    />
                    <div className="flex items-center gap-2 px-4 py-2 border rounded-lg text-sm hover:bg-accent transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background">
                      <Upload className="h-4 w-4" /> {t("settings.upload_logo")}
                    </div>
                  </label>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("settings.onboarding_logo_skip_hint")}
                </p>
              </>
            )}

            {step === 4 && (
              <>
                <p className="text-sm text-muted-foreground">
                  {t("settings.onboarding_customer_hint")}
                </p>
                <FormField label={t("settings.onboarding_customer_name")}>
                  <Input
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    autoFocus
                  />
                </FormField>
                <FormField label={t("settings.onboarding_customer_email")}>
                  <Input
                    type="email"
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                  />
                </FormField>
              </>
            )}
          </CardContent>
        </Card>

        <div className="flex items-center justify-between">
          <Button
            variant="outline"
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            disabled={step === 1 || busy}
          >
            {t("settings.onboarding_back")}
          </Button>
          {step < TITLES.length ? (
            <Button onClick={() => setStep((s) => s + 1)} disabled={busy}>
              {t("settings.onboarding_next")}
            </Button>
          ) : (
            <Button onClick={() => save(step)} disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              {t("settings.onboarding_finish")}
            </Button>
          )}
        </div>

        {/* On every step: skipping the setup creates the reminder too. */}
        <p className="text-xs text-muted-foreground">{t("settings.onboarding_reminder_hint")}</p>
      </div>
    </div>
  );
}
