import { cn } from "@/lib/utils";

export interface Choice {
  value: string;
  label: string;
}

interface ChoiceChipsProps {
  choices: Choice[];
  value: string;
  onChange: (value: string) => void;
  labelledBy: string;
}

/** One-click choices in a row, such as due dates; the current one is pressed. */
export function ChoiceChips({ choices, value, onChange, labelledBy }: ChoiceChipsProps) {
  return (
    <fieldset
      aria-labelledby={labelledBy}
      className="inline-flex max-w-full min-w-0 flex-wrap gap-[3px] rounded-md border border-border p-[3px]"
    >
      {choices.map((choice) => {
        const pressed = choice.value === value;
        return (
          <button
            key={choice.value}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(choice.value)}
            className={cn(
              "h-7 rounded-[5px] px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              pressed
                ? "bg-brand text-brand-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {choice.label}
          </button>
        );
      })}
    </fieldset>
  );
}
