// What's new marks releases a user has not seen and lays them out as cards.

import { describe, expect, test } from "bun:test";
import {
  compareVersions,
  type ReleaseNote,
  type ReleaseNotes,
  releaseTitle,
  splitReleases,
  unseenVersions,
} from "@/lib/release-notes";

function note(version: string, name = `v${version}`): ReleaseNote {
  return {
    version,
    name,
    date: "2026-12-07T10:35:48Z",
    body: `Notes for ${version}`,
    url: `https://github.com/pigontech/inkvoice/releases/tag/v${version}`,
  };
}

const notes: ReleaseNotes = {
  enabled: true,
  current: "0.6.0",
  releases: [note("0.6.0"), note("0.5.0"), note("0.4.0"), note("0.3.10"), note("0.3.9")],
  releases_url: "https://github.com/pigontech/inkvoice/releases",
};

describe("compareVersions", () => {
  test("compares numerically, part by part", () => {
    expect(compareVersions("0.3.10", "0.3.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
    expect(compareVersions("0.6.0", "0.6.0")).toBe(0);
    expect(compareVersions("0.5.0", "0.6.0")).toBeLessThan(0);
  });
});

describe("unseenVersions", () => {
  test("someone who never opened the panel hears about the version they run", () => {
    expect(unseenVersions(notes, null)).toEqual(["0.6.0"]);
  });

  test("after that, every release newer than the last one seen", () => {
    expect(unseenVersions(notes, "0.4.0")).toEqual(["0.6.0", "0.5.0"]);
    expect(unseenVersions(notes, "0.6.0")).toEqual([]);
  });

  test("a build with no release of its own has nothing new at first", () => {
    expect(unseenVersions({ ...notes, current: "0.6.1" }, null)).toEqual([]);
  });

  test("nothing is new while the feature is off or not loaded", () => {
    expect(unseenVersions({ ...notes, enabled: false }, null)).toEqual([]);
    expect(unseenVersions(null, null)).toEqual([]);
  });
});

describe("splitReleases", () => {
  test("new releases become cards, the rest a list", () => {
    const { cards, earlier } = splitReleases(notes.releases, ["0.6.0", "0.5.0"]);
    expect(cards.map((n) => n.version)).toEqual(["0.6.0", "0.5.0"]);
    expect(earlier.map((n) => n.version)).toEqual(["0.4.0", "0.3.10", "0.3.9"]);
  });

  test("with nothing new, the newest release is the card", () => {
    const { cards, earlier } = splitReleases(notes.releases, []);
    expect(cards.map((n) => n.version)).toEqual(["0.6.0"]);
    expect(earlier).toHaveLength(4);
  });

  test("no releases, no cards", () => {
    expect(splitReleases([], [])).toEqual({ cards: [], earlier: [] });
  });
});

describe("releaseTitle", () => {
  test("a title that is only the tag reads as the product and version", () => {
    expect(releaseTitle(note("0.6.0"), "Inkvoice 0.6.0")).toBe("Inkvoice 0.6.0");
    expect(releaseTitle(note("0.6.0", "0.6.0"), "Inkvoice 0.6.0")).toBe("Inkvoice 0.6.0");
    expect(releaseTitle(note("0.6.0", " "), "Inkvoice 0.6.0")).toBe("Inkvoice 0.6.0");
  });

  test("a written title is kept", () => {
    expect(releaseTitle(note("0.7.0", "Time tracking"), "Inkvoice 0.7.0")).toBe("Time tracking");
  });
});
