import type { Context } from "hono";

type BunServerLike = { timeout?: (req: Request, seconds: number) => void };

/**
 * Lets a request take its time. Bun closes a connection that carried nothing
 * for 10 seconds, which an answer that waits for a renderer can need. Without
 * a server of Bun's own, such as in a test, there is nothing to do.
 */
export function keepOpen(c: Context): void {
  const env = c.env as (BunServerLike & { server?: BunServerLike }) | undefined;
  const server = env?.server ?? env;
  server?.timeout?.(c.req.raw, 0);
}
