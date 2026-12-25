import {
  ArrowUp,
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronsUpDown,
  CircleUser,
  ClipboardList,
  FileCheck2,
  FileText,
  History,
  Languages,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  Package,
  Receipt,
  Repeat,
  Settings,
  Sun,
  UserCog,
  Users,
} from "lucide-react";
import {
  type ComponentType,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/api/client";
import { openFeedback } from "@/components/FeedbackButton";
import { InkvoiceIcon, InkvoiceLogo } from "@/components/InkvoiceLogo";
import { ReleaseNotesSidebarItem } from "@/components/layout/ReleaseNotes";
import { SidebarCompactProvider, Slot } from "@/components/layout/slot-registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useChooseLanguage } from "@/hooks/use-account-language";
import { useCan } from "@/hooks/use-can";
import { PALETTES, parsePalette, usePalette } from "@/hooks/use-palette";
import { useSignOut } from "@/hooks/use-sign-out";
import { type Theme, useTheme } from "@/hooks/use-theme";
import { type Language, languages, useTranslation } from "@/i18n";
import { formatApiError } from "@/lib/format-api-error";
import { isOwner, managesWorkspace, roleName, userRole } from "@/lib/roles";
import { type UpdateCheck, updateIndicator } from "@/lib/update-check";
import { cn } from "@/lib/utils";
import { APP_VERSION } from "@/lib/version";
import { getNavItems, useNavGate } from "@/nav-registry";
import { useAuthStore } from "@/stores/auth.store";
import { useSettingsStore } from "@/stores/settings.store";

// Radio value for "no personal pick" in the theme picker. Not a palette id.
const FOLLOW_INSTALL = "install";

const themeCycle: Theme[] = ["light", "dark", "auto"];
function nextTheme(current: Theme): Theme {
  const i = themeCycle.indexOf(current);
  return themeCycle[(i + 1) % themeCycle.length];
}

// Hover delays for the collapsed rail: long enough that a pointer crossing it
// on the way elsewhere does not open it, short enough to feel immediate.
const PEEK_OPEN_DELAY = 150;
const PEEK_CLOSE_DELAY = 250;

/**
 * While the sidebar is collapsed, hovering the rail (or tabbing into it)
 * opens the full sidebar over the page without moving the content. It stays
 * open while the account menu is open, and closes on leave or Escape.
 */
function useRailPeek(collapsed: boolean) {
  const [peek, setPeek] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hovering = useRef(false);
  const menuOpen = useRef(false);

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const settle = (open: boolean, delay: number) => {
    clear();
    timer.current = setTimeout(() => setPeek(open), delay);
  };

  // Collapsing or pinning the sidebar starts from a closed rail.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when `collapsed` flips
  useEffect(() => {
    clear();
    hovering.current = false;
    setPeek(false);
  }, [collapsed]);
  // A pending open or close must not fire after unmount.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const handlers = collapsed
    ? {
        onPointerEnter: (e: PointerEvent) => {
          if (e.pointerType === "touch") return;
          hovering.current = true;
          settle(true, PEEK_OPEN_DELAY);
        },
        onPointerLeave: (e: PointerEvent) => {
          if (e.pointerType === "touch") return;
          hovering.current = false;
          if (!menuOpen.current) settle(false, PEEK_CLOSE_DELAY);
        },
        // Keyboard users get the labels too; a click that focuses a link does not.
        onFocus: (e: FocusEvent<HTMLElement>) => {
          if (e.target.matches(":focus-visible")) {
            clear();
            setPeek(true);
          }
        },
        onBlur: (e: FocusEvent<HTMLElement>) => {
          const next = e.relatedTarget as Node | null;
          if (!e.currentTarget.contains(next) && !hovering.current && !menuOpen.current) {
            clear();
            setPeek(false);
          }
        },
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === "Escape" && !menuOpen.current) {
            clear();
            setPeek(false);
          }
        },
      }
    : {};

  const onMenuOpenChange = (open: boolean) => {
    menuOpen.current = open;
    if (!open && !hovering.current) settle(false, PEEK_CLOSE_DELAY);
  };

  return { peek: collapsed && peek, handlers, onMenuOpenChange };
}

