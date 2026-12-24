// Parts that the pages of the time tracker share.

import { type ReactNode, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { OverflowTabsList } from "@/components/shared/OverflowTabsList";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { useTranslation } from "@/i18n";

// Projects carry an optional hex color; fall back to a stable hash of the name
// so projects stay distinguishable even when no color is configured.
const COLOR_PALETTE = [
  "#f59e0b",
  "#10b981",
  "#6366f1",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#8b5cf6",
  "#ef4444",
];

function hashColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return COLOR_PALETTE[Math.abs(h) % COLOR_PALETTE.length];
}

export function ProjectDot({ color, name }: { color: string | null; name: string }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color ?? hashColor(name) }}
    />
  );
}

/** A small icon button named by its tooltip. */
export function IconAction({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
    >
      {children}
    </Button>
  );
}

export const LIST_PATH = "/time-tracking";
export const WEEK_PATH = "/time-tracking/week";

/** Switches between the list of entries and the week. */
export function ViewTabs({ value }: { value: "list" | "week" }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { state } = useLocation();
  const tabs = useRef<HTMLDivElement>(null);
  const select = (view: string) =>
    navigate(view === "week" ? WEEK_PATH : LIST_PATH, { state: { fromTabs: true } });

  // The other view is a page of its own. The keyboard stays on the tab there.
  const fromTabs = !!(state as { fromTabs?: boolean } | null)?.fromTabs;
  useEffect(() => {
    if (fromTabs) tabs.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
  }, [fromTabs]);

  return (
    <Tabs ref={tabs} value={value} onValueChange={(v) => select(String(v))}>
      <OverflowTabsList
        tabs={[
          { value: "list", label: t("time_tracker.view_list") },
          { value: "week", label: t("time_tracker.view_week") },
        ]}
        value={value}
        onValueChange={select}
        moreLabel={t("common.more")}
      />
    </Tabs>
  );
}
