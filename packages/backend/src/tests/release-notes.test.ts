import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { unlinkSync } from "node:fs";
import type { Hono } from "hono";
import { createApp } from "../app";
import { closeDatabase, getDb, initDatabase } from "../database/connection";
import { runMigrations } from "../database/migrations";
import { seed } from "../database/seed";
import {
  getReleaseNotes,
  MAX_BODY_CHARS,
  parseReleases,
  RELEASE_NOTES_CACHE_KEY,
  RELEASES_PAGE_URL,
  setReleaseListFetcher,
} from "../services/release-notes.service";
import { getAllSettings, stripInternalSettings } from "../services/settings.service";
import { UPDATE_CHECK_RETRY_MS, UPDATE_CHECK_TTL_MS } from "../services/update-check.service";
import { resetEnvCache } from "../utils/env";
import { APP_VERSION } from "../utils/version";

const TEST_DB = "./data/test-release-notes.db";

let app: Hono;
let token: string;

/** A release one minor version above the running build. */
const NEWER = (() => {
  const [major, minor] = APP_VERSION.split(".").map(Number);
  return `${major}.${minor + 1}.0`;
})();
const OLDER = "0.0.1";

/** One entry of GitHub's release list. */
function release(tag: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: tag,
    name: tag,
    draft: false,
    prerelease: false,
    created_at: "2026-12-05T21:23:26Z",
    published_at: "2026-12-07T10:36:03Z",
    body: `Notes for ${tag}`,
    html_url: "https://example.com/not-used",
    ...extra,
  };
}

const LIST = [release(`v${NEWER}`), release(`v${APP_VERSION}`), release(`v${OLDER}`)];

function clearCache(): void {
  getDb().query("DELETE FROM settings WHERE key = ?").run(RELEASE_NOTES_CACHE_KEY);
}

/** Rewrite the cached lookup so it looks `ageMs` old, optionally from another build. */
function ageCache(ageMs: number, version?: string): void {
  const row = getDb()
    .query("SELECT value FROM settings WHERE key = ?")
    .get(RELEASE_NOTES_CACHE_KEY) as { value: string };
  const cache = JSON.parse(row.value);
  cache.checkedAt = new Date(Date.now() - ageMs).toISOString();
  if (version) cache.version = version;
  getDb()
    .query("UPDATE settings SET value = ? WHERE key = ?")
    .run(JSON.stringify(cache), RELEASE_NOTES_CACHE_KEY);
}

async function loginAs(username: string, password: string): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return ((await res.json()) as { data: { token: string } }).data.token;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = TEST_DB;
  process.env.ADMIN_USER = "admin";
  process.env.ADMIN_PASS = "admin-password-1";
  process.env.JWT_SECRET = "test-secret-that-is-at-least-32-chars";
  process.env.RATE_LIMIT_ENABLED = "false";
  delete process.env.UPDATE_CHECK;
  resetEnvCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {
      // no stale file
    }
  }

  initDatabase();
  runMigrations();
  await seed();
  app = createApp();
  token = await loginAs("admin", "admin-password-1");
});

afterEach(() => {
  setReleaseListFetcher(null);
  delete process.env.UPDATE_CHECK;
  resetEnvCache();
  clearCache();
});

afterAll(() => {
  closeDatabase();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      unlinkSync(TEST_DB + suffix);
    } catch {
      // best effort
    }
  }
});

describe("parseReleases", () => {
  test("keeps stable releases, newest first", () => {
    const notes = parseReleases([
      release("v0.3.2"),
      release("v0.10.0"),
      release("v0.4.0-rc.1"),
      release("v0.5.0", { prerelease: true }),
      release("v0.6.0", { draft: true }),
      release("nightly"),
      release("0.9.1"),
      "junk",
      null,
    ]);
    expect(notes?.map((n) => n.version)).toEqual(["0.10.0", "0.9.1", "0.3.2"]);
  });

  test("dates a release by its commit, not by when a draft went public", () => {
    const [note] = parseReleases([release("v0.5.0")]) ?? [];
    expect(note.date).toBe("2026-12-05T21:23:26Z");
    const [fallback] = parseReleases([release("v0.5.0", { created_at: null })]) ?? [];
    expect(fallback.date).toBe("2026-12-07T10:36:03Z");
    expect(parseReleases([release("v0.5.0", { created_at: 1, published_at: "never" })])).toEqual(
      [],
    );
  });

  test("links to the release page on GitHub, whatever the payload says", () => {
    const [note] = parseReleases([release("v0.5.0")]) ?? [];
    expect(note.url).toBe(`${RELEASES_PAGE_URL}/tag/v0.5.0`);
  });

  test("normalizes line endings and caps the body", () => {
    const [crlf] = parseReleases([release("v0.5.0", { body: "a\r\nb\rc" })]) ?? [];
    expect(crlf.body).toBe("a\nb\nc");
    const [long] =
      parseReleases([release("v0.5.0", { body: "x".repeat(MAX_BODY_CHARS + 10) })]) ?? [];
    expect(long.body.length).toBe(MAX_BODY_CHARS);
    const [empty] = parseReleases([release("v0.5.0", { body: null, name: null })]) ?? [];
    expect(empty).toMatchObject({ body: "", name: "" });
  });

  test("keeps one entry per version", () => {
    const notes = parseReleases([release("v0.5.0"), release("0.5.0", { body: "again" })]);
    expect(notes).toHaveLength(1);
    expect(notes?.[0].body).toBe("Notes for v0.5.0");
  });

  test("anything but a list is no answer", () => {
    expect(parseReleases({ message: "API rate limit exceeded" })).toBeNull();
    expect(parseReleases(null)).toBeNull();
    expect(parseReleases([])).toEqual([]);
  });
});

