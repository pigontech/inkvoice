// Time Tracker frontend registration. On import it wires the plugin's surface
// into the OSS registries: its protected routes (guarded by PluginGuard), a
// sidebar nav item under the Extensions section, the rate on the customer page,
// its i18n, and its display metadata for the admin Plugins tab.

import { Clock } from "lucide-react";
import { registerSlot } from "@/components/layout/slot-registry";
import { registerNavItem } from "@/nav-registry";
import { registerRoute } from "@/route-registry";
import { PluginGuard } from "../PluginGuard";
import { registerPlugin } from "../registry";
import { CustomerRateCard } from "./CustomerRateCard";
import "./i18n";
import { LIST_PATH, WEEK_PATH } from "./shared";
import TimeTrackingPage from "./TimeTrackingPage";
import WeekPage from "./WeekPage";

const PLUGIN_ID = "time-tracker";

registerRoute({
  path: WEEK_PATH,
  element: (
    <PluginGuard pluginId={PLUGIN_ID}>
      <WeekPage />
    </PluginGuard>
  ),
  scope: "protected",
});

registerRoute({
  path: LIST_PATH,
  element: (
    <PluginGuard pluginId={PLUGIN_ID}>
      <TimeTrackingPage />
    </PluginGuard>
  ),
  scope: "protected",
});

registerNavItem({
  to: LIST_PATH,
  labelKey: "time_tracker.nav",
  icon: Clock,
  section: "nav.plugins",
  pluginId: PLUGIN_ID,
});

registerSlot("customer-page", <CustomerRateCard />);

registerPlugin({
  id: PLUGIN_ID,
  nameKey: "time_tracker.name",
  descriptionKey: "time_tracker.description",
  icon: Clock,
});
