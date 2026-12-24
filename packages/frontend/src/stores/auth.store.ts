import { create } from "zustand";
import { ApiError, api, setAuthToken, setOnUnauthorized } from "@/api/client";
import { hasUnsavedChanges } from "@/hooks/use-unsaved-changes";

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
  /** Nothing answered when the app asked who is signed in. */
  unreachable: boolean;
  /**
   * The session ended while there was something to lose. `user` and the page
   * stay as they are, and the sign-in page opens over them (SignInAgain).
   */
  signInAgain: boolean;
  /** Counts up when the pages start afresh after that sign-in, instead of going on. */
  pagesKey: number;
  /** Rejects with TWO_FACTOR_REQUIRED when a code has to follow (see verifyLogin). */
  login: (username: string, password: string) => Promise<void>;
  /** The second step. Resolves to the recovery codes left when one was used. */
  verifyLogin: (challenge: string, code: string) => Promise<number | undefined>;
  logout: () => Promise<void>;
  checkAuth: () => Promise<void>;
  /** While `signInAgain`: goes on when somebody has signed in in another tab. */
  checkOtherTab: () => Promise<void>;
  /** Switch to a replacement session the server issued (own password change, two-factor turned on). */
  adoptSessionToken: (token: string) => void;
}

export const useAuthStore = create<AuthState>((set, get) => {
  // Any API call that gets a 401 ends up here. Usually that signs the user out.
  // The guards of a form are down while it is saved, so a change that was
  // running counts as something to lose as well.
  setOnUnauthorized((changing) => {
    const { user, signInAgain } = get();
    if (signInAgain) return;
    // Support can't sign in again as the user they look into.
    if (user && !user.impersonation && (changing || hasUnsavedChanges())) {
      set({ token: null, signInAgain: true });
      return;
    }
    setAuthToken(null);
    set({ user: null, token: null, isLoading: false });
  });

  /**
   * Somebody has signed in. Over a page that waits for it, the same user goes
   * on in that page when it still holds something; `user` stays the same object,
   * so nothing on it is loaded again. In every other case the pages start afresh.
   */
  const signedIn = (user: User, token: string | null) => {
    setAuthToken(token);
    const { signInAgain, user: before, pagesKey } = get();
    const goOn = signInAgain && before?.id === user.id && hasUnsavedChanges();
    set({
      user: goOn ? before : user,
      token,
      isLoading: false,
      unreachable: false,
      signInAgain: false,
      pagesKey: signInAgain && !goOn ? pagesKey + 1 : pagesKey,
    });
  };

  return {
    user: null,
    token: null,
    isLoading: true,
    unreachable: false,
    signInAgain: false,
    pagesKey: 0,

    login: async (username: string, password: string) => {
      const res = await api.login(username, password);
      const { token, user } = res.data;
      signedIn(user, token);
    },

    verifyLogin: async (challenge: string, code: string) => {
      const res = await api.verifyLogin(challenge, code);
      const { token, user, recovery_codes_left } = res.data;
      signedIn(user, token);
      return recovery_codes_left;
    },

    logout: async () => {
      try {
        await api.logout();
      } catch {}
      setAuthToken(null);
      set({ user: null, token: null, isLoading: false, signInAgain: false });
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
      } catch (err) {
        // A proxy answers without a message of the app.
        const unreachable =
          !(err instanceof ApiError) ||
          ((err.status === 502 || err.status === 503) && err.message === "Request failed");
        // A handed-off token the server refused must not ride on later calls.
        setAuthToken(null);
        set({ user: null, token: null, isLoading: false, unreachable });
      }
    },

    checkOtherTab: async () => {
      try {
        const res = await api.getMe();
        // Its session is in the cookie; the token stays in that tab.
        if (get().signInAgain) signedIn(res.data, null);
      } catch {
        // Nobody has yet.
      }
    },

    adoptSessionToken: (token: string) => {
      setAuthToken(token);
      set({ token });
    },
  };
});
