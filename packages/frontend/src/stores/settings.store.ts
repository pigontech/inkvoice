import { create } from "zustand";
import { api } from "@/api/client";
import { managesWorkspace } from "@/lib/roles";
import { useAuthStore } from "@/stores/auth.store";
import { useDisplayFormatsStore } from "@/stores/display-formats.store";

interface SettingsState {
  /** All of Settings for owners and Admins; other roles get the workspace defaults only. */
  settings: Record<string, string>;
  isLoading: boolean;
  /** They could not be read, not even once: `settings` says nothing about the workspace. */
  failed: boolean;
  fetchSettings: () => Promise<void>;
}

const nothingRead = { settings: {}, isLoading: true, failed: false };
// Counts the users: an answer for the one before is not for the next one.
let turn = 0;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...nothingRead,

  fetchSettings: async () => {
    const asked = turn;
    try {
      const res = managesWorkspace(useAuthStore.getState().user)
        ? await api.getSettings()
        : await api.getWorkspaceDefaults();
      if (asked !== turn) return;
      set({ settings: res.data, isLoading: false, failed: false });
      // Saving Settings refetches them, so screens pick up a new format at once.
      useDisplayFormatsStore.getState().apply(res.data);
    } catch {
      // What was read before stays.
      if (asked === turn && get().isLoading) set({ isLoading: false, failed: true });
    }
  },
}));

// Whoever signs in next in this tab starts without the settings of the one
// before. The same user signing in again over an open form keeps them.
useAuthStore.subscribe((now, before) => {
  if (!before.user || before.user.id === now.user?.id) return;
  turn++;
  useSettingsStore.setState(nothingRead);
});
