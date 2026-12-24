import { useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import { CommandPalette } from "@/components/CommandPalette";
import { FEEDBACK_OPEN_EVENT, FeedbackButton } from "@/components/FeedbackButton";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { useTranslation } from "@/i18n";
import { useReleaseNotesStore } from "@/stores/release-notes.store";
import { useSettingsStore } from "@/stores/settings.store";
import { Header } from "./Header";
import { ReleaseNotesPanel } from "./ReleaseNotes";
import { Sidebar } from "./Sidebar";
import { Slot } from "./slot-registry";

export function MainLayout() {
  const { t } = useTranslation();
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistentState(
    "inkvoice-sidebar-collapsed",
    false,
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  // Below Tailwind's md breakpoint (768px), so the two never disagree.
  const isMobile = useMediaQuery("(max-width: 767px)");
  const isDemoMode = useSettingsStore((s) => s.settings.demo_mode === "true");
  const releaseNotesOpen = useReleaseNotesStore((s) => s.open);

  // Feedback opened from the account menu: the phone sidebar steps aside.
  useEffect(() => {
    const close = () => setMobileOpen(false);
    window.addEventListener(FEEDBACK_OPEN_EVENT, close);
    return () => window.removeEventListener(FEEDBACK_OPEN_EVENT, close);
  }, []);
  // So does it for What's new.
  useEffect(() => {
    if (releaseNotesOpen) setMobileOpen(false);
  }, [releaseNotesOpen]);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:p-4 focus:bg-background focus:text-foreground"
      >
        {t("a11y.skip_to_content")}
      </a>
      {/* Banners span the window, so the sidebar's top edge and the header's stay level below them. */}
      <Slot name="top-banners" />
      {isDemoMode && (
        <div className="flex min-h-7 shrink-0 items-center justify-center border-b border-border bg-warning-soft px-4 py-1 text-center text-xs font-medium text-warning">
          {t("common.demo_banner")}
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop sidebar */}
        {!isMobile && <Sidebar collapsed={sidebarCollapsed} />}

        {/* Mobile sidebar */}
        {isMobile && (
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent side="left" className="p-0 w-[216px]">
              <Sidebar />
            </SheetContent>
          </Sheet>
        )}

        <div className="flex-1 flex flex-col overflow-hidden">
          <Header
            onToggleSidebar={() => {
              if (isMobile) {
                setMobileOpen(!mobileOpen);
              } else {
                setSidebarCollapsed(!sidebarCollapsed);
              }
            }}
          />
          {/* From md up the feedback button sits in the corner; the bottom padding keeps it off the last row.
              UnsavedChangesBar cancels the padding, so change the two together. */}
          <main
            id="main-content"
            className="flex-1 overflow-auto px-4 pt-4 pb-6 md:px-6 md:pt-5 md:pb-20"
          >
            <Outlet />
          </main>
        </div>
      </div>
      <FeedbackButton />
      <CommandPalette />
      <ReleaseNotesPanel />
    </div>
  );
}
