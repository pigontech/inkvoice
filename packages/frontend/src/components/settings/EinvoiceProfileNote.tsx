import { useTranslation } from "@/i18n";

interface EinvoiceProfileNoteProps {
  settings: Record<string, string>;
  onOpenBusiness: () => void;
}

/**
 * E-invoices take your address and tax registration from Business. This
 * says so, and names what is still missing there.
 */
export function EinvoiceProfileNote({ settings, onOpenBusiness }: EinvoiceProfileNoteProps) {
  const { t } = useTranslation();
  const has = (key: string) => !!(settings[key] || "").trim();

  const missing: string[] = [];
  if (!["company_street", "company_postal_code", "company_city", "company_country"].every(has)) {
    missing.push(t("settings.einvoice_missing_address"));
  }
  if (!has("company_tax_id") && !has("company_tax_number")) {
    missing.push(t("settings.einvoice_missing_tax"));
  }

  const link = (
    <button type="button" className="text-primary hover:underline" onClick={onOpenBusiness}>
      {t("settings.open_business")}
    </button>
  );

  if (missing.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {t("settings.einvoice_profile_ok")} {link}
      </p>
    );
  }
  return (
    <div className="space-y-1 rounded-md bg-warning-soft p-3 text-xs text-warning">
      <p>{t("settings.einvoice_profile_missing")}</p>
      <ul className="list-disc pl-4">
        {missing.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p>{link}</p>
    </div>
  );
}
