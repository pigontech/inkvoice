import { useEffect, useState } from "react";
import { api, type CardFeeStatus } from "@/api/client";
import { FormField } from "@/components/shared/FormField";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import { useTranslation } from "@/i18n";
import { formatFeePercent } from "@/lib/card-fee";
import { serverTime, toLocalIsoDate } from "@/lib/date";
import { formatDate } from "@/lib/utils";

const COUNTRIES = ["US", "CA", "NZ"];

interface Props {
  /** The settings as they are on the page, and as they were saved last. */
  settings: Record<string, string>;
  saved: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}

/**
 * The fee that a business passes on to customers who pay by card. It shows
 * where such a fee can be allowed at all, and where one is still switched on.
 * Saved with the rest of the settings, which check it again.
 */
export function CardFeeCard({ settings, saved, onChange }: Props) {
  const { t } = useTranslation();
  const country = (settings.company_country ?? "").toUpperCase();
  const state = settings.company_state ?? "";
  const enabled = settings.card_fee_enabled === "true";
  const shown = COUNTRIES.includes(country) || enabled;
  const [status, setStatus] = useState<CardFeeStatus | null>(null);

  useEffect(() => {
    if (!shown) return;
    let cancelled = false;
    api
      .getCardFee(country, state)
      .then((res) => {
        if (!cancelled) setStatus(res.data);
      })
      .catch(() => {
        // Saving says what is wrong, too.
      });
    return () => {
      cancelled = true;
    };
  }, [shown, country, state]);

  if (!shown || !status) return null;
  const { limit } = status;
  const blocked = !status.has_key ? "key" : status.problem;
  const everyCard = country === "NZ";
  const percent = Number(settings.card_fee_percent) || 0;
  // As the server sees it: switching it on, raising it and a new country need a yes.
  const confirmed =
    saved.card_fee_enabled === "true" &&
    saved.card_fee_confirmed_country === country &&
    percent <= Number(saved.card_fee_percent);

  const notes: string[] = [];
  if (blocked) notes.push(t(`card_fee.problem_${blocked}`));
  else if (enabled) {
    if (settings.stripe_enabled !== "true") notes.push(t("card_fee.problem_stripe_off"));
    if (everyCard && !status.free_way) notes.push(t("card_fee.problem_free_way"));
    if (!status.webhooks_checked) notes.push(t("card_fee.problem_events_unknown"));
    else if (status.missing_events.length > 0) {
      notes.push(t("card_fee.problem_events", { events: status.missing_events.join(", ") }));
    }
  }

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-sm">{t("card_fee.title")}</CardTitle>
        <CardDescription>{t("card_fee.info")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex items-center gap-2 text-sm has-disabled:opacity-60">
          <Checkbox
            checked={enabled}
            // What is missing can't stop anybody from switching it off.
            disabled={!!blocked && !enabled}
            onCheckedChange={(checked) =>
              onChange({ card_fee_enabled: checked ? "true" : "false", card_fee_confirm: "" })
            }
          />
          {t("card_fee.enable")}
        </label>
        {notes.length > 0 && (
          <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        )}
        {enabled && limit !== null && (
          <>
            <FormField
              label={t("card_fee.percent")}
              hint={t("card_fee.percent_hint", { limit: formatFeePercent(limit) })}
              error={
                percent > limit
                  ? t("card_fee.error_percent", { limit: formatFeePercent(limit) })
                  : undefined
              }
              className="max-w-sm"
              required
            >
              <NumberInput
                value={settings.card_fee_percent || ""}
                min={0}
                maxDecimals={2}
                onEmpty={() => onChange({ card_fee_percent: "" })}
                onValueChange={(v) => onChange({ card_fee_percent: String(v) })}
              />
            </FormField>
            {confirmed ? (
              <p className="text-sm text-muted-foreground">
                {t(everyCard ? "card_fee.confirm_all" : "card_fee.confirm_credit")}{" "}
                {t("card_fee.confirmed", {
                  name: saved.card_fee_confirmed_by ?? "",
                  date: formatDate(
                    toLocalIsoDate(new Date(serverTime(saved.card_fee_confirmed_at ?? ""))),
                  ),
                })}
              </p>
            ) : (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={settings.card_fee_confirm === "true"}
                  onCheckedChange={(checked) =>
                    onChange({ card_fee_confirm: checked ? "true" : "" })
                  }
                  className="mt-0.5"
                />
                {t(everyCard ? "card_fee.confirm_all" : "card_fee.confirm_credit")}
              </label>
            )}
            <div className="space-y-2 text-xs text-muted-foreground">
              <p>{t(everyCard ? "card_fee.who_all" : "card_fee.who_credit")}</p>
              <p>{t("card_fee.effects")}</p>
              {country === "US" && <p>{t("card_fee.tax_us")}</p>}
              {country === "NZ" && <p>{t("card_fee.tax_nz")}</p>}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
