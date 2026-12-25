// Bank statements frontend registration. On import it wires the plugin's
// surface into the OSS registries: a protected route (guarded by PluginGuard),
// a sidebar nav item under the Extensions section, its i18n, and its display
// metadata for the admin Plugins tab.

import { Landmark } from "lucide-react";
import type { Action, Resource } from "@/hooks/use-can";
import { registerNavItem } from "@/nav-registry";
import { registerRoute } from "@/route-registry";
import { PluginGuard } from "../PluginGuard";
import { registerPlugin } from "../registry";
import BankPage from "./BankPage";
import "./i18n";

const PLUGIN_ID = "camt-import";
/** The server answers nobody else here, not even with the list. */
const NEEDS: [Resource, Action] = ["invoices", "update"];

registerRoute({
  path: "/bank-import",
  element: (
    <PluginGuard pluginId={PLUGIN_ID} needs={NEEDS}>
      <BankPage />
    </PluginGuard>
  ),
  scope: "protected",
});

registerNavItem({
  to: "/bank-import",
  labelKey: "bank_import.nav",
  icon: Landmark,
  section: "nav.plugins",
  pluginId: PLUGIN_ID,
  needs: NEEDS,
});

registerPlugin({
  id: PLUGIN_ID,
  nameKey: "bank_import.name",
  descriptionKey: "bank_import.description",
  icon: Landmark,
});
