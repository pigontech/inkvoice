import type { Context } from "hono";
import { getDb } from "../database/connection";
import { UI_LANGUAGES } from "../types/user";

/**
 * The language to answer somebody in: the one they picked for the app, else
 * the first of ours their device asks for, else English.
 */
export function requestLanguage(c: Context): (typeof UI_LANGUAGES)[number] {
  const user = getDb()
    .query("SELECT language FROM users WHERE id = ?")
    .get(c.get("userId") ?? null) as { language: string | null } | null;
  const asked = (c.req.header("accept-language") ?? "").toLowerCase().split(",");
  for (const wanted of [user?.language, ...asked.map((part) => part.trim().slice(0, 2))]) {
    const language = UI_LANGUAGES.find((ours) => ours === wanted);
    if (language) return language;
  }
  return "en";
}
