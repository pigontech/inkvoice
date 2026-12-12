import { create } from "zustand";
import { setDisplayFormats } from "@/lib/utils";

interface DisplayFormats {
  date_format?: string | null;
  number_format?: string | null;
}

interface DisplayFormatsState {
  /** True once the formats are known, or known to be unavailable. */
  ready: boolean;
  apply: (formats: DisplayFormats | null | undefined) => void;
  /** Go on without them, leaving the interface language to decide. */
  giveUp: () => void;
}

/**
 * Whether screens can write dates and amounts yet: the signed-in app waits for
 * the date and number formats from Settings (lib/utils setDisplayFormats), so
 * no page shows them one way and then another.
 */
export const useDisplayFormatsStore = create<DisplayFormatsState>((set) => ({
  ready: false,
  apply: (formats) => {
    setDisplayFormats(formats);
    set({ ready: true });
  },
  giveUp: () => set({ ready: true }),
}));
