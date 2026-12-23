import { type RefObject, useEffect, useState } from "react";
import { api, type NumberKind, type NumberPreview } from "@/api/client";
import { FormField } from "@/components/shared/FormField";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n";
import { countsPerCustomer, isSequence } from "@/lib/number-pattern";

/** The pattern rendered in the browser, at sequence `next`: shown until the server's preview is in. */
function localPreview(pattern: string, next: number): string {
  const now = new Date();
  let result = pattern;
  result = result.replace("{YYYY}", String(now.getFullYear()));
  result = result.replace("{YY}", String(now.getFullYear()).slice(-2));
  result = result.replace("{MM}", String(now.getMonth() + 1).padStart(2, "0"));
  result = result.replace("{DD}", String(now.getDate()).padStart(2, "0"));
  result = result.replace(/\{SEQ(\d*)\}/, (_, pad: string) =>
    pad ? String(next).padStart(parseInt(pad, 10), "0") : String(next),
  );
  result = result.replace("{RAND4}", String(Math.floor(Math.random() * 10000)).padStart(4, "0"));
  return result;
}

interface NumberPatternFieldProps {
  kind: NumberKind;
  label: string;
  /** The default pattern, used while the field is empty. */
  placeholder: string;
  pattern: string;
  onPatternChange: (value: string) => void;
  patternRef: RefObject<HTMLInputElement | null>;
  /** "Next number" in the form, and as last loaded or saved. */
  next: string;
  savedNext: string;
  onNextChange: (value: string) => void;
}

/**
 * A numbering pattern with its "Next number" (where the sequence goes on, for
 * continuing from another tool) and a live preview of the number it gives.
 * The server works the preview out, since it knows which numbers are in use.
 */
export function NumberPatternField({
  kind,
  label,
  placeholder,
  pattern,
  onPatternChange,
  patternRef,
  next,
  savedNext,
  onNextChange,
}: NumberPatternFieldProps) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<NumberPreview | null>(null);
  const edited = next !== savedNext;
  const nextParam = edited && isSequence(next) ? next : undefined;

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api
        .previewNumber(kind, pattern, nextParam)
        .then((r) => {
          if (current) setPreview(r.data);
        })
        .catch(() => {
          // The preview stays as it was.
        });
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [kind, pattern, nextParam]);

  const hasSequence = preview ? preview.next !== null : /\{SEQ\d*\}/.test(pattern || placeholder);
  // Untouched, the field follows the pattern: a new prefix starts over.
  const shownNext = edited || preview?.next == null ? next : String(preview.next);
  const error = !edited
    ? undefined
    : !isSequence(next)
      ? t("settings.next_number_invalid")
      : preview?.min != null && Number(next) < preview.min
        ? t("settings.next_number_min", { min: preview.min })
        : undefined;
  const number =
    preview?.number ?? localPreview(pattern || placeholder, isSequence(next) ? Number(next) : 1);

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
      <FormField label={label}>
        <Input
          ref={patternRef}
          value={pattern}
          onChange={(e) => onPatternChange(e.target.value)}
          placeholder={placeholder}
        />
        <p className="text-xs text-muted-foreground">
          {t("settings.preview")} <span className="font-medium text-foreground">{number}</span>
        </p>
        {kind === "invoice" && countsPerCustomer(pattern) && (
          <p className="text-xs text-muted-foreground">{t("settings.next_number_per_customer")}</p>
        )}
      </FormField>
      <FormField label={t("settings.next_number")} error={error}>
        <Input
          inputMode="numeric"
          value={hasSequence ? shownNext : ""}
          disabled={!hasSequence}
          onChange={(e) => onNextChange(e.target.value.trim())}
          aria-invalid={!!error}
        />
      </FormField>
    </div>
  );
}
