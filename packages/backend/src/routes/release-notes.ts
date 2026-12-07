import { Hono } from "hono";
import { getReleaseNotes } from "../services/release-notes.service";

// The "What's new" panel. Every signed-in user may read it: the notes are the
// project's public GitHub release notes.
const releaseNotes = new Hono();

releaseNotes.get("/", async (c) => {
  return c.json({ success: true, data: await getReleaseNotes() });
});

export { releaseNotes };
