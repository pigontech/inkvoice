import { FormField } from "@/components/shared/FormField";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import { FRENCH_NOTES } from "@/lib/french-notes";

const HINTS: Record<string, string> = {
  french_note_late_payment: "late_hint",
  french_note_no_discount: "no_discount_hint",
  french_note_discount_vat: "discount_vat_hint",
};

/** What the invoices of a business in France have to say. Saved with the rest of the settings. */
export function FrenchInvoicesCard({
  settings,
  onChange,
}: {
  settings: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const enabled = settings.french_notes_enabled === "true";
  // Our texts are a proposal: they show once the notes are switched on, and
  // count when the business saves them.
  const proposals = () =>
    Object.fromEntries(
      Object.entries(FRENCH_NOTES).map(([key, text]) => [key, settings[key]?.trim() || text]),
    );
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-sm">{t("french_invoices.title")}</CardTitle>
        <CardDescription>{t("french_invoices.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label={t("french_invoices.siren")} hint={t("french_invoices.siren_hint")}>
            <Input
              value={settings.france_sender_siren ?? ""}
              inputMode="numeric"
              onChange={(e) => onChange({ france_sender_siren: e.target.value })}
            />
          </FormField>
          <FormField
            label={t("french_invoices.operation")}
            hint={t("french_invoices.operation_hint")}
          >
            <NativeSelect
              value={settings.french_operation_kind ?? ""}
              onChange={(e) => onChange({ french_operation_kind: e.target.value })}
            >
              <option value="">{t("french_invoices.choose")}</option>
              <option value="services">{t("french_invoices.services")}</option>
              <option value="goods">{t("french_invoices.goods")}</option>
              <option value="both">{t("french_invoices.both")}</option>
            </NativeSelect>
          </FormField>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={settings.einvoice_franchise_fr === "true"}
            onCheckedChange={(checked) =>
              onChange({ einvoice_franchise_fr: checked ? "true" : "false" })
            }
          />
          {t("french_invoices.franchise")}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={enabled}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? { french_notes_enabled: "true", ...proposals() }
                  : { french_notes_enabled: "false" },
              )
            }
          />
          {t("french_invoices.enable")}
        </label>
        {enabled && (
          <>
            <p className="text-xs text-muted-foreground">{t("french_invoices.twice")}</p>
            {Object.keys(FRENCH_NOTES).map((key) => (
              <FormField
                key={key}
                label={t(`french_invoices.${key}`)}
                hint={HINTS[key] && t(`french_invoices.${HINTS[key]}`)}
              >
                <Textarea
                  lang="fr"
                  rows={key === "french_note_late_payment" ? 3 : 2}
                  value={settings[key] ?? ""}
                  onChange={(e) => onChange({ [key]: e.target.value })}
                />
              </FormField>
            ))}
          </>
        )}
      </CardContent>
    </Card>
  );
}
