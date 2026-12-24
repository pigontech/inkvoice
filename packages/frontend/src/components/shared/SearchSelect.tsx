import { useMemo, useRef, useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface SearchOption {
  value: string;
  label: string;
  /** Before the label in a narrow column, such as a currency code. */
  prefix?: string;
  /** At the end of the row, such as a currency symbol. */
  suffix?: string;
  /** More words that find the option, such as its English name. */
  keywords?: string[];
}

interface SearchSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SearchOption[];
  /** On the field while nothing is chosen. */
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  /** A first option for no value, such as "Use the business currency". */
  noneLabel?: string;
  /** How the chosen option reads on the field; its label unless given. */
  display?: (option: SearchOption) => string;
  /** For a label's htmlFor; FormField passes it. */
  id?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
  disabled?: boolean;
  className?: string;
}

const NONE = "\u0000none";

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

/**
 * How well an option answers the search: its code or name being it first
 * ("us" finds the United States before Uzbekistan), then starting with it,
 * then a word of its name, then any part. "lira" finds the lira and not every
 * name holding l, i, r and a.
 */
function score(texts: string[], query: string): number {
  const folded = texts.map(fold);
  if (folded.includes(query)) return 4;
  if (folded.some((text) => text.startsWith(query))) return 3;
  if (folded.some((text) => text.split(/[\s-]+/).some((word) => word.startsWith(query)))) return 2;
  if (folded.some((text) => text.includes(query))) return 1;
  return 0;
}

/**
 * A dropdown for a long list, with a search box. The field looks like the
 * native selects (form-select), so both kinds sit side by side.
 */
export function SearchSelect({
  value,
  onChange,
  options,
  placeholder,
  searchPlaceholder,
  emptyText,
  noneLabel,
  display,
  id,
  disabled,
  className,
  // FormField adds it to a required field, and a button can't have it.
  "aria-required": _required,
  ...aria
}: SearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  // Typing goes to the search box every time the list opens: without a
  // target, reopening after a pick left focus on the field.
  const inputRef = useRef<HTMLInputElement>(null);
  const selected = options.find((o) => o.value === value);
  const query = fold(search.trim());

  // Best matches first; the list's own order within each kind of match.
  const shown = useMemo(() => {
    if (!query) return options;
    return options
      .map((o) => ({ o, s: score([o.value, o.label, ...(o.keywords ?? [])], query) }))
      .filter(({ s }) => s > 0)
      .sort((a, b) => b.s - a.s)
      .map(({ o }) => o);
  }, [options, query]);
  const showNone = !!noneLabel && (!query || score([noneLabel], query) > 0);
  const text = selected
    ? (display?.(selected) ?? selected.label)
    : value || (noneLabel ?? placeholder);
  const muted = !selected && !value && !noneLabel;

  const pick = (next: string) => {
    if (next !== value) onChange(next);
    setOpen(false);
    setSearch("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger
        id={id}
        disabled={disabled}
        {...aria}
        render={
          <button
            type="button"
            className={cn(
              "form-select items-center text-left",
              muted && "text-muted-foreground",
              className,
            )}
          />
        }
      >
        <span className="truncate">{text}</span>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[max(var(--anchor-width),18rem)] p-0"
        initialFocus={inputRef}
      >
        <Command shouldFilter={false} defaultValue={value || (noneLabel ? NONE : undefined)}>
          <CommandInput
            ref={inputRef}
            value={search}
            onValueChange={setSearch}
            placeholder={searchPlaceholder}
          />
          <CommandList>
            <CommandEmpty>{emptyText}</CommandEmpty>
            <CommandGroup>
              {showNone && (
                <CommandItem value={NONE} data-checked={!value} onSelect={() => pick("")}>
                  <span className="text-muted-foreground">{noneLabel}</span>
                </CommandItem>
              )}
              {shown.map((o) => (
                <CommandItem
                  key={o.value}
                  value={o.value}
                  data-checked={o.value === value}
                  onSelect={() => pick(o.value)}
                >
                  {o.prefix && <span className="w-10 shrink-0 font-mono text-xs">{o.prefix}</span>}
                  <span className="min-w-0 truncate">{o.label}</span>
                  {o.suffix && (
                    <span className="ml-auto shrink-0 text-muted-foreground">{o.suffix}</span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
