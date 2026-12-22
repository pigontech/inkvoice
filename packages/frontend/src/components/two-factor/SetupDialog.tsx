import { Smartphone } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError, api, type TwoFactorSetup } from "@/api/client";
import { CopyButton } from "@/components/shared/CopyButton";
import { FormField } from "@/components/shared/FormField";
import { PasswordInput } from "@/components/shared/PasswordInput";
import { AppCodeInput } from "@/components/two-factor/AppCodeInput";
import { RecoveryCodes } from "@/components/two-factor/RecoveryCodes";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import { groupKey, isAppCode, twoFactorError } from "@/lib/two-factor";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";

interface SetupDialogProps {
  onClose: () => void;
  /** Handles a refusal that says the state changed elsewhere. */
  onConflict: (err: unknown) => boolean;
}

/** Turning two-factor on: the password, the app, and the recovery codes. */
export function SetupDialog({ onClose, onConflict }: SetupDialogProps) {
  const { t } = useTranslation();
  const adoptSessionToken = useAuthStore((s) => s.adoptSessionToken);
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);

  const run = async (action: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setError("");
    setLoading(true);
    try {
      await action();
    } catch (err) {
      if (onConflict(err)) return;
      const wrongCode = err instanceof ApiError && err.code === "INVALID_CODE";
      setError(wrongCode ? t("two_factor.error_clock") : twoFactorError(err, t));
      if (wrongCode) setCode("");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  const start = () =>
    run(async () => {
      setSetup((await api.setupTwoFactor(password)).data);
    });

  const enable = (value: string) =>
    run(async () => {
      const { recovery_codes, session_token } = (await api.enableTwoFactor(value)).data;
      // Every session ended with it, so this browser goes on with a new one.
      adoptSessionToken(session_token);
      setRecoveryCodes(recovery_codes);
      toast.success(t("two_factor.turned_on"));
    });

  return (
    <Dialog
      open
      // Past the password there is something to lose: a key already in the
      // app, or recovery codes that are shown once.
      disablePointerDismissal={!!setup}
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
        ) : setup ? (
          <form
            className="space-y-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (isAppCode(code)) enable(code);
            }}
          >
            <DialogHeader>
              <DialogTitle className="pr-6">{t("two_factor.setup_title")}</DialogTitle>
              <DialogDescription>{t("two_factor.scan_info")}</DialogDescription>
            </DialogHeader>
            {/* Black on white in the dark theme too: some cameras need it. */}
            <img
              src={setup.qr_code}
              alt={t("two_factor.qr_alt")}
              className="mx-auto block size-48 rounded-md border border-border bg-white p-2"
            />
            {/* The phone that shows this page can't scan it. */}
            <a
              href={setup.otpauth_url}
              className={cn(buttonVariants({ variant: "outline" }), "w-full sm:hidden")}
            >
              <Smartphone /> {t("two_factor.open_app")}
            </a>
            <div className="space-y-1">
              <p className="text-xs font-semibold">{t("two_factor.key")}</p>
              <div className="flex items-center gap-1 rounded-md border border-border bg-muted/50 py-1.5 pr-1.5 pl-2.5">
                <code className="min-w-0 flex-1 font-mono text-xs break-words select-text">
                  {groupKey(setup.secret)}
                </code>
                <CopyButton value={setup.secret} label={t("two_factor.copy_key")} />
              </div>
            </div>
            <FormField label={t("two_factor.code")} error={error}>
              <AppCodeInput
                value={code}
                onValueChange={setCode}
                onComplete={enable}
                readOnly={loading}
                autoFocus
              />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={loading || !isAppCode(code)}>
                {t("two_factor.turn_on")}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <form
            className="space-y-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              start();
            }}
          >
            <DialogHeader>
              <DialogTitle className="pr-6">{t("two_factor.setup_title")}</DialogTitle>
              <DialogDescription>{t("two_factor.setup_note")}</DialogDescription>
            </DialogHeader>
            <FormField label={t("auth.password")} error={error}>
              <PasswordInput
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                aria-invalid={!!error}
                autoFocus
              />
            </FormField>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={loading || !password}>
                {t("two_factor.continue")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