export function Sidebar({ collapsed }: { collapsed?: boolean }) {
  const { user } = useAuthStore();
  const signOut = useSignOut();
  const { t, language } = useTranslation();
  const chooseLanguage = useChooseLanguage();
  const { theme, setTheme } = useTheme();
  const { personal, installDefault, setPersonalPalette } = usePalette();
  const navigate = useNavigate();
  const einvoiceEnabled = useSettingsStore((s) => s.settings.einvoice_enabled === "true");
  const { peek, handlers: peekHandlers, onMenuOpenChange } = useRailPeek(!!collapsed);
  // Icons only: collapsed and not peeking open.
  const compact = !!collapsed && !peek;

  const themeMeta: Record<Theme, { label: string; icon: typeof Sun }> = {
    light: { label: t("header.theme_light"), icon: Sun },
    dark: { label: t("header.theme_dark"), icon: Moon },
    auto: { label: t("header.theme_auto"), icon: Monitor },
  };
  const ThemeIcon = themeMeta[theme].icon;

  // The first choice follows the install default (Settings, General), so a
  // personal pick can always be undone. It pictures the palette it stands for.
  const installPalette = PALETTES.find((p) => p.id === installDefault) ?? PALETTES[0];
  const paletteChoices = [
    {
      id: FOLLOW_INSTALL,
      label: t("header.palette_install", { name: t(installPalette.labelKey) }),
      swatch: installPalette.swatch,
    },
    ...PALETTES.map((p) => ({ id: p.id as string, label: t(p.labelKey), swatch: p.swatch })),
  ];

  // Admins see whether a newer release exists. The server caches the lookup,
  // and any failure simply leaves the plain version on screen.
  const isAdmin = !!user?.is_admin;
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    api
      .getUpdateCheck()
      .then((res) => {
        if (!cancelled) setUpdate(res.data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);
  const indicator = isAdmin ? updateIndicator(update) : "none";
  const updateLabel =
    indicator === "available"
      ? `${t("update.available")}. ${t("update.view_on_github", { version: update?.latest ?? "" })}`
      : "";

  const initial = (user?.display_name || user?.username || "?").charAt(0).toUpperCase();

  // Every report is built from invoices, expenses or both.
  const can = useCan();
  const canSeeReports = can("invoices", "read") || can("expenses", "read");

  const navSections = [
    {
      label: t("nav.main"),
      items: [
        { to: "/", icon: LayoutDashboard, label: t("nav.dashboard") },
        { to: "/invoices", icon: FileText, label: t("nav.invoices") },
        { to: "/quotes", icon: ClipboardList, label: t("nav.quotes") },
        { to: "/recurring", icon: Repeat, label: t("nav.recurring") },
      ],
    },
    {
      label: t("nav.catalog"),
      items: [
        { to: "/customers", icon: Users, label: t("nav.customers") },
        { to: "/products", icon: Package, label: t("nav.products") },
        { to: "/expenses", icon: Receipt, label: t("nav.expenses") },
        ...(einvoiceEnabled
          ? [{ to: "/einvoices", icon: FileCheck2, label: t("nav.einvoices") }]
          : []),
        ...(canSeeReports ? [{ to: "/reports", icon: BarChart3, label: t("nav.reports") }] : []),
      ],
    },
  ];

  // Owners and Admins run Settings and Users; the activity log is the owners'.
  const adminItems = [
    ...(managesWorkspace(user)
      ? [
          { to: "/settings", icon: Settings, label: t("nav.settings") },
          { to: "/users", icon: UserCog, label: t("nav.users") },
        ]
      : []),
    ...(isOwner(user) ? [{ to: "/activity", icon: History, label: t("nav.activity") }] : []),
  ];

  // Plugin/extension nav items registered via the nav registry. Admin-only and
  // disabled-plugin entries are filtered out, then grouped into sidebar
  // sections by their `section` i18n key (default "nav.plugins").
  type SidebarSection = {
    label: string;
    items: { to: string; icon: ComponentType<{ className?: string }>; label: string }[];
  };
  const navGate = useNavGate();
  const extensionSections: SidebarSection[] = Object.values(
    getNavItems()
      .filter((item) => {
        if (item.adminOnly && !user?.is_admin) return false;
        if (item.needs && !can(...item.needs)) return false;
        if (item.pluginId && !navGate(item.pluginId)) return false;
        return true;
      })
      .reduce<Record<string, SidebarSection>>((acc, item) => {
        const sectionKey = item.section ?? "nav.plugins";
        if (!acc[sectionKey]) acc[sectionKey] = { label: t(sectionKey), items: [] };
        acc[sectionKey].items.push({
          to: item.to,
          icon: item.icon,
          label: t(item.labelKey),
        });
        return acc;
      }, {}),
  );

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    cn(
      "flex h-[30px] items-center gap-2 rounded-md text-[13px] transition-colors",
      compact ? "justify-center px-0" : "px-2",
      isActive
        ? "bg-brand font-semibold text-brand-foreground"
        : "font-medium text-secondary-foreground hover:bg-accent hover:text-foreground",
    );
  const sections: SidebarSection[] = [
    ...navSections,
    ...extensionSections,
    ...(adminItems.length > 0 ? [{ label: t("nav.admin"), items: adminItems }] : []),
  ];

  return (
    // When collapsed, the rail keeps its 56px in the layout and the full
    // sidebar opens over the page on hover, so the content never shifts.
    <div
      className={cn(
        "relative h-full shrink-0 transition-[width] duration-200",
        collapsed ? "w-14" : "w-[216px]",
      )}
    >
      <aside
        {...peekHandlers}
        className={cn(
          "flex h-full flex-col overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width,box-shadow] duration-200",
          collapsed && "absolute inset-y-0 left-0 z-40",
          compact ? "w-14" : "w-[216px]",
          peek && "shadow-xl",
        )}
      >
        <div
          className={cn(
            "flex h-[52px] shrink-0 items-center border-b border-sidebar-border",
            compact ? "justify-center" : "px-2",
          )}
        >
          {compact ? <InkvoiceIcon className="w-8 h-8" /> : <InkvoiceLogo className="h-9" />}
        </div>
        <nav className="flex flex-1 flex-col gap-3.5 overflow-y-auto px-2 pt-3 pb-4">
          {sections.map((section) => (
            <div key={section.label} className="flex flex-col gap-px">
              {!compact && (
                <p className="px-2 pb-1 text-[11px] leading-4 font-medium text-muted-foreground">
                  {section.label}
                </p>
              )}
              {section.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === "/"}
                  title={compact ? item.label : undefined}
                  className={linkClass}
                >
                  <item.icon className="h-4 w-4 shrink-0" />
                  {!compact && <span className="truncate">{item.label}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        {/* Footer: account, color scheme, version */}
        <div className="flex shrink-0 flex-col gap-2 border-t border-sidebar-border p-2">
          <ReleaseNotesSidebarItem compact={compact} />
          <SidebarCompactProvider value={compact}>
            <Slot name="sidebar-footer" />
          </SidebarCompactProvider>
          <DropdownMenu onOpenChange={onMenuOpenChange}>
            <DropdownMenuTrigger
              aria-label={user?.display_name || user?.username || ""}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-md p-1 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
                compact && "justify-center",
              )}
            >
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-foreground text-xs font-semibold text-background">
                {initial}
              </div>
              {!compact && (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] leading-4 font-semibold">
                      {user?.display_name || user?.username}
                    </div>
                    <div className="truncate text-[11px] leading-[14px] text-muted-foreground">
                      {/* Named as in the Users table. */}
                      {roleName(userRole(user), t)}
                    </div>
                  </div>
                  <ChevronsUpDown className="mr-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </>
              )}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="min-w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t("header.theme")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={personal ?? FOLLOW_INSTALL}
                  onValueChange={(value) => setPersonalPalette(parsePalette(value))}
                >
                  {paletteChoices.map((p) => (
                    <DropdownMenuRadioItem key={p.id} value={p.id} closeOnClick={false}>
                      <span
                        aria-hidden="true"
                        className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] border border-border-strong"
                        style={{ background: p.swatch[0] }}
                      >
                        <span
                          className="h-2 w-2 rounded-[2px]"
                          style={{ background: p.swatch[1] }}
                        />
                      </span>
                      {p.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate("/account")}>
                <CircleUser className="h-4 w-4 mr-2" />
                {t("account.title")}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Languages className="h-4 w-4" />
                  {t("settings.language")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup value={language}>
                    {(Object.entries(languages) as [Language, string][]).map(([code, name]) => (
                      // A click, not a change of value: picking the language this
                      // browser already shows saves it to the account too.
                      <DropdownMenuRadioItem
                        key={code}
                        value={code}
                        lang={code}
                        closeOnClick
                        onClick={() =>
                          chooseLanguage(code).catch((err) => toast.error(formatApiError(err, t)))
                        }
                      >
                        {name}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem onClick={openFeedback}>
                <MessageSquare className="h-4 w-4 mr-2" />
                {t("feedback.button")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={signOut}>
                <LogOut className="h-4 w-4 mr-2" />
                {t("header.logout")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {compact && (
            <button
              type="button"
              onClick={() => setTheme(nextTheme(theme))}
              aria-label={t("header.color_scheme", { theme: themeMeta[theme].label })}
              className="mx-auto inline-flex h-7 w-7 items-center justify-center rounded-md border border-border-strong text-secondary-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ThemeIcon className="h-3.5 w-3.5" />
            </button>
          )}
          {compact && indicator === "available" && (
            <a
              href={update?.release_url}
              target="_blank"
              rel="noopener noreferrer"
              title={updateLabel}
              aria-label={updateLabel}
              className="mx-auto flex h-5 w-5 items-center justify-center rounded-[4px] bg-brand text-brand-foreground transition-colors hover:bg-brand-hover"
            >
              <ArrowUp className="h-3 w-3" />
            </a>
          )}
          {!compact && (
            <div className="flex items-center justify-between gap-2 px-1 pb-0.5">
              <div className="inline-flex overflow-hidden rounded-md border border-border-strong">
                {themeCycle.map((value, i) => {
                  const Icon = themeMeta[value].icon;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setTheme(value)}
                      aria-label={themeMeta[value].label}
                      aria-pressed={theme === value}
                      className={cn(
                        "inline-flex h-[22px] w-7 items-center justify-center transition-colors",
                        i > 0 && "border-l border-border-strong",
                        theme === value
                          ? "bg-foreground text-background"
                          : "text-secondary-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <Icon className="h-[13px] w-[13px]" />
                    </button>
                  );
                })}
              </div>
              {indicator === "latest" ? (
                <span
                  title={t("update.up_to_date")}
                  className="inline-flex items-center gap-1 text-[11px] leading-[14px] whitespace-nowrap text-muted-foreground"
                >
                  <Check className="h-3 w-3 shrink-0 text-success" aria-hidden="true" />v
                  {APP_VERSION} · {t("update.latest")}
                </span>
              ) : (
                <span className="text-[11px] leading-[14px] whitespace-nowrap text-muted-foreground">
                  v{APP_VERSION}
                </span>
              )}
            </div>
          )}
          {!compact && indicator === "available" && (
            <a
              href={update?.release_url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={updateLabel}
              className="flex items-center gap-2 rounded-md border border-brand-tint bg-brand-soft px-2 py-1.5 text-foreground transition-colors hover:bg-brand-tint"
            >
              <span
                aria-hidden="true"
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] bg-brand text-brand-foreground"
              >
                <ArrowUp className="h-3 w-3" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs leading-4 font-semibold">
                  {t("update.available")}
                </span>
                <span className="block truncate text-[11px] leading-[14px] text-secondary-foreground">
                  {t("update.view_on_github", { version: update?.latest ?? "" })}
                </span>
              </span>
              <ArrowUpRight
                className="h-[13px] w-[13px] shrink-0 text-secondary-foreground"
                aria-hidden="true"
              />
            </a>
          )}
        </div>
      </aside>
    </div>
  );
}
