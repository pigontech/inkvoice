import { useTranslation } from "@/i18n";

export function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-4">
      <h1 className="text-4xl font-bold">404</h1>
      <p className="text-muted-foreground">{t("common.page_not_found")}</p>
      <a href="/" className="text-primary hover:underline">
        {t("common.go_to_dashboard")}
      </a>
    </div>
  );
}
