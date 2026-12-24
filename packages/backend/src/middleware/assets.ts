import { resolve } from "node:path";
import type { Context } from "hono";

/**
 * The built files of the frontend, under /assets. Browsers get scripts and
 * styles compressed, once per file: many installs have no proxy that does it,
 * and they shrink to a third.
 */
export function serveAssets(dist: string) {
  const root = resolve(dist);
  const compressed = new Map<string, Uint8Array<ArrayBuffer>>();

  return async (c: Context) => {
    const filePath = resolve(root, `.${c.req.path}`);
    if (!filePath.startsWith(root)) return c.notFound();
    const file = Bun.file(filePath);
    if (!(await file.exists())) return c.notFound();

    const headers = new Headers({
      "Content-Type": file.type || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    if (!/\.(js|css)$/.test(filePath)) return new Response(file, { headers });

    headers.set("Vary", "Accept-Encoding");
    if (!c.req.header("Accept-Encoding")?.includes("gzip")) return new Response(file, { headers });
    let body = compressed.get(filePath);
    if (!body) {
      body = Bun.gzipSync(await file.bytes());
      compressed.set(filePath, body);
    }
    headers.set("Content-Encoding", "gzip");
    return new Response(body, { headers });
  };
}
