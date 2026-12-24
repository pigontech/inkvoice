import { useEffect, useRef } from "react";

const PAUSE = 5_000;
/** Something is open that a new state of the page could take away: a dialog, a menu, a list. */
const OPEN = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Reads a page's document again when its tab or window comes back: the customer
 * may have paid or answered in the meantime. Not before it was loaded once, not
 * while something is open over the page, and at most once in five seconds.
 */
export function useReloadOnReturn(reload: () => Promise<unknown>, loaded: boolean): void {
  const last = useRef(0);
  useEffect(() => {
    if (!loaded) return;
    const onReturn = () => {
      if (document.visibilityState !== "visible" || document.querySelector(OPEN)) return;
      if (Date.now() - last.current < PAUSE) return;
      last.current = Date.now();
      // Offline, or the document is gone: the next click says so.
      reload().catch(() => {});
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [reload, loaded]);
}
