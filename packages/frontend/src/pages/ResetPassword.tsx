import { type FormEvent, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AuthCard } from "@/components/shared/AuthCard";
import { FormField } from "@/components/shared/FormField";
import { PasswordInput } from "@/components/shared/PasswordInput";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";

export default function ResetPassword() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get("token") || "";
  // An invitation uses the same link, to choose a first password.
  const invite = params.get("invite") === "1";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState(token ? "" : t("auth.reset_token_missing"));
  // A missing or used-up link cannot work: point to a new one.
  const [linkDead, setLinkDead] = useState(!token);
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!token) {
      setError(t("auth.reset_token_missing"));
      return;
    }
    if (password.length < 12) {
      setError(t("auth.password_too_short"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.passwords_do_not_match"));
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/v1/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      if (res.status === 200) {
        navigate(invite ? "/login?reset=welcome" : "/login?reset=success");
        return;
      }
      if (res.status === 410) {
        setError(invite ? t("auth.invite_expired") : t("auth.reset_token_expired"));
        setLinkDead(true);
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || t("auth.reset_error"));
      }
    } catch {
      setError(t("auth.reset_error"));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthCard
      title={invite ? t("auth.invite_title") : t("auth.reset_title")}
      description={invite ? t("auth.invite_description") : t("auth.reset_description")}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {error && (
          <div className="animate-slide-down rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
            {error}
            {linkDead && (
              <Link to="/forgot-password" className="mt-1 block font-medium underline">
                {t("auth.request_new_link")}
              </Link>
            )}
          </div>
        )}
        <FormField label={t("auth.new_password")} hint={t("auth.password_hint")} required>
          <PasswordInput
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            minLength={12}
            autoFocus
          />
        </FormField>
        <FormField label={t("auth.confirm_password")} required>
          <PasswordInput
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            minLength={12}
          />
        </FormField>
        <Button type="submit" className="w-full" disabled={loading || !token}>
          {loading
            ? t("common.loading")
            : invite
              ? t("auth.invite_button")
              : t("auth.reset_button")}
        </Button>
        <Link
          to="/login"
          className="block text-center text-sm text-muted-foreground hover:underline"
        >
          {t("auth.back_to_login")}
        </Link>
      </form>
    </AuthCard>
  );
}
