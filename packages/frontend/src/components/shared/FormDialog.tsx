import type { ComponentProps } from "react";
import { DiscardChangesDialog } from "@/components/shared/UnsavedChangesPrompt";
import { Dialog } from "@/components/ui/dialog";
import { useUnsavedDialog } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";

type DialogProps = ComponentProps<typeof Dialog>;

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
  const question = useUnsavedDialog(!!props.open && dirty);

  return (
    <>
      <Dialog
        {...props}
        disablePointerDismissal={dirty || disablePointerDismissal}
        onOpenChange={(open, details) => {
          if (!open && dirty) {
            question.ask(() => onOpenChange?.(open, details));
            return;
          }
          onOpenChange?.(open, details);
        }}
      />
      <DiscardChangesDialog
        open={question.asking}
        onStay={question.stay}
        onDiscard={question.leave}
        description={t("common.discard_changes_dialog_description")}
      />
    </>
  );
}
