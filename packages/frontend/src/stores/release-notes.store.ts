import { create } from "zustand";
import { api } from "@/api/client";
import {
  compareVersions,
  type ReleaseNotes,
  readSeenVersion,
  unseenVersions,
  writeSeenVersion,
} from "@/lib/release-notes";

interface ReleaseNotesState {
  notes: ReleaseNotes | null;
  userId: string | null;
  /** The newest version this user saw in the panel. */
  seen: string | null;
  /** What was new when the panel opened: those cards keep their "New" tag. */
  fresh: string[];
  open: boolean;
  /** The release shown in full, or null for the list. */
  version: string | null;
  load: (userId: string) => void;
  openPanel: (version?: string | null) => void;
  showRelease: (version: string | null) => void;
  close: () => void;
}

let loading: Promise<void> | null = null;

export const useReleaseNotesStore = create<ReleaseNotesState>((set, get) => ({
  notes: null,
  userId: null,
  seen: null,
  fresh: [],
  open: false,
  version: null,

  // Once per page load and user; a failed request leaves the panel hidden.
  load: (userId) => {
    const state = get();
    if (state.userId === userId && (state.notes || loading)) return;
    set({ userId, seen: readSeenVersion(userId), notes: null, fresh: [] });
    const request = api
      .getReleaseNotes()
      .then((res) => {
        if (get().userId === userId) set({ notes: res.data });
      })
      .catch(() => {})
      .finally(() => {
        if (loading === request) loading = null;
      });
    loading = request;
  },

  openPanel: (version = null) => {
    const { notes, seen, userId } = get();
    if (!notes) return;
    const fresh = unseenVersions(notes, seen);
    const caughtUp =
      seen === null || compareVersions(notes.current, seen) > 0 ? notes.current : seen;
    if (userId && caughtUp !== seen) writeSeenVersion(userId, caughtUp);
    set({ open: true, version, fresh, seen: caughtUp });
  },

  showRelease: (version) => set({ version }),

  close: () => set({ open: false, version: null }),
}));

/** How many releases this user has not seen yet. */
export function useUnseenReleaseCount(): number {
  return useReleaseNotesStore((s) => unseenVersions(s.notes, s.seen).length);
}
