import type { Context } from "hono";
import { setCookie } from "hono/cookie";
import { getEnv } from "./env";
import { type SignableJWTPayload, signToken } from "./jwt";

/** Signs a session and hands it to this browser as its cookie. */
export async function startBrowserSession(
  c: Context,
  payload: SignableJWTPayload,
): Promise<string> {
  const env = getEnv();
  const token = await signToken(payload);
  // Strict locks the cookie to same-site requests, defeating CSRF on
  // mutating endpoints. The auth cookie isn't read on cross-site links:
  // bookmarks and direct navigations still work because Strict applies to
  // top-level navigations the same way as Lax for already-set cookies.
  setCookie(c, "session", token, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: "Strict",
    maxAge: env.SESSION_TTL,
    path: "/",
  });
  return token;
}
