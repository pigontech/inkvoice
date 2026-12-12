import { create } from "zustand";
import { api } from "@/api/client";
import { useDisplayFormatsStore } from "@/stores/display-formats.store";

interface SettingsState {
  settings: Record<string, string>;
  isLoading: boolean;
  fetchSettings: () => Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: {},
  isLoading: true,

  fetchSettings: async () => {
    try {
      const res = await api.getSettings();
      set({ settings: res.data, isLoading: false });
      // Saving Settings refetches them, so screens pick up a new format at once.
      useDisplayFormatsStore.getState().apply(res.data);
    } catch {
      set({ isLoading: false });
    }
  },
}));