describe("getReleaseNotes", () => {
  test("lists the running release and older ones, never a newer one", async () => {
    setReleaseListFetcher(async () => LIST);
    const result = await getReleaseNotes();
    expect(result).toMatchObject({
      enabled: true,
      current: APP_VERSION,
      releases_url: RELEASES_PAGE_URL,
    });
    expect(result.releases.map((n) => n.version)).toEqual([APP_VERSION, OLDER]);
  });

  test("answers from the cache until the TTL passes", async () => {
    let calls = 0;
    setReleaseListFetcher(async () => {
      calls++;
      return LIST;
    });
    await getReleaseNotes();
    await getReleaseNotes();
    expect(calls).toBe(1);

    ageCache(UPDATE_CHECK_TTL_MS + 1000);
    await getReleaseNotes();
    expect(calls).toBe(2);
  });

  test("an upgrade asks again at once", async () => {
    let calls = 0;
    setReleaseListFetcher(async () => {
      calls++;
      return LIST;
    });
    await getReleaseNotes();
    ageCache(0, OLDER);
    await getReleaseNotes();
    expect(calls).toBe(2);
  });

  test("requests that find the cache stale together share one lookup", async () => {
    let calls = 0;
    setReleaseListFetcher(async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return LIST;
    });
    const results = await Promise.all([getReleaseNotes(), getReleaseNotes(), getReleaseNotes()]);
    expect(calls).toBe(1);
    for (const result of results) expect(result.releases).toHaveLength(2);
  });

  test("a failed lookup answers an empty list and is retried after the shorter back-off", async () => {
    let calls = 0;
    setReleaseListFetcher(async () => {
      calls++;
      throw new Error("offline");
    });
    const first = await getReleaseNotes();
    expect(first).toMatchObject({ enabled: true, releases: [] });

    await getReleaseNotes();
    expect(calls).toBe(1);

    ageCache(UPDATE_CHECK_RETRY_MS + 1000);
    await getReleaseNotes();
    expect(calls).toBe(2);
  });

  test("a failed refresh keeps the notes it already had", async () => {
    setReleaseListFetcher(async () => LIST);
    await getReleaseNotes();
    ageCache(UPDATE_CHECK_TTL_MS + 1000);

    setReleaseListFetcher(async () => ({ message: "API rate limit exceeded" }));
    const result = await getReleaseNotes();
    expect(result.releases.map((n) => n.version)).toEqual([APP_VERSION, OLDER]);
  });

  test("UPDATE_CHECK=false makes no request and stores nothing", async () => {
    process.env.UPDATE_CHECK = "false";
    resetEnvCache();
    let calls = 0;
    setReleaseListFetcher(async () => {
      calls++;
      return LIST;
    });
    const result = await getReleaseNotes();
    expect(result).toMatchObject({ enabled: false, current: APP_VERSION, releases: [] });
    expect(calls).toBe(0);
    expect(getAllSettings()[RELEASE_NOTES_CACHE_KEY]).toBeUndefined();
  });

  test("the cache never reaches the settings payload", async () => {
    setReleaseListFetcher(async () => LIST);
    await getReleaseNotes();
    expect(getAllSettings()[RELEASE_NOTES_CACHE_KEY]).toBeDefined();
    expect(stripInternalSettings(getAllSettings())[RELEASE_NOTES_CACHE_KEY]).toBeUndefined();
  });
});

describe("GET /api/v1/release-notes", () => {
  test("returns the notes to an admin", async () => {
    setReleaseListFetcher(async () => LIST);
    const res = await app.request("/api/v1/release-notes", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; data: { releases: unknown[] } };
    expect(body.success).toBe(true);
    expect(body.data.releases).toHaveLength(2);
  });

  test("returns the notes to a signed-in user who is not an admin", async () => {
    const create = await app.request("/api/v1/users", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "viewer-release-notes",
        password: "viewer-password-1",
        display_name: "Viewer",
        role: "Viewer",
      }),
    });
    expect(create.status).toBeLessThan(300);
    const viewerToken = await loginAs("viewer-release-notes", "viewer-password-1");
    setReleaseListFetcher(async () => LIST);
    const res = await app.request("/api/v1/release-notes", {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    expect(res.status).toBe(200);
  });

  test("rejects an unauthenticated request", async () => {
    const res = await app.request("/api/v1/release-notes");
    expect(res.status).toBe(401);
  });
});
