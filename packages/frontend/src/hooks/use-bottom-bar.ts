import { useEffect } from "react";

let shown = 0;

/**
 * Marks the page as having a bar along the bottom while `active`, so floating
 * buttons (such as Feedback) move above it. Counted, so two bars at once don't
 * clear each other's mark.
 */
export function useBottomBar(active = true) {
  useEffect(() => {
    if (!active) return;
    shown += 1;
    document.body.dataset.bottomBar = "";
    return () => {
      shown -= 1;
      if (shown === 0) delete document.body.dataset.bottomBar;
    };
  }, [active]);
}
