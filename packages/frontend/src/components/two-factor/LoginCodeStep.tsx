import { useRef, useState } from "react";
import { ApiError } from "@/api/client";
import { AuthCard } from "@/components/shared/AuthCard";
import { FormField } from "@/components/shared/FormField";
import { AppCodeInput } from "@/components/two-factor/AppCodeInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { twoFactorError } from "@/lib/two-factor";

interface LoginCodeStepProps {
  /** Checks the code and signs in. A refusal it throws shows under the field. */
  onVerify: (code: string) => Promise<void>;
  /** Back to the password, with a line that says why when it was not asked for. */
  onBack: (reason?: string) => void;
}

/** The second step of signing in: a code from the app, or a recovery code. */
export function LoginCodeStep({ onVerify, onBack }: LoginCodeStepProps) {
  const { t } = useTranslation();
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // The sixth digit and Enter can both send the same code.
  const busy = useRef(false);

  const verify = async (value: string) => {
    if (busy.current || !value.trim()) return;
    busy.current = true;
    setError("");
    setLoading(true);
    try {
      await onVerify(value);
    } catch (err) {
      if (err instanceof ApiError && err.code === "CHALLENGE_EXPIRED") {
        onBack(t("two_factor.expired"));
        return;
      }
      setError(twoFactorError(err, t));
      // Six digits are typed again rather than corrected; a recovery code is long.
      if (!recovery) setCode("");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  const switchKind = () => {
    setRecovery(!recovery);
    setCode("");
    setError("");
  };

  return (
    <AuthCard
      title={t("two_factor.title")}
      description={t(recovery ? "two_factor.login_recovery_info" : "two_factor.login_info")}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          verify(code);
        }}
        className="space-y-4"
        noValidate
      >
        {error && (
          <div
            role="alert"
            className="text-sm text-destructive bg-destructive/10 rounded-lg p-3 animate-slide-down"
          >
            {error}
          </div>
        )}
        {recovery ? (
          <FormField key="recovery" label={t("two_factor.recovery_code")}>
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              readOnly={loading}
              aria-invalid={!!error}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="xxxx-xxxx-xxxx"
              className="h-10 text-center font-mono"
              autoFocus
            />
          </FormField>
        ) : (
          <FormField key="app" label={t("two_factor.code")}>
            <AppCodeInput
              value={code}
              onValueChange={setCode}
              onComplete={verify}
              readOnly={loading}
              aria-invalid={!!error}
              autoFocus
            />
          </FormField>
        )}
        <Button type="submit" className="w-full" disabled={loading || !code.trim()}>
          {loading ? t("auth.signing_in") : t("auth.sign_in")}
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => onBack()}>
            {t("common.back")}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={switchKind}>
            {t(recovery ? "two_factor.use_app" : "two_factor.use_recovery")}
          </Button>
        </div>
      </form>
    </AuthCard>
  );
}
