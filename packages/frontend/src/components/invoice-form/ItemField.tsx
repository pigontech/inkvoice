import { Autocomplete } from "@base-ui/react/autocomplete";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/api/client";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useTranslation } from "@/i18n";
import { formatUnitPrice } from "@/lib/unit-price";
import { cn } from "@/lib/utils";

export interface CatalogProduct {
  id: string;
  name: string;
  sku?: string | null;
  description?: string | null;
  unit_price: number;
  unit?: string | null;
  tax_id?: string | null;
}

/** The most products one list request returns; the API caps pages at this size. */
export const CATALOG_PAGE = 100;

function matchesQuery(product: CatalogProduct, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [product.name, product.sku, product.description].some((v) => v?.toLowerCase().includes(q));
}

interface ItemFieldProps {
  id?: string;
  value: string;
  onChange: (text: string) => void;
  /** Called when a catalog entry is picked; the caller fills price, unit and tax. */
  onPick: (product: CatalogProduct) => void;
  products: CatalogProduct[];
  currency: string;
  invalid?: boolean;
  placeholder?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
}

/** Keys the catalog list takes from the field, which in multi-line text move the caret instead. */
const CARET_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);

/**
 * One field per line: typing searches the catalog, and anything that matches
 * nothing stays as a one-off description. The list hides when nothing matches,
 * so typing free text stays quiet. Shift+Enter starts a new line in the text.
 */
export function ItemField({
  id,
  value,
  onChange,
  onPick,
  products,
  currency,
  invalid,
  placeholder,
  ...aria
}: ItemFieldProps) {
  const { t } = useTranslation();
  // A full first page may hide more products: then typing also asks the server.
  const catalogCut = products.length >= CATALOG_PAGE;
  const query = useDebouncedValue(value.trim(), 250);
  const [found, setFound] = useState<CatalogProduct[]>([]);

  useEffect(() => {
    if (!catalogCut || query.length < 2) {
      setFound([]);
      return;
    }
    let cancelled = false;
    api
      .listProducts({ search: query, active: "true", limit: "20" })
      .then((r) => {
        if (!cancelled) setFound(r.data.items ?? []);
      })
      .catch(() => {
        // The loaded products still match.
      });
    return () => {
      cancelled = true;
    };
  }, [catalogCut, query]);

  const items = useMemo(() => {
    if (found.length === 0) return products;
    const ids = new Set(products.map((p) => p.id));
    return [...products, ...found.filter((p) => !ids.has(p.id))];
  }, [products, found]);

  return (
    <Autocomplete.Root
      items={items}
      value={value}
      onValueChange={(next, details) => {
        // Picking an entry is handled by onPick, which writes the full description.
        if (details.reason !== "item-press") onChange(next);
      }}
      itemToStringValue={(p: CatalogProduct) => p.name}
      filter={(p: CatalogProduct, query: string) => matchesQuery(p, query)}
      limit={8}
      openOnInputClick={!value}
    >
      <Autocomplete.Input
        id={id}
        render={<textarea rows={1} />}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        {...aria}
        onKeyDown={(e) => {
          if (CARET_KEYS.has(e.key) && e.currentTarget.value.includes("\n")) {
            e.preventBaseUIHandler();
          }
        }}
        className={cn(
          "field-sizing-content min-h-8 w-full min-w-0 resize-none rounded-md border border-input bg-transparent px-2.5 py-[5px] text-base leading-5 outline-none transition-colors placeholder:text-muted-foreground md:text-sm",
          "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
          "aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30",
        )}
      />
      <Autocomplete.Portal>
        <Autocomplete.Positioner sideOffset={4} align="start" className="isolate z-50">
          <Autocomplete.Popup className="w-[max(var(--anchor-width),22rem)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg bg-popover text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden data-empty:hidden">
            <div className="bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground">
              {t("invoice_form.from_catalog")}
            </div>
            <Autocomplete.List className="max-h-72 overflow-y-auto p-1">
              {(product: CatalogProduct) => (
                <Autocomplete.Item
                  key={product.id}
                  value={product}
                  onClick={() => onPick(product)}
                  className="flex cursor-default items-center gap-3 rounded-sm px-2 py-1.5 outline-hidden select-none data-highlighted:bg-muted"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{product.name}</span>
                    {product.description && (
                      <span className="block truncate text-xs text-muted-foreground">
                        {product.description}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">
                    {formatUnitPrice(product, currency)}
                  </span>
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
            <div className="border-t bg-muted px-3 py-1.5 text-[11px] text-muted-foreground">
              {t("invoice_form.catalog_keys")}
            </div>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
