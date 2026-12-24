import { ChevronDown, Files } from "lucide-react";
import { activeFilterButtonClass } from "@/components/shared/FilterChip";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTranslation } from "@/i18n";
import type { QuoteKind } from "@/lib/quote-kind";
import { cn } from "@/lib/utils";

export const QUOTE_KIND_TITLES = { quote: "quotes.title", proforma: "proforma.title" } as const;

/** A toolbar button that narrows the list to the quotes or to the pro forma invoices. */
export function QuoteKindFilter({
  value,
  onChange,
}: {
  value: QuoteKind | null;
  onChange: (kind: QuoteKind | null) => void;
}) {
  const { t } = useTranslation();
  const label = value ? t(QUOTE_KIND_TITLES[value]) : t("quotes.type");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            aria-label={value ? `${t("quotes.type")}: ${label}` : undefined}
            className={cn(value && activeFilterButtonClass)}
          />
        }
      >
        <Files className={cn("h-4 w-4", !value && "text-muted-foreground")} />
        {label}
        <ChevronDown className={cn("h-4 w-4", !value && "text-muted-foreground")} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto">
        <DropdownMenuRadioGroup
          value={value ?? "all"}
          onValueChange={(next) => onChange(next === "all" ? null : (next as QuoteKind))}
        >
          <DropdownMenuRadioItem value="all" closeOnClick>
            {t("quotes.tab_all")}
          </DropdownMenuRadioItem>
          {(["quote", "proforma"] as const).map((kind) => (
            <DropdownMenuRadioItem key={kind} value={kind} closeOnClick>
              {t(QUOTE_KIND_TITLES[kind])}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
