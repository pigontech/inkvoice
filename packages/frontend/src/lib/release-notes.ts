/** A release as GET /release-notes lists it. */
export interface ReleaseNote {
  version: string;
  /** The title on GitHub, often just the tag. */
  name: string;
  date: string;
  /** GitHub-flavored Markdown. */
  body: string;
  url: string;
}

/** Answer of GET /release-notes. */
export interface ReleaseNotes {
  /** False when the server's UPDATE_CHECK=false: the panel stays hidden. */
  enabled: boolean;
  current: string;
  /** Newest first, none newer than `current`. */
  releases: ReleaseNote[];
  releases_url: string;
}

/** MAJOR.MINOR.PATCH comparison: negative, zero or positive like a sort. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The releases to mark as new. Someone who has never opened the panel hears
 * about the version they run, not every release before it; after that, about
 * each release newer than the last one they saw.
 */
export function unseenVersions(notes: ReleaseNotes | null, seen: string | null): string[] {
  if (!notes?.enabled) return [];
  if (seen === null) {
    return notes.releases.some((note) => note.version === notes.current) ? [notes.current] : [];
  }
  return notes.releases
    .filter((note) => compareVersions(note.version, seen) > 0)
    .map((note) => note.version);
}

/**
 * Cards for the new releases, or for the newest one when nothing is new; a
 * compact list for the rest.
 */
export function splitReleases(
  releases: ReleaseNote[],
  fresh: readonly string[],
): { cards: ReleaseNote[]; earlier: ReleaseNote[] } {
  const cards = releases.filter((note) => fresh.includes(note.version));
  if (cards.length === 0 && releases.length > 0) cards.push(releases[0]);
  return { cards, earlier: releases.filter((note) => !cards.includes(note)) };
}

/** The release's own title, or `fallback` when GitHub's title is only the tag. */
export function releaseTitle(note: ReleaseNote, fallback: string): string {
  const name = note.name.trim();
  return !name || name.replace(/^v/i, "") === note.version ? fallback : name;
}

const SEEN_KEY = "inkvoice-release-notes-seen";

/** The newest version this user saw in the panel, in this browser. */
export function readSeenVersion(userId: string): string | null {
  try {
    const value = localStorage.getItem(`${SEEN_KEY}:${userId}`);
    return value && /^\d+\.\d+\.\d+$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeSeenVersion(userId: string, version: string): void {
  try {
    localStorage.setItem(`${SEEN_KEY}:${userId}`, version);
  } catch {
    // Private mode or a full quota: the badge comes back next time.
  }
}
