import { create } from "zustand";
import { api } from "@/api/client";
import { managesWorkspace } from "@/lib/roles";
import { useAuthStore } from "@/stores/auth.store";
import { useDisplayFormatsStore } from "@/stores/display-formats.store";

interface SettingsState {
  /** All of Settings for owners and Admins; other roles get the workspace defaults only. */
  settings: Record<string, string>;
  isLoading: boolean;
  fetchSettings: () => Promise<void>;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: {},
  isLoading: true,

  fetchSettings: async () => {
    try {
      const res = managesWorkspace(useAuthStore.getState().user)
        ? await api.getSettings()
        : await api.getWorkspaceDefaults();
      set({ settings: res.data, isLoading: false });
      // Saving Settings refetches them, so screens pick up a new format at once.
      useDisplayFormatsStore.getState().apply(res.data);
    } catch {
      set({ isLoading: false });
    }
  },
}));
