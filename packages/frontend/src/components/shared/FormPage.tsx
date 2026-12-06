import { Loader2, Save } from "lucide-react";
import { type FormEvent, type ReactNode, useRef } from "react";
import { UnsavedChangesPrompt } from "@/components/shared/UnsavedChangesPrompt";
import { Button } from "@/components/ui/button";
import { useBottomBar } from "@/hooks/use-bottom-bar";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface FormHeaderProps {
  title: ReactNode;
  /** After the title, such as a status badge. */
  status?: ReactNode;
  /** In this order: other actions, Cancel, then the main action. */
  actions: ReactNode;
  /** Phones show the actions in a bar at the bottom instead. */
  actionsOnPhoneBar?: boolean;
  /**
   * True for the bar at the top of a page, which stays in view while the page
   * scrolls (from md up). False for a plain row inside a section of a page,
   * such as a settings tab.
   */
  sticky?: boolean;
  className?: string;
}

/**
 * The top of a form page: title and status on the left, the actions on the
 * right. The negative insets cancel main's padding, which sticky offsets are
 * measured from, as in the invoice form's toolbar.
 */
export function FormHeader({
  title,
  status,
  actions,
  actionsOnPhoneBar,
  sticky = true,
  className,
}: FormHeaderProps) {
  return (
    <div
      className={cn(
        "mb-5 flex flex-wrap items-center gap-x-3 gap-y-2",
        sticky &&
          "z-20 -mx-4 -mt-4 min-h-[58px] border-b border-border bg-background/95 px-4 py-3 backdrop-blur md:sticky md:-top-5 md:-mx-6 md:-mt-5 md:px-6",
        className,
      )}
    >
      <h1 className="text-[22px] leading-[30px] font-semibold tracking-[-0.01em]">{title}</h1>
      {status}
      <div
        className={cn(
          "ml-auto flex flex-wrap items-center gap-2",
          actionsOnPhoneBar && "hidden md:flex",
        )}
      >
        {actions}
      </div>
    </div>
  );
}

/** Phones: a form page's actions stay at the bottom of the screen. */
export function PhoneFormBar({ children }: { children: ReactNode }) {
  useBottomBar();
  return (
    <div className="sticky -bottom-6 z-20 -mx-4 -mb-6 mt-6 flex items-center justify-end gap-2 border-t border-border bg-card px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden">
      {children}
    </div>
  );
}

interface FormPageProps {
  title: ReactNode;
  status?: ReactNode;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  /** Leaves the page; labelled Back when the page is read-only. */
  onCancel: () => void;
  /** The main action's label. Omit for a read-only page, which has no main action. */
  submitLabel?: string;
  submitting?: boolean;
  /** Shown on the main action while it runs; "Saving…" unless given. */
  submittingLabel?: string;
  /** Actions before Cancel, such as Test PDF. */
  extraActions?: ReactNode;
  /** "form" for one column of cards, "full" for pages that lay out their own columns. */
  width?: "form" | "full";
  /** The fields hold unsaved changes: leaving the page asks first. */
  dirty?: boolean;
  children: ReactNode;
}

/**
 * The layout every form page shares: a header with the title and the actions
 * in one order (Cancel, then the main action), the fields at one width, and on
 * phones the actions in a bar at the bottom of the screen.
 */
export function FormPage({
  title,
  status,
  onSubmit,
  onCancel,
  submitLabel,
  submitting,
  submittingLabel,
  extraActions,
  width = "form",
  dirty = false,
  children,
}: FormPageProps) {
  const { t } = useTranslation();
  const formRef = useRef<HTMLFormElement>(null);
  const readOnly = !submitLabel;

  const submit = (e: FormEvent<HTMLFormElement>) => {
    onSubmit(e);
    // When the check fails, go to the first field to fix: it may be out of
    // view, or hidden under the sticky header.
    requestAnimationFrame(() => {
      const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (!field) return;
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: "center" });
    });
  };

  const actions = (
    <>
      {extraActions}
      <Button type="button" variant="outline" onClick={onCancel} disabled={submitting}>
        {readOnly ? t("common.back") : t("common.cancel")}
      </Button>
      {!readOnly && (
        <Button type="submit" disabled={submitting}>
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {submitting ? (submittingLabel ?? t("common.saving")) : submitLabel}
        </Button>
      )}
    </>
  );

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="flex min-h-full flex-col">
      <FormHeader title={title} status={status} actions={actions} actionsOnPhoneBar={!readOnly} />
      <div className={cn("w-full flex-1 space-y-6", width === "form" && "max-w-2xl")}>
        {children}
      </div>
      {!readOnly && <PhoneFormBar>{actions}</PhoneFormBar>}
      <UnsavedChangesPrompt when={dirty && !readOnly && !submitting} />
    </form>
  );
}
