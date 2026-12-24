import type { VariantProps } from "class-variance-authority";
import { type LucideIcon, Search } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

// The parts every list page (invoices, quotes, expenses, ...) is built from, so
// the pages read the same: a title row with the list's size, then the tabs,
// then a panel that opens with the search and filters.

interface PageHeaderProps {
  title: string;
  /** How many records the whole list holds, such as "25 invoices". */
  count?: string | null;
  /** A short line about the page beside the title, left out on a phone. */
  description?: string;
  /** The page's actions, such as Export CSV and New invoice. */
  children?: ReactNode;
}

/**
 * A page's title row: the title, the size of the list or a description, and the
 * actions. Where they don't fit beside a whole title, they go below it.
 */
export function PageHeader({ title, count, description, children }: PageHeaderProps) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-x-3 gap-y-2 sm:flex-wrap">
      <div className="flex min-w-0 grow items-baseline gap-x-2.5 max-sm:flex-wrap">
        <h1 className="text-title font-semibold sm:truncate">{title}</h1>
        {count && (
          <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{count}</span>
        )}
        {description && (
          <p className="w-0 grow truncate text-sm text-muted-foreground max-sm:hidden">
            {description}
          </p>
        )}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

type PageActionProps = Omit<ComponentProps<typeof Button>, "children"> & {
  icon: LucideIcon;
  label: string;
};

/** A title row action. On a phone only its icon shows; the label stays for screen readers. */
export function PageAction({ icon: Icon, label, title, ...props }: PageActionProps) {
  return (
    <Button title={title ?? label} {...props}>
      <Icon className="h-4 w-4" />
      <span className="max-sm:sr-only">{label}</span>
    </Button>
  );
}

type PageLinkActionProps = {
  to: string;
  icon: LucideIcon;
  label: string;
  variant?: VariantProps<typeof buttonVariants>["variant"];
};

/** A title row action that opens another page, drawn like PageAction. */
export function PageLinkAction({ to, icon: Icon, label, variant }: PageLinkActionProps) {
  return (
    <Link to={to} title={label} className={cn(buttonVariants({ variant }))}>
      <Icon className="h-4 w-4" />
      <span className="max-sm:sr-only">{label}</span>
    </Link>
  );
}

/** The row of search and filter controls at the top of a list's panel. */
export function ListToolbar({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5">
      {children}
    </div>
  );
}

interface SearchFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}

/** The toolbar's search field. It takes the whole row on a phone. */
export function SearchField({ value, onChange, placeholder }: SearchFieldProps) {
  const { t } = useTranslation();
  return (
    <div className="relative min-w-0 flex-[1_1_15rem] max-sm:basis-full sm:max-w-[21rem]">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="search"
        placeholder={placeholder}
        aria-label={t("common.search")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="pl-8"
      />
    </div>
  );
}

interface FilterChipsBarProps {
  /** One FilterChip per filter in effect. */
  children: ReactNode;
  onClearAll: () => void;
  /** How many rows the filters leave, such as "3 of 25 invoices". */
  summary?: string | null;
}

/** The filters in effect, under the toolbar, with Clear all and what they leave. */
export function FilterChipsBar({ children, onClearAll, summary }: FilterChipsBarProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted px-3 py-2">
      {children}
      <Button variant="ghost" size="xs" onClick={onClearAll}>
        {t("common.clear_all")}
      </Button>
      {summary && (
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{summary}</span>
      )}
    </div>
  );
}
