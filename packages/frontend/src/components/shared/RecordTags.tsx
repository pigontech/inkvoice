import { Plus, Tag, X } from "lucide-react";
import { useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTranslation } from "@/i18n";
import { nameKey, searchScore } from "@/lib/search-text";
import { cn } from "@/lib/utils";

interface RecordTagsProps {
  /** The record's tags. */
  value: string[];
  /** Saves the record's new tags. Without it the tags are read-only. */
  onChange?: (tags: string[]) => void;
  /** Every tag name in use, offered in the Add tag menu. */
  suggestions?: string[];
  max?: number;
  className?: string;
}

/**
 * A record's tags as a row of chips, with an Add tag button that opens a menu
 * to pick tags already in use or to create a new one.
 */
export function RecordTags({
  value,
  onChange,
  suggestions = [],
  max = 30,
  className,
}: RecordTagsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  if (!onChange && value.length === 0) return null;

  const applied = new Set(value.map(nameKey));
  // Every tag in use, plus this record's own: one it just got may be in use nowhere else.
  const options = [
    ...suggestions,
    ...value.filter((v) => !suggestions.some((s) => nameKey(s) === nameKey(v))),
  ];
  const name = query.trim().replace(/\s+/g, " ");
  const isNew = !!name && !options.some((o) => nameKey(o) === nameKey(name));
  const full = value.length >= max;

  const toggle = (tag: string) => {
    if (!onChange) return;
    const key = nameKey(tag);
    if (applied.has(key)) onChange(value.filter((v) => nameKey(v) !== key));
    else if (!full) onChange([...value, tag]);
    setQuery("");
  };
  const create = () => {
    if (!onChange || !isNew || full) return;
    onChange([...value, name]);
    setQuery("");
  };

  return (
    <ul
      aria-label={t("tags.title")}
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {value.map((tag) => (
        <li
          key={nameKey(tag)}
          className={cn(
            "inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-border bg-card pl-2 text-xs font-medium text-foreground",
            onChange ? "pr-0.5" : "pr-2.5",
          )}
        >
          <Tag aria-hidden="true" className="h-3 w-3 shrink-0 text-muted-foreground" />
          <span className="truncate">{tag}</span>
          {onChange && (
            <button
              type="button"
              aria-label={t("tags.remove", { tag })}
              title={t("tags.remove", { tag })}
              onClick={() => toggle(tag)}
              className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </li>
      ))}
      {onChange && (
        <li>
          <Popover
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) setQuery("");
            }}
          >
            <PopoverTrigger
              render={
                <button
                  type="button"
                  className="inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-border px-2.5 text-xs font-medium text-muted-foreground transition-colors outline-none hover:border-solid hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[popup-open]:border-solid data-[popup-open]:bg-muted data-[popup-open]:text-foreground"
                />
              }
            >
              <Plus aria-hidden="true" className="h-3 w-3" />
              {t("tags.add")}
            </PopoverTrigger>
            <PopoverContent align="start" className="w-60 p-0">
              <Command filter={(tag, typed) => searchScore([tag], typed) / 4}>
                <CommandInput
                  value={query}
                  onValueChange={setQuery}
                  placeholder={t("tags.search_or_create")}
                  aria-label={t("tags.search_or_create")}
                />
                <CommandList>
                  {/* With a name typed, the Create row stands in for an empty list. */}
                  {!name && <CommandEmpty>{t("tags.type_to_create")}</CommandEmpty>}
                  {options.length > 0 && (
                    <CommandGroup>
                      {options.map((tag) => {
                        const on = applied.has(nameKey(tag));
                        return (
                          <CommandItem
                            key={nameKey(tag)}
                            value={tag}
                            data-checked={on}
                            disabled={full && !on}
                            onSelect={() => toggle(tag)}
                          >
                            <Tag className="size-3.5 text-muted-foreground" />
                            <span className="truncate">{tag}</span>
                          </CommandItem>
                        );
                      })}
                    </CommandGroup>
                  )}
                  {isNew && !full && (
                    <CommandGroup forceMount>
                      <CommandItem forceMount value={`create:${name}`} onSelect={create}>
                        <Plus className="size-3.5 text-muted-foreground" />
                        <span className="truncate">{t("tags.create", { tag: name })}</span>
                      </CommandItem>
                    </CommandGroup>
                  )}
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        </li>
      )}
    </ul>
  );
}
