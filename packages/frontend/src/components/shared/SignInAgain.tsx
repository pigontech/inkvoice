import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { Dialog, DialogPortal } from "@/components/ui/dialog";
import { useTranslation } from "@/i18n";
import Login from "@/pages/Login";
import { useAuthStore } from "@/stores/auth.store";

/**
 * The sign-in page over a page that holds something unsaved, when the session
 * has ended. Nothing under it is unmounted, so whoever signs in is back in
 * their form. Only signing in or logging out closes it.
 */
export function SignInAgain() {
  const { t } = useTranslation();
  const open = useAuthStore((s) => s.signInAgain);
  const checkOtherTab = useAuthStore((s) => s.checkOtherTab);
  const popup = useRef<HTMLDivElement>(null);

  // Escape, Ctrl+K and Ctrl+S are listened for on the document, by the dialogs
  // and the page below. Nothing typed here gets that far.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const keep = (e: KeyboardEvent) => {
      if (e.target === document.body || popup.current?.contains(e.target as Node)) {
        e.stopPropagation();
      }
    };
    root.addEventListener("keydown", keep);
    return () => root.removeEventListener("keydown", keep);
  }, [open]);

  // Single sign-on and the like leave the page, so they open in a new tab.
  useEffect(() => {
    if (!open) return;
    const onReturn = () => {
      if (document.visibilityState === "visible") checkOtherTab();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [open, checkOtherTab]);

  // "Your session expired" would lie over the Save button of the page. Not in an
  // effect on `open`: that could take away what the sign-in itself has to say.
  useEffect(
    () =>
      useAuthStore.subscribe((now, before) => {
        if (before.signInAgain && !now.signInAgain) toast.dismiss();
      }),
    [],
  );

  return (
    <Dialog open={open} disablePointerDismissal>
      <DialogPortal>
        <DialogPrimitive.Popup
          ref={popup}
          aria-label={t("auth.sign_in")}
          className="fixed inset-0 z-50 overflow-y-auto bg-background outline-none"
        >
          <Login again />
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
