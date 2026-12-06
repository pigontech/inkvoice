import { type ComponentProps, useState } from "react";
import { DiscardChangesDialog } from "@/components/shared/UnsavedChangesPrompt";
import { Dialog } from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";

type DialogProps = ComponentProps<typeof Dialog>;
type CloseDetails = Parameters<NonNullable<DialogProps["onOpenChange"]>>[1];

interface FormDialogProps extends DialogProps {
  /** The fields hold changes that closing would lose. */
  dirty: boolean;
}

/**
 * A dialog with a form. While it holds unsaved changes, a click outside does
 * not close it, and Escape or the close button ask before the changes are
 * lost. Cancel closes it straight away, since that is what it is for.
 */
export function FormDialog({
  dirty,
  onOpenChange,
  disablePointerDismissal,
  ...props
}: FormDialogProps) {
  const { t } = useTranslation();
  const [closing, setClosing] = useState<CloseDetails | null>(null);

  return (
    <>
      <Dialog
        {...props}
        disablePointerDismissal={dirty || disablePointerDismissal}
        onOpenChange={(open, details) => {
          if (!open && dirty) {
            setClosing(details);
            return;
          }
          onOpenChange?.(open, details);
        }}
      />
      <DiscardChangesDialog
        open={closing !== null}
        onStay={() => setClosing(null)}
        onDiscard={() => {
          const details = closing;
          setClosing(null);
          if (details) onOpenChange?.(false, details);
        }}
        description={t("common.discard_changes_dialog_description")}
      />
    </>
  );
}
