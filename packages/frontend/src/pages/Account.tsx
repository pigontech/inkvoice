import { DeviceSessionsCard } from "@/components/shared/DeviceSessionsCard";
import { TwoFactorCard } from "@/components/two-factor/TwoFactorCard";
import { Card, CardContent } from "@/components/ui/card";
import { useTranslation } from "@/i18n";
import { roleName, userRole } from "@/lib/roles";
import { useAuthStore } from "@/stores/auth.store";

/** The signed-in user's own account, for every role. */
export default function Account() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);

  const details = [
    [t("users.display_name"), user?.display_name],
    [t("users.username"), user?.username],
    [t("users.email"), user?.email],
    [t("users.role"), roleName(userRole(user), t)],
  ];

  return (
    <div className="max-w-3xl">
      <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">
        {t("account.title")}
      </h1>
      <Card className="mt-4">
        <CardContent className="space-y-3">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {details.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-sm font-medium break-words">{value || "-"}</dd>
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">{t("account.managed")}</p>
        </CardContent>
      </Card>
      <TwoFactorCard />
      <DeviceSessionsCard />
    </div>
  );
}
