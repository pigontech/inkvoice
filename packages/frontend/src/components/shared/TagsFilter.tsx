import { Check, ChevronDown, Tag } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";
import { activeFilterButtonClass } from "./FilterChip";

interface TagsFilterProps {
  /** Tags in effect; a row matches when it carries any of them. */
  value: string[];
  onChange: (tags: string[]) => void;
  /** Every tag name in use. */
  options: string[];
}

// Past this many tags the panel gets a field to narrow the list.
const SEARCH_FROM = 8;

/**
 * A toolbar button that opens the tags in use as a checklist. The button names
 * how many are picked, and is highlighted while any are.
 */
export function TagsFilter({ value, onChange, options }: TagsFilterProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");

  const picked = new Set(value.map((v) => v.toLowerCase()));
  // A picked tag that is no longer in use (or came from a saved link) still
  // shows, so it can be unticked.
  const all = [
    ...options,
    ...value.filter((v) => !options.some((o) => o.toLowerCase() === v.toLowerCase())),
  ];
  const match = query.trim().toLowerCase();
  const shown = match ? all.filter((name) => name.toLowerCase().includes(match)) : all;

  const toggle = (name: string) => {
    const lower = name.toLowerCase();
    onChange(picked.has(lower) ? value.filter((v) => v.toLowerCase() !== lower) : [...value, name]);
  };

  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="outline"
            aria-label={
              value.length > 0
                ? `${t("tags.title")}: ${value.join(", ")}`
                : t("tags.filter_placeholder")
            }
            className={cn(value.length > 0 && activeFilterButtonClass)}
          />
        }
      >
        <Tag className={cn("h-4 w-4", value.length === 0 && "text-muted-foreground")} />
        {t("tags.title")}
        {value.length > 0 && (
          <span className="rounded-full bg-primary px-1.5 text-[11px] leading-4 font-semibold text-primary-foreground tabular-nums">
            {value.length}
          </span>
        )}
        <ChevronDown className={cn("h-4 w-4", value.length === 0 && "text-muted-foreground")} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 gap-1 p-1">
        {all.length >= SEARCH_FROM && (
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("tags.filter_placeholder")}
            aria-label={t("tags.filter_placeholder")}
            className="mb-1"
          />
        )}
        {all.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">{t("tags.none_yet")}</p>
        ) : (
          <fieldset className="flex max-h-64 flex-col overflow-y-auto">
            <legend className="sr-only">{t("tags.filter_placeholder")}</legend>
            {shown.map((name) => {
              const on = picked.has(name.toLowerCase());
              return (
                <button
                  key={name.toLowerCase()}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(name)}
                  className={cn(
                    "flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50",
                    on && "font-medium",
                  )}
                >
                  <Check
                    aria-hidden="true"
                    className={cn("h-4 w-4 shrink-0 text-primary", !on && "invisible")}
                  />
                  <span className="flex-1 truncate">{name}</span>
                </button>
              );
            })}
          </fieldset>
        )}
      </PopoverContent>
    </Popover>
  );
}
