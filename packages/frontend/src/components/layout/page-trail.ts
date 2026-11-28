import { useEffect } from "react";
import { create } from "zustand";

export interface TrailItem {
  label: string;
  href?: string;
}

interface PageTrailState {
  trail: TrailItem[] | null;
  setTrail: (trail: TrailItem[] | null) => void;
}

/** The breadcrumb trail a page shows in the top bar instead of the section name. */
export const usePageTrailStore = create<PageTrailState>((set) => ({
  trail: null,
  setTrail: (trail) => set({ trail }),
}));

/**
 * Shows `trail` in the top bar while the calling page is mounted, for example
 * Invoices / New invoice. Pass null until the page knows its labels.
 */
export function usePageTrail(trail: TrailItem[] | null) {
  const setTrail = usePageTrailStore((s) => s.setTrail);
  // A string key, so a new array with the same items doesn't re-run the effect.
  const key = trail ? JSON.stringify(trail) : "";
  useEffect(() => {
    setTrail(key ? (JSON.parse(key) as TrailItem[]) : null);
    return () => setTrail(null);
  }, [key, setTrail]);
}
