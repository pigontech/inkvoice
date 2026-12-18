// CAMT.053 import frontend registration. On import it wires the plugin's
// surface into the OSS registries: a protected route (guarded by PluginGuard),
// a sidebar nav item under the Extensions section, its i18n, and its display
// metadata for the admin Plugins tab.

import { Landmark } from "lucide-react";
import { registerNavItem } from "@/nav-registry";
import { registerRoute } from "@/route-registry";
import { PluginGuard } from "../PluginGuard";
import { registerPlugin } from "../registry";
import CamtImportPage from "./CamtImportPage";
import "./i18n";

const PLUGIN_ID = "camt-import";

registerRoute({
  path: "/bank-import",
  element: (
    <PluginGuard pluginId={PLUGIN_ID}>
      <CamtImportPage />
    </PluginGuard>
  ),
  scope: "protected",
});

registerNavItem({
  to: "/bank-import",
  labelKey: "camt_import.nav",
  icon: Landmark,
  section: "nav.plugins",
  pluginId: PLUGIN_ID,
});

registerPlugin({
  id: PLUGIN_ID,
  nameKey: "camt_import.name",
  descriptionKey: "camt_import.description",
  icon: Landmark,
});
