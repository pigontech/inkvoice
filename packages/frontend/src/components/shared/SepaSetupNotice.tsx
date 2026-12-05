import { useEffect, useState } from "react";
import { api, type SepaSetupCheck } from "@/api/client";
import { useTranslation } from "@/i18n";

/**
 * Shown under the SEPA Direct Debit setting while it is on: what the owner's
 * own Stripe account still lacks. Without the webhook events a debit never
 * leaves processing, so this names them.
 */
export function SepaSetupNotice({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const [check, setCheck] = useState<SepaSetupCheck | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setCheck(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    api
      .checkSepaSetup()
      .then((res) => {
        if (!cancelled) setCheck(res.data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  if (!enabled) return null;
  const problems: string[] = [];
  if (failed) problems.push(t("settings.stripe_sepa_check_failed"));
  if (check?.sepa_active === false) problems.push(t("settings.stripe_sepa_inactive"));
  if (check && check.missing_events.length > 0) {
    problems.push(
      t("settings.stripe_sepa_missing_events", { events: check.missing_events.join(", ") }),
    );
  }
  if (check && !check.webhooks_checked) problems.push(t("settings.stripe_sepa_webhooks_unknown"));
  if (problems.length === 0) return null;
  return (
    <div className="ml-6 space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
      {problems.map((p) => (
        <p key={p}>{p}</p>
      ))}
    </div>
  );
}
