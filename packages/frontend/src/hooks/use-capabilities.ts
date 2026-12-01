import { useMemo } from "react";
import { type Capabilities, deriveCapabilities } from "@/lib/capabilities";
import { useSettingsStore } from "@/stores/settings.store";

export function useCapabilities(): Capabilities {
  const settings = useSettingsStore((s) => s.settings);
  return useMemo(() => deriveCapabilities(settings), [settings]);
}
