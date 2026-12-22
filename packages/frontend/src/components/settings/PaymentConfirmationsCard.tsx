import { Link } from "react-router-dom";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useTranslation } from "@/i18n";

/** Whether customers get an email when a payment arrives. Saved with the rest of the settings. */
export function PaymentConfirmationsCard({
  settings,
  onChange,
}: {
  settings: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { t } = useTranslation();
  const enabled = settings.payment_confirmation_enabled === "true";
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-sm">{t("payment_confirmation.title")}</CardTitle>
        <CardDescription>{t("payment_confirmation.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={enabled}
            onCheckedChange={(checked) =>
              onChange({ payment_confirmation_enabled: checked ? "true" : "false" })
            }
          />
          {t("payment_confirmation.enable")}
        </label>
        {enabled && settings.email_configured !== "true" && (
          <p className="rounded-md bg-warning-soft p-3 text-xs text-warning">
            {t("payment_confirmation.no_email_setup")}{" "}
            <Link
              to="/settings/email"
              className="font-medium underline underline-offset-4 hover:no-underline"
            >
              {t("statements.auto_open_email")}
            </Link>
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {t("payment_confirmation.help")}{" "}
          <Link
            to="/settings/email"
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            {t("payment_confirmation.edit_text")}
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
