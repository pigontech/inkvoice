import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useId } from "react";
import { MarkdownHint } from "@/components/invoices/DocumentText";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface NoteSectionProps {
  value: string;
  onChange: (value: string) => void;
  /** Shown under the field, for example when the note is the account default. */
  hint?: string;
}

/** The note printed for the customer. */
export function NoteSection({ value, onChange, hint }: NoteSectionProps) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <section className="space-y-2 rounded-lg border border-border bg-card p-4">
      <Label htmlFor={id} className="text-[15px] leading-[22px] font-semibold">
        {t("invoice_form.note_title")}
      </Label>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        placeholder={t("invoices.notes_placeholder")}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <MarkdownHint />
    </section>
  );
}

interface MoreOptionsSectionProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is set, or what can be set, shown while collapsed. */
  summary: string;
  children: ReactNode;
}

/** Everything with a sensible default, folded away until needed. */
export function MoreOptionsSection({
  open,
  onOpenChange,
  summary,
  children,
}: MoreOptionsSectionProps) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <section className="rounded-lg border border-border bg-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
        className="flex w-full items-center gap-3 rounded-lg p-4 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <SlidersHorizontal className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="text-[15px] leading-[22px] font-semibold">
          {t("invoice_form.more_options")}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{summary}</span>
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div id={id} className="grid gap-4 border-t border-border p-4 md:grid-cols-2">
          {children}
        </div>
      )}
    </section>
  );
}
