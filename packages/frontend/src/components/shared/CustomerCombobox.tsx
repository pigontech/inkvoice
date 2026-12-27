import { Loader2, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { NewCustomerDialog } from "@/components/shared/NewCustomerDialog";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useCan } from "@/hooks/use-can";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useTranslation } from "@/i18n";
import { foldSearch, matchesSearch } from "@/lib/search-text";
import { cn } from "@/lib/utils";

export interface CustomerOption {
  id: string;
  name: string;
  email?: string | null;
  extra_emails?: string | null;
  currency?: string | null;
}

/** The most customers one list request returns; the API caps pages at this size. */
export const CUSTOMER_PAGE = 100;

/** Rows a search asks the server for. */
const SEARCH_LIMIT = 50;

/** Sentinel value for the empty choice, which cmdk needs as a string. */
const NONE = "__none__";

interface CustomerComboboxProps {
  /** The first page of customers when the caller has it already; loaded here otherwise. */
  customers?: CustomerOption[];
  /** How many customers exist in all, to tell when `customers` is only the first page. */
  total?: number;
  value: string;
  /** Receives the picked customer too (null for the empty choice), whichever list it came from. */
  onChange: (id: string, customer: CustomerOption | null) => void;
  /** Called when the user chooses to create a new customer; receives the
   *  current search text so the customer-create page can pre-fill the name.
   *  Omit when the user may not create a customer: the add entries are hidden. */
  onAddNew?: (search: string) => void;
  /** Without `onAddNew`: adds a customer in a small dialog, without leaving
   *  the form, and picks it. Shown only to users who may create customers. */
  quickAdd?: boolean;
  /** Called each time the list opens, for example to refresh `customers`. */
  onOpen?: () => void;
  error?: boolean;
  /** Offers an empty choice with this label, for an optional customer. */
  noneLabel?: string;
  /** Lets a label point at the trigger. */
  id?: string;
  disabled?: boolean;
  className?: string;
  /** Names the trigger where no visible label does. */
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-required"?: boolean;
}

function toOption(c: CustomerOption): CustomerOption {
  return {
    id: c.id,
    name: c.name,
    email: c.email ?? null,
    extra_emails: c.extra_emails ?? null,
    currency: c.currency ?? null,
  };
}

/**
 * Searchable customer picker. Shows the latest customers right away and, when
 * there are more than one page of them, searches the server as you type, so
 * every customer can be found however long the list is.
 */
