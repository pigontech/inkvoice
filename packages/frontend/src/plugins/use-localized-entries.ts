import { useMemo } from "react";
import { createT, useTranslation } from "@/i18n";
import { type CatalogPluginEntry, localizeEntry } from "./catalog";
import { usePluginsStore } from "./use-plugins.store";

const english = createT("en");

/** The catalog entries, their tagline and description in the interface language. */
export function useLocalizedEntries(): CatalogPluginEntry[] {
  const { t } = useTranslation();
  const entries = usePluginsStore((s) => s.entries);
  return useMemo(() => entries.map((e) => localizeEntry(e, t, english)), [entries, t]);
}
