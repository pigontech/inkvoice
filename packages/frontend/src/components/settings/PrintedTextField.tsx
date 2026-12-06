import { useState } from "react";
import { FormField } from "@/components/shared/FormField";
import { Textarea } from "@/components/ui/textarea";

interface PrintedTextFieldProps {
  /** Opens the field; until then only this link shows. */
  toggleLabel: string;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  /** What prints without typed text: the text the fields above give. */
  placeholder: string;
  /** Show the field from the start, as when saved text is there. */
  open: boolean;
}

/**
 * Text that documents print instead of what some fields give, such as an
 * address the fields can't express. Hidden behind a link until it is needed.
 */
export function PrintedTextField({
  toggleLabel,
  label,
  hint,
  value,
  onChange,
  placeholder,
  open,
}: PrintedTextFieldProps) {
  const [opened, setOpened] = useState(false);

  if (!open && !opened) {
    return (
      <button
        type="button"
        className="text-xs text-primary hover:underline"
        onClick={() => setOpened(true)}
      >
        {toggleLabel}
      </button>
    );
  }

  return (
    <FormField label={label} hint={hint}>
      <Textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={4}
        placeholder={placeholder}
        // Opened by the link: the next thing to do is type.
        autoFocus={opened}
      />
    </FormField>
  );
}
