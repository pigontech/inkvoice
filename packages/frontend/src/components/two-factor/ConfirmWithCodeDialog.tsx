import { useState } from "react";
import { toast } from "sonner";
import { ApiError, api } from "@/api/client";
import { FormField } from "@/components/shared/FormField";
import { PasswordInput } from "@/components/shared/PasswordInput";
import { RecoveryCodes } from "@/components/two-factor/RecoveryCodes";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { twoFactorError } from "@/lib/two-factor";

interface ConfirmWithCodeDialogProps {
  /** New recovery codes, or two-factor off: both take the password and a code. */
  kind: "renew" | "off";
  onClose: () => void;
  /** Handles a refusal that says the state changed elsewhere. */
  onConflict: (err: unknown) => boolean;
}

export function ConfirmWithCodeDialog({ kind, onClose, onConflict }: ConfirmWithCodeDialogProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<{ field: "password" | "code"; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (kind === "renew") {
        setRecoveryCodes((await api.renewRecoveryCodes(password, code)).data.recovery_codes);
      } else {
        await api.disableTwoFactor(password, code);
        toast.success(t("two_factor.turned_off"));
        onClose();
      }
    } catch (err) {
      if (onConflict(err)) return;
      const wrongPassword = err instanceof ApiError && err.code === "WRONG_PASSWORD";
      setError({ field: wrongPassword ? "password" : "code", text: twoFactorError(err, t) });
    } finally {
      setLoading(false);
    }
  };

  const errorOf = (field: "password" | "code") => (error?.field === field ? error.text : undefined);

  return (
    <Dialog
      open
      disablePointerDismissal={!!recoveryCodes}
      onOpenChange={(open) => {
        if (!open && !recoveryCodes) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        showCloseButton={!recoveryCodes}
      >
        {recoveryCodes ? (
          <RecoveryCodes codes={recoveryCodes} onDone={onClose} />
        ) : (
          <form className="space-y-4" noValidate onSubmit={submit}>
            <DialogHeader>
              <DialogTitle className="pr-6">
                {t(kind === "renew" ? "two_factor.new_codes" : "two_factor.off_title")}
              </DialogTitle>
              <DialogDescription>
                {t(kind === "renew" ? "two_factor.renew_info" : "two_factor.off_info")}
              </DialogDescription>
            </DialogHeader>
            <FormField label={t("auth.password")} error={errorOf("password")}>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                aria-invalid={!!errorOf("password")}
                autoFocus
              />
            </FormField>
            <FormField label={t("two_factor.code_or_recovery")} error={errorOf("code")}>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="font-mono"
              />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button
                type="submit"
                variant={kind === "off" ? "destructive" : "default"}
                disabled={loading || !password || !code.trim()}
              >
                {t(kind === "renew" ? "two_factor.renew" : "two_factor.turn_off")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
