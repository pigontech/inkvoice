// Release notes for the "What's new" panel, read from the project's GitHub
// releases. Like the update check, the server makes the request and caches the
// answer: browsers never contact GitHub, and UPDATE_CHECK=false switches both
// lookups off.
//
// The panel tells people what the running version and the ones before it
// brought, so releases newer than this build are left out. Admins learn about
// those from the update notice in the sidebar.

import { compare } from "../plugins/semver";
import { getEnv } from "../utils/env";
import { logger } from "../utils/logger";
import { safeFetchJson } from "../utils/safe-fetch";
import { APP_VERSION } from "../utils/version";
import { getSetting, updateSettings } from "./settings.service";
import {
  parseReleaseTag,
  UPDATE_CHECK_RETRY_MS,
  UPDATE_CHECK_TTL_MS,
} from "./update-check.service";

/** GitHub lists releases newest first; drafts are never visible without a token. */
export const RELEASES_API_URL =
  "https://api.github.com/repos/pigontech/inkvoice/releases?per_page=20";
export const RELEASES_PAGE_URL = "https://github.com/pigontech/inkvoice/releases";
const FETCH_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
/** Most releases kept. */
export const MAX_RELEASES = 20;
/** A longer release body is cut here. */
export const MAX_BODY_CHARS = 20_000;
const MAX_NAME_CHARS = 200;

export const RELEASE_NOTES_CACHE_KEY = "release_notes_cache";

export interface ReleaseNote {
  /** MAJOR.MINOR.PATCH */
  version: string;
  /** The release title as written on GitHub, often just the tag. */
  name: string;
  /** Date of the commit the release was cut from (ISO 8601). */
  date: string;
  /** GitHub-flavored Markdown. */
  body: string;
  url: string;
}

interface ReleaseNotesCache {
  releases: ReleaseNote[];
  checkedAt: string;
  /** Whether the lookup at `checkedAt` succeeded. */
  ok: boolean;
  /** The build that made the lookup, so an upgrade asks again at once. */
  version: string;
}

export interface ReleaseNotesResult {
  /** False when UPDATE_CHECK=false; nothing is fetched or cached then. */
  enabled: boolean;
  current: string;
  /** Newest first, none newer than `current`. */
  releases: ReleaseNote[];
  releases_url: string;
}

/** Resolves with GitHub's release list as JSON. */
export type ReleaseListFetcher = () => Promise<unknown>;

/**
 * Turns GitHub's release list into release notes: stable releases only,
 * newest first. Null when the answer is not a release list at all.
 */
export function parseReleases(payload: unknown): ReleaseNote[] | null {
  if (!Array.isArray(payload)) return null;
  const notes: ReleaseNote[] = [];
  for (const item of payload) {
    if (!item || typeof item !== "object") continue;
    const release = item as Record<string, unknown>;
    if (release.draft === true || release.prerelease === true) continue;
    const version = parseReleaseTag(release.tag_name);
    if (!version || notes.some((note) => note.version === version)) continue;
    // created_at is the date of the tagged commit. A draft published later
    // keeps it, while published_at moves to the day it went public.
    const date = [release.created_at, release.published_at].find(
      (value): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value)),
    );
    if (!date) continue;
    const name = typeof release.name === "string" ? release.name.trim() : "";
    const body = typeof release.body === "string" ? release.body.replace(/\r\n?/g, "\n") : "";
    notes.push({
      version,
      name: name.slice(0, MAX_NAME_CHARS),
      date,
      body: body.slice(0, MAX_BODY_CHARS),
      url: `${RELEASES_PAGE_URL}/tag/${encodeURIComponent(String(release.tag_name).trim())}`,
    });
  }
  notes.sort((a, b) => compare(b.version, a.version));
  return notes.slice(0, MAX_RELEASES);
}

const fetchReleasesFromGitHub: ReleaseListFetcher = () =>
  safeFetchJson(RELEASES_API_URL, {
    timeoutMs: FETCH_TIMEOUT_MS,
    maxBytes: MAX_RESPONSE_BYTES,
    headers: {
      Accept: "application/vnd.github+json",
      // GitHub rejects API requests without a User-Agent.
      "User-Agent": `inkvoice/${APP_VERSION}`,
    },
  });

let fetcher: ReleaseListFetcher = fetchReleasesFromGitHub;

/** Replace the release lookup (tests, or a host with its own source). Null restores the default. */
export function setReleaseListFetcher(fn: ReleaseListFetcher | null): void {
  fetcher = fn ?? fetchReleasesFromGitHub;
}

function isNote(value: unknown): value is ReleaseNote {
  if (!value || typeof value !== "object") return false;
  const note = value as Record<string, unknown>;
  return (
    parseReleaseTag(note.version) === note.version &&
    typeof note.name === "string" &&
    typeof note.date === "string" &&
    typeof note.body === "string" &&
    typeof note.url === "string"
  );
}

function readCache(): ReleaseNotesCache | null {
  const raw = getSetting(RELEASE_NOTES_CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ReleaseNotesCache>;
    if (typeof parsed.checkedAt !== "string" || !Array.isArray(parsed.releases)) return null;
    return {
      releases: parsed.releases.filter(isNote),
      checkedAt: parsed.checkedAt,
      ok: parsed.ok === true,
      version: typeof parsed.version === "string" ? parsed.version : "",
    };
  } catch {
    return null;
  }
}

function isFresh(cache: ReleaseNotesCache): boolean {
  if (cache.version !== APP_VERSION) return false;
  const at = Date.parse(cache.checkedAt);
  if (Number.isNaN(at)) return false;
  return Date.now() - at < (cache.ok ? UPDATE_CHECK_TTL_MS : UPDATE_CHECK_RETRY_MS);
}

async function refresh(previous: ReleaseNotesCache | null): Promise<ReleaseNotesCache> {
  let releases: ReleaseNote[] | null = null;
  try {
    releases = parseReleases(await fetcher());
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "Release notes lookup failed");
  }
  // A failed lookup keeps the notes it already had.
  const cache: ReleaseNotesCache = {
    releases: releases ?? previous?.releases ?? [],
    checkedAt: new Date().toISOString(),
    ok: releases !== null,
    version: APP_VERSION,
  };
  updateSettings({ [RELEASE_NOTES_CACHE_KEY]: JSON.stringify(cache) });
  return cache;
}

// Every signed-in browser asks on load, so requests that find the cache stale
// at the same moment share one lookup.
let inflight: Promise<ReleaseNotesCache> | null = null;

export async function getReleaseNotes(): Promise<ReleaseNotesResult> {
  const base = { current: APP_VERSION, releases_url: RELEASES_PAGE_URL };
  if (!getEnv().UPDATE_CHECK) return { ...base, enabled: false, releases: [] };

  let cache = readCache();
  if (!cache || !isFresh(cache)) {
    if (!inflight) {
      inflight = refresh(cache).finally(() => {
        inflight = null;
      });
    }
    cache = await inflight;
  }

  return {
    ...base,
    enabled: true,
    releases: cache.releases.filter((note) => compare(note.version, APP_VERSION) <= 0),
  };
}
