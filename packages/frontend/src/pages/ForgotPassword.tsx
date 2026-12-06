import { type FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { AuthCard } from "@/components/shared/AuthCard";
import { FormField } from "@/components/shared/FormField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";

export default function ForgotPassword() {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/v1/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      // The server answers 202 whether or not the email belongs to a user, by
      // design, so anything short of a server error counts as sent.
      if (res.status >= 500) setError(t("auth.forgot_error"));
      else setSubmitted(true);
    } catch {
      setError(t("auth.forgot_error"));
    } finally {
      setLoading(false);
    }
  };

  const backLink = (
    <Link to="/login" className="block text-center text-sm text-muted-foreground hover:underline">
      {t("auth.back_to_login")}
    </Link>
  );

  return (
    <AuthCard
      title={t("auth.forgot_title")}
      description={submitted ? undefined : t("auth.forgot_description")}
    >
      {submitted ? (
        <div className="space-y-4">
          <p role="status" className="text-sm">
            {t("auth.forgot_sent")}
          </p>
          {backLink}
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          {error && (
            <div className="animate-slide-down rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
              {error}
            </div>
          )}
          <FormField label={t("auth.email")} required>
            <Input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              autoFocus
            />
          </FormField>
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? t("common.loading") : t("auth.send_reset_link")}
          </Button>
          {backLink}
        </form>
      )}
    </AuthCard>
  );
}
