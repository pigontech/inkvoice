import { Clock, PanelLeft, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useCommandPalette } from "@/components/CommandPalette";
import { headerIconButton } from "@/components/layout/header-icon-button";
import { NotificationsDropdown } from "@/components/layout/NotificationsDropdown";
import { usePageTrailStore } from "@/components/layout/page-trail";
import { Slot } from "@/components/layout/slot-registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTranslation } from "@/i18n";
import {
  clearRecentlyViewed,
  getRecentlyViewed,
  type RecentEntity,
  subscribeRecentlyViewed,
} from "@/lib/recently-viewed";
import { cn } from "@/lib/utils";
import { getNavItems } from "@/nav-registry";

interface HeaderProps {
  onToggleSidebar: () => void;
}

const PATH_KEY: Record<string, string> = {
  "": "nav.dashboard",
  invoices: "nav.invoices",
  quotes: "nav.quotes",
  recurring: "nav.recurring",
  customers: "nav.customers",
  products: "nav.products",
  expenses: "nav.expenses",
  einvoices: "nav.einvoices",
  reports: "nav.reports",
  settings: "nav.settings",
  users: "nav.users",
  activity: "nav.activity",
  account: "account.title",
  templates: "nav.templates",
};

function entityPath(e: RecentEntity): string {
  switch (e.type) {
    case "invoice":
      return `/invoices/${e.id}`;
    case "quote":
      return `/quotes/${e.id}`;
    case "customer":
      return `/customers/${e.id}`;
    case "product":
      return `/products/${e.id}`;
  }
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPod|iPad/i.test(navigator.platform);

export function Header({ onToggleSidebar }: HeaderProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const openPalette = useCommandPalette((s) => s.setOpen);
  const trail = usePageTrailStore((s) => s.trail);
  const [recent, setRecent] = useState<RecentEntity[]>(() => getRecentlyViewed());

  useEffect(() => {
    return subscribeRecentlyViewed(() => setRecent(getRecentlyViewed()));
  }, []);

  const crumb = useMemo(() => {
    const segments = location.pathname.split("/").filter(Boolean);
    // The dashboard's own title says "Dashboard" right below.
    if (segments.length === 0) return null;
    const root = segments[0];
    // Pages added by plugins and overlays are named as in the sidebar.
    const key = PATH_KEY[root] ?? getNavItems().find((n) => n.to === `/${root}`)?.labelKey;
    if (key) return t(key);
    // An unknown section is named from its path, "time-tracking" as "Time tracking".
    const words = root.replace(/[-_]+/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }, [location.pathname, t]);

  useEffect(() => {
    const pageTitle = crumb ?? t("nav.dashboard");
    document.title = pageTitle + " · Inkvoice";
    return () => {
      document.title = "Inkvoice";
    };
  }, [crumb, t]);

  return (
    <header className="flex flex-col">
      <div className="border-b border-border bg-card">
        <div className="flex items-center gap-2 h-[52px] pl-3 pr-4 md:pr-6">
          <button
            type="button"
            className={headerIconButton}
            onClick={onToggleSidebar}
            aria-label={t("header.toggle_sidebar")}
          >
            <PanelLeft />
          </button>
          {trail && trail.length > 0 ? (
            <nav aria-label={t("a11y.breadcrumb")} className="min-w-0">
              <ol className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                {trail.map((item, index) => {
                  const isLast = index === trail.length - 1;
                  return (
                    <li
                      key={item.href ?? `current-${item.label}`}
                      // The page's name gives way first, but never as far as a few letters.
                      className={cn(
                        "flex items-center gap-1.5",
                        isLast ? "min-w-20 shrink-[99]" : "min-w-0",
                      )}
                    >
                      {index > 0 && <span aria-hidden="true">/</span>}
                      {isLast || !item.href ? (
                        <span
                          className={cn("truncate", isLast && "font-semibold text-foreground")}
                          aria-current={isLast ? "page" : undefined}
                        >
                          {item.label}
                        </span>
                      ) : (
                        <Link
                          to={item.href}
                          className="truncate transition-colors hover:text-foreground"
                        >
                          {item.label}
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ol>
            </nav>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
              <span className={cn(!crumb && "font-semibold text-foreground")}>Inkvoice</span>
              {crumb && (
                <>
                  <span aria-hidden="true">/</span>
                  <span className="truncate font-semibold text-foreground">{crumb}</span>
                </>
              )}
            </div>
          )}

          {/* The search box gives way before the path does, and the buttons never do. */}
          <button
            type="button"
            onClick={() => openPalette(true)}
            aria-label={t("command.open_palette")}
            className="ml-auto hidden md:flex items-center gap-2 pl-2 pr-1.5 h-8 w-[280px] min-w-36 shrink-[9999] rounded-md border border-border-strong bg-card hover:bg-muted transition-colors text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Search className="h-4 w-4 text-muted-foreground shrink-0" />
            <span className="text-sm flex-1 min-w-0 truncate text-muted-foreground">
              {t("command.search_or_jump")}
            </span>
            <kbd className="font-sans text-[11px] leading-4 text-muted-foreground border border-border bg-muted rounded-[3px] px-1 shrink-0">
              {isMac ? "⌘K" : "Ctrl K"}
            </kbd>
          </button>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 md:ml-0">
            <button
              type="button"
              className={cn(headerIconButton, "md:hidden")}
              aria-label={t("command.open_palette")}
              onClick={() => openPalette(true)}
            >
              <Search />
            </button>

            <DropdownMenu>
              <DropdownMenuTrigger
                className={headerIconButton}
                aria-label={t("command.recently_viewed")}
              >
                <Clock />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                  {t("command.recently_viewed")}
                </div>
                <DropdownMenuSeparator />
                {recent.length === 0 ? (
                  <div className="px-3 py-3 text-xs text-muted-foreground">
                    {t("command.no_recent")}
                  </div>
                ) : (
                  <>
                    {recent.map((e) => (
                      <DropdownMenuItem
                        key={`${e.type}-${e.id}`}
                        onClick={() => navigate(entityPath(e))}
                        className="flex items-start gap-2"
                      >
                        <span className="text-[11px] text-muted-foreground mt-0.5 shrink-0 capitalize">
                          {t(`command.type_${e.type}`)}
                        </span>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm truncate">{e.label}</div>
                          {e.sublabel && (
                            <div className="text-[11px] text-muted-foreground truncate">
                              {e.sublabel}
                            </div>
                          )}
                        </div>
                      </DropdownMenuItem>
                    ))}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => clearRecentlyViewed()}>
                      <span className="text-xs text-muted-foreground">{t("common.clear")}</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            <Slot name="header-right" />
            <NotificationsDropdown />
          </div>
        </div>
      </div>
    </header>
  );
}
