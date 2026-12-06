import { Children, cloneElement, isValidElement, type ReactElement, useId } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface FormFieldProps {
  label: string;
  error?: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
  hint?: string;
  /**
   * The label names a group of controls instead of one field, such as an
   * upload area or checkboxes with their own text. Without it the label
   * points at the first child, which must be the field.
   */
  group?: boolean;
}

const labelClass = "text-xs font-semibold text-foreground";

/**
 * A field's label, hint and error. The label is linked to the field: the
 * first child gets an id (its own, if it has one) that the label points at,
 * and the hint or error that describes it. Anything after the field, such as
 * a preview, is shown below it.
 */
export function FormField({
  label,
  error,
  required,
  children,
  className,
  hint,
  group,
}: FormFieldProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;

  const describedBy =
    [error ? errorId : null, hint && !error ? hintId : null].filter(Boolean).join(" ") || undefined;

  const items = Children.toArray(children);
  const first = items.findIndex((item) => isValidElement(item));
  const child = group || first < 0 ? null : (items[first] as ReactElement<Record<string, unknown>>);
  const inputId = (child?.props.id as string | undefined) ?? `${id}-input`;

  const text = (
    <>
      {label}
      {required && (
        <span className="ml-0.5 text-destructive" aria-hidden="true">
          *
        </span>
      )}
    </>
  );

  const notes = (
    <>
      {error && (
        <p id={errorId} className="text-xs text-destructive animate-slide-down">
          {error}
        </p>
      )}
      {hint && !error && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </>
  );

  if (!child) {
    // A fieldset is a group; min-w-0 undoes its min-content width, which
    // would keep it from shrinking in a grid.
    return (
      <fieldset
        aria-labelledby={labelId}
        aria-describedby={describedBy}
        className={cn("min-w-0 space-y-1.5", className)}
      >
        <div
          id={labelId}
          data-slot="label"
          className={cn(
            "flex items-center gap-2 leading-none select-none",
            labelClass,
            error && "text-destructive",
          )}
        >
          {text}
        </div>
        {children}
        {notes}
      </fieldset>
    );
  }

  const ownDescribedBy = child.props["aria-describedby"] as string | undefined;
  // Only what FormField knows is added: a key set to undefined would hide the
  // field's own value, such as a picker's `error`.
  const extra: Record<string, unknown> = { id: inputId };
  const allDescribedBy = [ownDescribedBy, describedBy].filter(Boolean).join(" ");
  if (allDescribedBy) extra["aria-describedby"] = allDescribedBy;
  if (error) extra["aria-invalid"] = true;
  if (required) extra["aria-required"] = true;
  const field = cloneElement(child, extra);

  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={inputId} className={cn(labelClass, error && "text-destructive")}>
        {text}
      </Label>
      {items.slice(0, first)}
      {field}
      {items.slice(first + 1)}
      {notes}
    </div>
  );
}
