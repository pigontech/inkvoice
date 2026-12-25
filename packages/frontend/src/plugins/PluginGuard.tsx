// Route wrapper that blocks a plugin's pages when the plugin is disabled for
// the tenant, or when the user may not do what the page needs. Plugin routes
// register their element wrapped in this guard.

import type { ReactNode } from "react";
import { useEffect } from "react";
import { Navigate } from "react-router-dom";
import { type Action, type Resource, useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { usePluginsStore } from "./use-plugins.store";

export function PluginGuard({
  pluginId,
  needs,
  children,
}: {
  pluginId: string;
  needs?: [Resource, Action];
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const can = useCan();
  const loaded = usePluginsStore((s) => s.loaded);
  const enabled = usePluginsStore((s) => s.enabled);
  const ensureFetched = usePluginsStore((s) => s.ensureFetched);

  useEffect(() => {
    ensureFetched();
  }, [ensureFetched]);

  if (!loaded) {
    return (
      <div className="min-h-[40vh] flex items-center justify-center" role="status">
        <div className="animate-spin h-6 w-6 border-2 border-primary border-t-transparent rounded-full" />
        <span className="sr-only">{t("common.loading")}</span>
      </div>
    );
  }

  if (!enabled.includes(pluginId) || (needs && !can(...needs))) return <Navigate to="/" replace />;

  return <>{children}</>;
}
