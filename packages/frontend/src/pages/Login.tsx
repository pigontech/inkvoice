import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { hasSlot, Slot } from "@/components/layout/slot-registry";
import { AuthCard } from "@/components/shared/AuthCard";
import { FormField } from "@/components/shared/FormField";
import { PasswordInput } from "@/components/shared/PasswordInput";
import { LoginCodeStep } from "@/components/two-factor/LoginCodeStep";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { required, useFormValidation } from "@/hooks/use-form-validation";
import { usePlural } from "@/hooks/use-plural";
import { useSignOut } from "@/hooks/use-sign-out";
import { useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { FEW_RECOVERY_CODES, twoFactorChallenge } from "@/lib/two-factor";
import { useAuthStore } from "@/stores/auth.store";

/**
 * Where to go after signing in: the page that sent the person here (a link in
 * an email, say), when it is a path inside this app, otherwise home.
 */
export function returnPath(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  if (
    typeof from !== "string" ||
    !from.startsWith("/") ||
    from.startsWith("//") ||
    from.startsWith("/\\")
  ) {
    return "/";
  }
  return from.startsWith("/login") ? "/" : from;
}

interface LoginProps {
  /** Over the page of a user whose session has ended (SignInAgain): it stays, so nothing here leaves it. */
  again?: boolean;
}

export default function Login({ again = false }: LoginProps) {
  const user = useAuthStore((s) => s.user);
  const [form, setForm] = useState({
    username: (again && user?.username) || "",
    password: "",
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Set once the password was right and a code has to follow.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [demo, setDemo] = useState<{ username: string; password: string } | null>(null);
  const [sso, setSso] = useState<{ enabled: boolean; providerName: string | null } | null>(null);
  // "Forgot password?" only shows where the reset email can go out.
  const [passwordReset, setPasswordReset] = useState(false);
  const OIDC_ERROR_CODES = new Set([
    "invalid_state",
    "auth_failed",
    "email_required",
    "unverified_email",
    "domain_not_allowed",
    "provisioning_disabled",
    "user_inactive",
    "two_factor_on",
    "misconfigured",
  ]);
  const search = new URLSearchParams(window.location.search);
  // After a reset, or after an invited user chose a first password.
  const resetParam = search.get("reset");
  const resetDone = resetParam === "success" || resetParam === "welcome" ? resetParam : null;
  const oidcErrorParam = search.get("oidc_error");
  const oidcError = oidcErrorParam
    ? OIDC_ERROR_CODES.has(oidcErrorParam)
      ? oidcErrorParam
      : "auth_failed"
    : null;
  const login = useAuthStore((s) => s.login);
  const verifyLogin = useAuthStore((s) => s.verifyLogin);
  const signOut = useSignOut();
  const navigate = useNavigate();
  const location = useLocation();
  const returnTo = returnPath(location.state);
  const { t } = useTranslation();
  const plural = usePlural();

  // Checked on submit only: whoever opens the language menu first has not left out a field.
  const { validateAll, onChange, getError } = useFormValidation({
    username: [required(t("validation.required", { field: t("auth.username") }))],
    password: [required(t("validation.required", { field: t("auth.password") }))],
  });

  // A public demo runs on throwaway credentials nobody can guess, so the
  // instance tells us what they are. Fails soft: a deployment that doesn't
  // serve this endpoint simply gets no hint.
  useEffect(() => {
    api
      .getPublicConfig()
      .then((res) => {
        setDemo(res.data.demo_credentials);
        setSso({
          enabled: res.data.oidc_enabled,
          providerName: res.data.oidc_provider_name,
        });
        setPasswordReset(res.data.auth?.password_reset === true);
      })
      .catch(() => {});
  }, []);

  const update = (field: "username" | "password") => (e: React.ChangeEvent<HTMLInputElement>) => {
    const newForm = { ...form, [field]: e.target.value };
    setForm(newForm);
    onChange(field, newForm);
  };

  const fillDemo = () => {
    if (!demo) return;
    setForm(demo);
    // Clear any "required" errors already showing on the touched fields.
    onChange("username", demo);
    onChange("password", demo);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateAll(form)) return;
    setError("");
    setLoading(true);
    try {
      await login(form.username, form.password);
      if (!again) navigate(returnTo);
    } catch (err: unknown) {
      const needsCode = twoFactorChallenge(err);
      if (needsCode) setChallenge(needsCode);
      else setError(formatApiError(err, t));
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async (code: string) => {
    if (!challenge) return;
    const codesLeft = await verifyLogin(challenge, code);
    if (codesLeft !== undefined && codesLeft <= FEW_RECOVERY_CODES) {
      toast.warning(plural("two_factor.codes_left", codesLeft), {
        description: t("two_factor.few_codes"),
        action: { label: t("account.title"), onClick: () => navigate("/account") },
        duration: 15_000,
      });
    }
    if (!again) navigate(returnTo);
  };

  const backToPassword = (reason = "") => {
    setChallenge(null);
    setForm({ ...form, password: "" });
    setError(reason);
  };

  // Already signed in (active session, OAuth return, or a manual visit to
  // /login): skip the form and go straight to the dashboard home page.
  if (user && !again) {
    return <Navigate to={returnTo} replace />;
  }

  if (challenge) {
    return <LoginCodeStep onVerify={verifyCode} onBack={backToPassword} />;
  }

  return (
    <AuthCard
      title={t("auth.welcome_back")}
      description={t(again ? "auth.session_ended" : "auth.sign_in_to")}
      below={
        again && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={signOut}
          >
            {t("header.logout")}
          </Button>
        )
      }
    >
      {resetDone && (
        <p
          role="status"
          className="mb-4 rounded-lg border border-success/25 bg-success-soft p-3 text-sm text-success"
        >
          {resetDone === "welcome" ? t("auth.invite_done") : t("auth.reset_success")}
        </p>
      )}
      {sso?.enabled && !again && (
        <>
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => {
              window.location.href = "/api/v1/auth/oidc/start";
            }}
          >
            {sso.providerName
              ? t("auth.sign_in_with_provider", { provider: sso.providerName })
              : t("auth.sign_in_with_sso")}
          </Button>
          <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground">
            <div className="h-px flex-1 bg-border" />
            <span>{t("auth.sso_or")}</span>
            <div className="h-px flex-1 bg-border" />
          </div>
        </>
      )}
      {oidcError && (
        <div className="mb-4 text-sm text-destructive bg-destructive/10 rounded-lg p-3 animate-slide-down">
          {t(`auth.oidc_error.${oidcError}`)}
        </div>
      )}
      {/* Overlay-provided sign-in alternatives (e.g. OAuth buttons). */}
      {!again && <Slot name="login-oauth" />}
      {demo && (
        <div
          role="status"
          className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-warning/25 bg-warning-soft p-3 text-sm text-warning"
        >
          <span>
            {t("auth.demo_credentials")}{" "}
            <span className="font-mono font-semibold">
              {demo.username} / {demo.password}
            </span>
          </span>
          <Button type="button" variant="outline" size="sm" onClick={fillDemo}>
            {t("auth.demo_fill")}
          </Button>
        </div>
      )}
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {error && (
          <div className="text-sm text-destructive bg-destructive/10 rounded-lg p-3 animate-slide-down">
            {error}
          </div>
        )}
        <FormField label={t("auth.username")} error={getError("username")} required>
          <Input
            value={form.username}
            onChange={update("username")}
            readOnly={again}
            aria-invalid={!!getError("username")}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            // Back from the code step the name is still there.
            autoFocus={!form.username}
          />
        </FormField>
        <FormField label={t("auth.password")} error={getError("password")} required>
          <PasswordInput
            value={form.password}
            onChange={update("password")}
            aria-invalid={!!getError("password")}
            autoComplete="current-password"
            autoFocus={!!form.username}
          />
        </FormField>
        {passwordReset && (
          <p className="-mt-2 text-right text-xs">
            <Link
              to="/forgot-password"
              target={again ? "_blank" : undefined}
              className="text-primary hover:underline"
            >
              {t("auth.forgot_password")}
            </Link>
          </p>
        )}
        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? t("auth.signing_in") : t("auth.sign_in")}
        </Button>
      </form>
      {/* Signing in elsewhere leaves the page, so here it gets a tab of its own. */}
      {again && (sso?.enabled || hasSlot("login-oauth")) && (
        <p className="mt-4 text-center text-sm">
          <Link to="/login" target="_blank" className="text-primary hover:underline">
            {t("auth.sign_in_other_way")}
          </Link>
        </p>
      )}
      {/* Overlay-provided footer (e.g. a sign-up link). */}
      {!again && <Slot name="login-footer" />}
    </AuthCard>
  );
}
