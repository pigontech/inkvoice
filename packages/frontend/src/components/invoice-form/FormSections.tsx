import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useId } from "react";
import { MarkdownHint } from "@/components/invoices/DocumentText";
import { CustomFieldInputs } from "@/components/shared/CustomFieldInputs";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/i18n";
import { type CustomField, type FieldValues, formFields } from "@/lib/custom-fields";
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

interface DocumentFieldsSectionProps {
  /** All custom fields; the section shows those of documents, or nothing without any. */
  fields: CustomField[];
  values: FieldValues;
  onChange: (values: FieldValues, key: string) => void;
  /** The form's errors, which name a field `field_<key>`. */
  errors: Record<string, string>;
}

/** The fields the business added to its documents. */
export function DocumentFieldsSection({
  fields,
  values,
  onChange,
  errors,
}: DocumentFieldsSectionProps) {
  const { t } = useTranslation();
  const id = useId();
  const own = formFields(fields, "document", values);
  if (own.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 id={id} className="text-[15px] leading-[22px] font-semibold">
        {t("custom_fields.title")}
      </h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <CustomFieldInputs
          fields={own}
          values={values}
          onChange={onChange}
          errors={Object.fromEntries(own.map(({ key }) => [key, errors[`field_${key}`]]))}
          emptyHint={t("custom_fields.needed_to_send")}
        />
      </div>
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
