import { Autocomplete } from "@base-ui/react/autocomplete";
import { Input } from "@/components/ui/input";

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();

interface SuggestInputProps {
  value: string;
  onValueChange: (value: string) => void;
  /** Values to offer, most used first. */
  suggestions: string[];
  onBlur?: () => void;
  /** For a label's htmlFor; FormField passes it. */
  id?: string;
  maxLength?: number;
  disabled?: boolean;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
}

/**
 * A text field that offers values used before, such as expense categories.
 * Anything else can still be typed, and the list hides when nothing matches.
 * Leaving the field takes an offered value's spelling when only the case
 * differs, so "software" and "Software" stay one category.
 */
export function SuggestInput({
  value,
  onValueChange,
  suggestions,
  onBlur,
  ...inputProps
}: SuggestInputProps) {
  const settle = () => {
    const typed = value.trim();
    const known = suggestions.find((s) => s.toLocaleLowerCase() === typed.toLocaleLowerCase());
    const next = known ?? typed;
    if (next !== value) onValueChange(next);
    onBlur?.();
  };

  return (
    <Autocomplete.Root
      items={suggestions}
      value={value}
      onValueChange={(next) => onValueChange(next)}
      filter={(item: string, query: string) => fold(item).includes(fold(query.trim()))}
      limit={8}
      openOnInputClick
    >
      <Autocomplete.Input render={<Input />} onBlur={settle} {...inputProps} />
      <Autocomplete.Portal>
        <Autocomplete.Positioner sideOffset={4} align="start" className="isolate z-50">
          <Autocomplete.Popup className="w-(--anchor-width) overflow-hidden rounded-lg bg-popover text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden data-empty:hidden">
            <Autocomplete.List className="max-h-64 overflow-y-auto p-1">
              {(item: string) => (
                <Autocomplete.Item
                  key={item}
                  value={item}
                  className="cursor-default truncate rounded-sm px-2 py-1.5 outline-hidden select-none data-highlighted:bg-muted"
                >
                  {item}
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
