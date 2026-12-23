import { create } from "zustand";
import { api, setAuthToken, setOnUnauthorized } from "@/api/client";

interface User {
  id: string;
  username: string;
  email: string | null;
  display_name: string | null;
  is_admin: boolean;
  /** The interface language they picked; null or undefined until they do. */
  language?: string | null;
  /** RBAC role ("Owner" | "Admin" | …); null/undefined on legacy rows. */
  role?: string | null;
  permissions?: { resource: string; action: string }[];
  /** What the server lets this user do, per resource (see hooks/use-can.ts). */
  access?: Partial<Record<string, string[]>>;
  /** Present when the current session was minted via the ops impersonation flow. */
  impersonation?: { impersonator_id: string; reason: string | null } | null;
}

interface AuthState {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  /** Rejects with TWO_FACTOR_REQUIRED when a code has to follow (see verifyLogin). */
  login: (username: string, password: string) => Promise<void>;
  /** The second step. Resolves to the recovery codes left when one was used. */
  verifyLogin: (challenge: string, code: string) => Promise<number | undefined>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  /** Switch to a replacement session the server issued (own password change, two-factor turned on). */
  adoptSessionToken: (token: string) => void;
}

export const useAuthStore = create<AuthState>((set) => {
  // Register the 401 callback so any API call that gets 401 clears auth state
  setOnUnauthorized(() => {
    setAuthToken(null);
    set({ user: null, token: null, isLoading: false });
  });

  return {
    user: null,
    token: null,
    isLoading: true,

    login: async (username: string, password: string) => {
      const res = await api.login(username, password);
      const { token, user } = res.data;
      setAuthToken(token);
      set({ user, token, isLoading: false });
    },

    verifyLogin: async (challenge: string, code: string) => {
      const res = await api.verifyLogin(challenge, code);
      const { token, user, recovery_codes_left } = res.data;
      setAuthToken(token);
      set({ user, token, isLoading: false });
      return recovery_codes_left;
    },

    logout: async () => {
      try {
        await api.logout();
      } catch {}
      setAuthToken(null);
      set({ user: null, token: null, isLoading: false });
    },

    checkAuth: async () => {
      // A session handed off via the URL (an overlay's impersonation flow
      // opens `/#token=…`). Only the fragment on the root path counts: a
      // fragment stays out of server and proxy logs and the Referer header, and
      // ?token= belongs to other pages (the password-reset link, for one),
      // whose secret must never be sent as a session. Strip it either way.
      const handoff =
        window.location.pathname === "/"
          ? new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token")
          : null;
      if (handoff) {
        setAuthToken(handoff);
        set({ token: handoff });
        window.history.replaceState({}, "", `${window.location.pathname}${window.location.search}`);
      }

      try {
        const res = await api.getMe();
        set({ user: res.data, isLoading: false });
      } catch {
        // A handed-off token the server refused must not ride on later calls.
        setAuthToken(null);
        set({ user: null, token: null, isLoading: false });
      }
    },

    adoptSessionToken: (token: string) => {
      setAuthToken(token);
      set({ token });
    },
  };
});
