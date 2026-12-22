import { ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ApiError, api, type TwoFactorStatus } from "@/api/client";
import { ConfirmWithCodeDialog } from "@/components/two-factor/ConfirmWithCodeDialog";
import { SetupDialog } from "@/components/two-factor/SetupDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { usePlural } from "@/hooks/use-plural";
import { useTranslation } from "@/i18n";
import { FEW_RECOVERY_CODES, twoFactorError } from "@/lib/two-factor";
import { formatDate } from "@/lib/utils";

/** Two-factor authentication of the signed-in user: its state, and on and off. */
export function TwoFactorCard() {
  const { t } = useTranslation();
  const plural = usePlural();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [error, setError] = useState("");
  const [dialog, setDialog] = useState<"setup" | "renew" | "off" | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus((await api.getTwoFactor()).data);
      setError("");
    } catch (err) {
      setError(twoFactorError(err, t));
    }
  }, [t]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const close = () => {
    setDialog(null);
    refresh();
  };

  /** Turned on or off in another tab, or the setup ended: close, and show how it is now. */
  const onConflict = (err: unknown): boolean => {
    if (!(err instanceof ApiError) || err.status !== 409) return false;
    toast.error(twoFactorError(err, t));
    close();
    return true;
  };

  const few = !!status?.enabled && status.recovery_codes_left <= FEW_RECOVERY_CODES;

  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          {t("two_factor.title")}
          {status && !status.enabled && <Badge variant="secondary">{t("two_factor.off")}</Badge>}
        </CardTitle>
        <CardDescription className="space-y-1">
          <p>{t("two_factor.info")}</p>
          <p>{t("two_factor.sso_note")}</p>
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="text-sm text-muted-foreground">{error}</p>}
        {!error && status && !status.enabled && (
          <Button size="sm" onClick={() => setDialog("setup")}>
            {t("two_factor.turn_on")}
          </Button>
        )}
        {!error && status?.enabled && (
          <div className="space-y-3">
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />
              <div className="text-sm">
                <p className="font-medium">
                  {t("two_factor.on_since", { date: formatDate(status.enabled_at ?? "") })}
                </p>
                <p className={few ? "text-warning" : "text-muted-foreground"}>
                  {plural("two_factor.codes_left", status.recovery_codes_left)}
                  {few && `. ${t("two_factor.few_codes")}`}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setDialog("renew")}>
                {t("two_factor.new_codes")}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDialog("off")}>
                {t("two_factor.turn_off")}
              </Button>
            </div>
          </div>
        )}
      </CardContent>

      {dialog === "setup" && <SetupDialog onClose={close} onConflict={onConflict} />}
      {(dialog === "renew" || dialog === "off") && (
        <ConfirmWithCodeDialog kind={dialog} onClose={close} onConflict={onConflict} />
      )}
    </Card>
  );
}
