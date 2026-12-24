import { Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/api/client";
import { CountrySlot } from "@/components/layout/slot-registry";
import { CountryCombobox } from "@/components/shared/CountryCombobox";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { detectDefaultCountry } from "@/i18n/region-presets";
import { formatApiError } from "@/lib/format-api-error";
import { managesWorkspace } from "@/lib/roles";
import { useAuthStore } from "@/stores/auth.store";
import { useSettingsStore } from "@/stores/settings.store";

/**
 * Asks for the country of the business above the first invoice of somebody
 * who skipped the first setup, once: the words of a document depend on it.
 */
export function CountryQuestion() {
  const { t, language } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const settings = useSettingsStore((s) => s.settings);
  const fetchSettings = useSettingsStore((s) => s.fetchSettings);
  const [country, setCountry] = useState(() => detectDefaultCountry(language));
  const [busy, setBusy] = useState(false);

  if (settings.ask_company_country !== "true" || settings.company_country) return null;
  if (!managesWorkspace(user)) return null;

  const answer = async (update: Record<string, string>) => {
    setBusy(true);
    try {
      await api.updateSettings({ ...update, ask_company_country: "false" });
      await fetchSettings();
    } catch (err: unknown) {
      toast.error(formatApiError(err, t));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-muted/60 p-4">
      <FormField
        label={t("settings.country_question_title")}
        hint={t("settings.country_question_hint")}
      >
        <CountryCombobox value={country} onChange={setCountry} disabled={busy} />
      </FormField>
      <CountrySlot country={country} />
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => answer({ company_country: country })}
          disabled={busy || !country}
        >
          {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {t("common.save")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => answer({})} disabled={busy}>
          {t("settings.country_question_later")}
        </Button>
      </div>
    </div>
  );
}
