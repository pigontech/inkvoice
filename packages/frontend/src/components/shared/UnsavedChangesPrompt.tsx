import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { type LeaveTarget, useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useTranslation } from "@/i18n";

interface UnsavedChangesPromptProps {
  /** The form has changes to lose. Pass `dirty && !saving`. */
  when: boolean;
  /** Pages that keep the changes, such as the other tabs of the same page. */
  allow?: (to: LeaveTarget) => boolean;
}

/** Asks "Discard changes?" before the user leaves a form with unsaved changes. */
export function UnsavedChangesPrompt({ when, allow }: UnsavedChangesPromptProps) {
  const { t } = useTranslation();
  const prompt = useUnsavedChanges(when, allow);
  return (
    <DiscardChangesDialog
      open={prompt.asking}
      onStay={prompt.stay}
      onDiscard={prompt.leave}
      description={t("common.discard_changes_description")}
    />
  );
}

interface DiscardChangesDialogProps {
  open: boolean;
  onStay: () => void;
  onDiscard: () => void;
  description: string;
}

/** The question itself, shared by pages and dialogs. */
export function DiscardChangesDialog({
  open,
  onStay,
  onDiscard,
  description,
}: DiscardChangesDialogProps) {
  const { t } = useTranslation();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onStay();
      }}
      title={t("common.discard_changes_title")}
      description={description}
      cancelLabel={t("common.keep_editing")}
      confirmLabel={t("common.discard_changes")}
      variant="destructive"
      onConfirm={onDiscard}
    />
  );
}