export function CustomerCombobox({
  customers,
  total,
  value,
  onChange,
  onAddNew,
  quickAdd,
  onOpen,
  error,
  noneLabel,
  id,
  disabled,
  className,
  // FormField adds it to a required field, and a button can't have it.
  "aria-required": _required,
  ...aria
}: CustomerComboboxProps) {
  const { t } = useTranslation();
  const can = useCan();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  // The name the new-customer dialog opens with; null while it is closed.
  const [creating, setCreating] = useState<string | null>(null);
  const addNew =
    onAddNew ??
    (quickAdd && can("customers", "create") ? (name: string) => setCreating(name) : undefined);
  const query = useDebouncedValue(search.trim(), 200);
  const [own, setOwn] = useState<{ items: CustomerOption[]; total: number } | null>(null);
  const [found, setFound] = useState<{ q: string; items: CustomerOption[] } | null>(null);
  // The chosen customer when neither list holds it (past the first page).
  const [known, setKnown] = useState<CustomerOption | null>(null);

  const loadOwn = useCallback(() => {
    api
      .listCustomers({ limit: String(CUSTOMER_PAGE) })
      .then((r) => setOwn({ items: (r.data.items ?? []).map(toOption), total: r.data.total ?? 0 }))
      .catch(() => {
        // Keep what we have; typing still searches.
      });
  }, []);

  useEffect(() => {
    if (!customers) loadOwn();
  }, [customers, loadOwn]);

  const base = customers ?? own?.items ?? [];
  const all = customers ? (total ?? customers.length) : (own?.total ?? 0);
  // A full first page may hide more customers; then searching asks the server.
  const cut = all > base.length || base.length >= CUSTOMER_PAGE;

  useEffect(() => {
    if (!cut || !query) {
      setFound(null);
      return;
    }
    let cancelled = false;
    api
      .listCustomers({ search: query, limit: String(SEARCH_LIMIT) })
      .then((r) => {
        if (!cancelled) setFound({ q: query, items: (r.data.items ?? []).map(toOption) });
      })
      .catch(() => {
        // The local matches stay on screen.
      });
    return () => {
      cancelled = true;
    };
  }, [cut, query]);

  const q = foldSearch(search).trim();
  const local = q
    ? base.filter((c) => [c.name, c.email, c.extra_emails].some((text) => matchesSearch(text, q)))
    : base;
  const remote = cut && found && foldSearch(found.q) === q ? found.items : null;
  const shown = remote ?? local;
  const searching = cut && !!q && !remote;

  const selected =
    base.find((c) => c.id === value) ??
    found?.items.find((c) => c.id === value) ??
    (known?.id === value ? known : null);
  const listLoaded = !!customers || !!own;

  useEffect(() => {
    if (!value || selected || !listLoaded) return;
    let cancelled = false;
    api
      .getCustomer(value)
      .then((r) => {
        if (!cancelled && r.data) setKnown(toOption(r.data));
      })
      .catch(() => {
        // The trigger falls back to the placeholder.
      });
    return () => {
      cancelled = true;
    };
  }, [value, selected, listLoaded]);

  // Closing from code skips onOpenChange, so the search is cleared here too.
  const close = () => {
    setOpen(false);
    setSearch("");
  };

  const pick = (c: CustomerOption | null) => {
    if (c) setKnown(c);
    onChange(c?.id ?? "", c);
    close();
  };

  const handleAddNew = () => {
    close();
    addNew?.(search.trim());
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) {
            if (onOpen) onOpen();
            else if (!customers) loadOwn();
          } else setSearch("");
        }}
      >
        <PopoverTrigger
          id={id}
          disabled={disabled}
          render={
            // Drawn like the other dropdowns (form-select), chevron included.
            <button
              type="button"
              aria-invalid={error || undefined}
              className={cn("form-select items-center text-left", className)}
              {...aria}
            />
          }
        >
          <span className={cn("truncate", !selected && "text-muted-foreground")}>
            {selected ? selected.name : value ? "…" : (noneLabel ?? t("invoices.select_customer"))}
          </span>
        </PopoverTrigger>
        <PopoverContent className="w-(--anchor-width) min-w-72 p-0" initialFocus={inputRef}>
          <Command shouldFilter={false}>
            <CommandInput
              ref={inputRef}
              value={search}
              onValueChange={setSearch}
              placeholder={t("invoices.search_customer")}
            />
            <CommandList>
              {searching && shown.length === 0 ? (
                <div className="flex items-center justify-center gap-2 px-2 py-6 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("customer_picker.searching")}
                </div>
              ) : (
                <CommandEmpty>
                  {addNew ? (
                    <button
                      type="button"
                      onClick={handleAddNew}
                      className="flex w-full items-center justify-center gap-1.5 px-2 py-1.5 text-sm text-primary hover:underline"
                    >
                      <Plus className="h-4 w-4" />
                      {search.trim()
                        ? t("invoices.add_customer_named", { name: search.trim() })
                        : t("invoices.add_new_customer")}
                    </button>
                  ) : (
                    <span className="block px-2 py-1.5 text-sm text-muted-foreground">
                      {t("command.no_results")}
                    </span>
                  )}
                </CommandEmpty>
              )}
              <CommandGroup>
                {noneLabel && !q && (
                  <CommandItem value={NONE} data-checked={!value} onSelect={() => pick(null)}>
                    <span className="text-muted-foreground">{noneLabel}</span>
                  </CommandItem>
                )}
                {shown.map((c) => (
                  <CommandItem
                    key={c.id}
                    value={c.id}
                    data-checked={value === c.id}
                    onSelect={() => pick(c)}
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate">{c.name}</span>
                      {c.email && (
                        <span className="truncate text-xs text-muted-foreground">{c.email}</span>
                      )}
                    </div>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
            {cut && !q && (
              <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
                {t("customer_picker.list_cut", { shown: base.length })}
              </p>
            )}
            {addNew && (
              <div className="border-t p-1">
                <button
                  type="button"
                  onClick={handleAddNew}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-primary hover:bg-muted"
                >
                  <Plus className="h-4 w-4" />
                  {t("invoices.add_new_customer")}
                </button>
              </div>
            )}
          </Command>
        </PopoverContent>
      </Popover>
      {quickAdd && (
        <NewCustomerDialog
          open={creating !== null}
          onOpenChange={(o) => {
            if (!o) setCreating(null);
          }}
          initialName={creating ?? ""}
          onCreated={(c) => {
            pick(c);
            // The new customer leads the list next time it opens.
            if (!customers) loadOwn();
          }}
        />
      )}
    </>
  );
}
