import {
  BarChart3,
  CircleUser,
  ClipboardList,
  Clock,
  FileText,
  History,
  LayoutDashboard,
  Package,
  Plus,
  Repeat,
  Settings,
  UserCog,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { create } from "zustand";
import { api } from "@/api/client";
import { useInvoiceNumberLabel } from "@/components/invoices/InvoiceNumber";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { useCan } from "@/hooks/use-can";
import { useTranslation } from "@/i18n";
import { quoteFormPath } from "@/lib/quote-kind";
import {
  getRecentlyViewed,
  type RecentEntity,
  subscribeRecentlyViewed,
} from "@/lib/recently-viewed";
import { isOwner, managesWorkspace } from "@/lib/roles";
import { bestMatches, matchesSearch } from "@/lib/search-text";
import { useAuthStore } from "@/stores/auth.store";

interface CommandPaletteState {
  open: boolean;
  setOpen: (open: boolean) => void;
  toggle: () => void;
}

export const useCommandPalette = create<CommandPaletteState>((set, get) => ({
  open: false,
  setOpen: (open) => set({ open }),
  toggle: () => set({ open: !get().open }),
}));

interface SearchResults {
  /** The text that the server answered. */
  query: string;
  invoices: { id: string; invoice_number: string; customer_name: string | null }[];
  customers: { id: string; name: string; email: string | null }[];
  products: { id: string; name: string; sku: string | null }[];
}

const EMPTY_RESULTS: SearchResults = { query: "", invoices: [], customers: [], products: [] };

export function CommandPalette() {
  const open = useCommandPalette((s) => s.open);
  const setOpen = useCommandPalette((s) => s.setOpen);
  const { t } = useTranslation();
  const numberLabel = useInvoiceNumberLabel();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const runsWorkspace = managesWorkspace(user);
  const owner = isOwner(user);
  const can = useCan();
  // Every report is built from invoices, expenses or both.
  const canSeeReports = can("invoices", "read") || can("expenses", "read");

  const [search, setSearch] = useState("");
  const [results, setResults] = useState<SearchResults>(EMPTY_RESULTS);
  const [recent, setRecent] = useState<RecentEntity[]>([]);
  const fetchSeq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const query = search.trim();

  // Listen for ⌘K / Ctrl+K
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        useCommandPalette.getState().toggle();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  // Reset on close
  useEffect(() => {
    if (!open) {
      setSearch("");
      setResults(EMPTY_RESULTS);
    } else {
      setRecent(getRecentlyViewed());
    }
  }, [open]);

  // Subscribe to recently viewed updates
  useEffect(() => {
    return subscribeRecentlyViewed(() => setRecent(getRecentlyViewed()));
  }, []);

  // Debounced server-side search
  useEffect(() => {
    if (!open) return;
    if (query.length < 2) {
      setResults(EMPTY_RESULTS);
      return;
    }
    const seq = ++fetchSeq.current;
    const timer = setTimeout(async () => {
      try {
        const [inv, cust, prod] = await Promise.all([
          api.listInvoices({ search: query, limit: "5" }).catch(() => null),
          api.listCustomers({ search: query, limit: "5" }).catch(() => null),
          api.listProducts({ search: query, limit: "5" }).catch(() => null),
        ]);
        if (seq !== fetchSeq.current) return;
        setResults({
          query,
          invoices: inv?.data?.items ?? [],
          customers: cust?.data?.items ?? [],
          products: prod?.data?.items ?? [],
        });
      } catch {
        if (seq === fetchSeq.current) setResults({ ...EMPTY_RESULTS, query });
      }
    }, 180);
    return () => clearTimeout(timer);
  }, [query, open]);

  // The answer comes in above the entry that is marked already, and Enter opens
  // that one: it stays in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs for each answer
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [results]);

  const go = useCallback(
    (path: string) => {
      setOpen(false);
      navigate(path);
    },
    [navigate, setOpen],
  );

  const navItems = useMemo(
    () => [
      { icon: LayoutDashboard, label: t("nav.dashboard"), to: "/" },
      { icon: FileText, label: t("nav.invoices"), to: "/invoices" },
      { icon: ClipboardList, label: t("nav.quotes"), to: "/quotes" },
      { icon: Repeat, label: t("nav.recurring"), to: "/recurring" },
      { icon: Users, label: t("nav.customers"), to: "/customers" },
      { icon: Package, label: t("nav.products"), to: "/products" },
      ...(canSeeReports ? [{ icon: BarChart3, label: t("nav.reports"), to: "/reports" }] : []),
      ...(runsWorkspace
        ? [
            { icon: Settings, label: t("nav.settings"), to: "/settings" },
            { icon: UserCog, label: t("nav.users"), to: "/users" },
          ]
        : []),
      ...(owner ? [{ icon: History, label: t("nav.activity"), to: "/activity" }] : []),
      { icon: CircleUser, label: t("account.title"), to: "/account" },
    ],
    [t, runsWorkspace, owner, canSeeReports],
  );

  const createItems = useMemo(
    () =>
      [
        { icon: FileText, label: t("invoices.new_invoice"), to: "/invoices/new", can: "invoices" },
        { icon: ClipboardList, label: t("quotes.new_quote"), to: "/quotes/new", can: "invoices" },
        {
          icon: ClipboardList,
          label: t("proforma.new_quote"),
          to: quoteFormPath("proforma"),
          can: "invoices",
        },
        { icon: Users, label: t("customers.add_customer"), to: "/customers/new", can: "customers" },
        { icon: Package, label: t("products.add_product"), to: "/products/new", can: "products" },
      ].filter((item) => can(item.can as "invoices" | "customers" | "products", "create")),
    [t, can],
  );

  const recentToPath = (entry: RecentEntity): string => {
    switch (entry.type) {
      case "invoice":
        return `/invoices/${entry.id}`;
      case "quote":
        return `/quotes/${entry.id}`;
      case "customer":
        return `/customers/${entry.id}`;
      case "product":
        return `/products/${entry.id}`;
    }
  };

  const recentIcon = (type: RecentEntity["type"]) => {
    switch (type) {
      case "invoice":
        return FileText;
      case "quote":
        return ClipboardList;
      case "customer":
        return Users;
      case "product":
        return Package;
    }
  };

  // The server's answer for this text. Until it is here, what is left of the one before.
  const answered = results.query === query;
  const holds = (...texts: (string | null)[]) =>
    query.length >= 2 && (answered || texts.some((text) => matchesSearch(text, query)));
  const invoices = results.invoices.filter((i) => holds(i.invoice_number, i.customer_name));
  const customers = results.customers.filter((c) => holds(c.name, c.email));
  const products = results.products.filter((p) => holds(p.name, p.sku));
  const recents =
    query.length < 2
      ? recent.filter((r) => [r.label, r.sublabel].some((text) => matchesSearch(text, query)))
      : [];
  const creates = bestMatches(createItems, (item) => [item.label], query);
  const pages = bestMatches(navItems, (item) => [item.label], query);

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title={t("command.title")}
      description={t("command.description")}
      className="sm:max-w-[600px]"
    >
      <Command shouldFilter={false}>
        <CommandInput
          placeholder={t("command.placeholder")}
          value={search}
          onValueChange={setSearch}
          autoFocus
        />
        <CommandList ref={listRef}>
          {answered && <CommandEmpty>{t("command.no_results")}</CommandEmpty>}

          {invoices.length > 0 && (
            <CommandGroup heading={t("nav.invoices")}>
              {invoices.map((inv) => (
                <CommandItem
                  key={`inv-${inv.id}`}
                  value={`/invoices/${inv.id}`}
                  onSelect={() => go(`/invoices/${inv.id}`)}
                >
                  <FileText />
                  <span className="font-medium tabular-nums">
                    {numberLabel(inv.invoice_number)}
                  </span>
                  {inv.customer_name && (
                    <span className="text-muted-foreground text-xs ml-2 truncate">
                      {inv.customer_name}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          {customers.length > 0 && (
            <CommandGroup heading={t("nav.customers")}>
              {customers.map((c) => (
                <CommandItem
                  key={`cust-${c.id}`}
                  value={`/customers/${c.id}`}
                  onSelect={() => go(`/customers/${c.id}`)}
                >
                  <Users />
                  <span>{c.name}</span>
                  {c.email && (
                    <span className="text-muted-foreground text-xs ml-2 truncate">{c.email}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          {products.length > 0 && (
            <CommandGroup heading={t("nav.products")}>
              {products.map((p) => (
                <CommandItem
                  key={`prod-${p.id}`}
                  value={`/products/${p.id}`}
                  onSelect={() => go(`/products/${p.id}`)}
                >
                  <Package />
                  <span>{p.name}</span>
                  {p.sku && <span className="text-muted-foreground text-xs ml-2">{p.sku}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          {recents.length > 0 && (
            <>
              <CommandGroup heading={t("command.recently_viewed")}>
                {recents.map((entry) => {
                  const Icon = recentIcon(entry.type);
                  return (
                    <CommandItem
                      key={`${entry.type}-${entry.id}`}
                      value={recentToPath(entry)}
                      onSelect={() => go(recentToPath(entry))}
                    >
                      <Icon />
                      <span>
                        {entry.type === "invoice" ? numberLabel(entry.label) : entry.label}
                      </span>
                      {entry.sublabel && (
                        <span className="text-muted-foreground text-xs ml-2 truncate">
                          {entry.sublabel}
                        </span>
                      )}
                      <Clock className="ml-auto h-3 w-3 text-muted-foreground/70" />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
              <CommandSeparator />
            </>
          )}

          {creates.length > 0 && (
            <>
              <CommandGroup heading={t("command.create_new")}>
                {creates.map((item) => (
                  <CommandItem key={item.to} value={item.to} onSelect={() => go(item.to)}>
                    <Plus />
                    <span>{item.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>

              <CommandSeparator />
            </>
          )}

          {pages.length > 0 && (
            <CommandGroup heading={t("command.navigate")}>
              {pages.map((item) => (
                <CommandItem key={item.to} value={item.to} onSelect={() => go(item.to)}>
                  <item.icon />
                  <span>{item.label}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
