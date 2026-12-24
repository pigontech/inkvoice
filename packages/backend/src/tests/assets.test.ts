import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { serveAssets } from "../middleware/assets";

const dist = mkdtempSync(join(tmpdir(), "inkvoice-assets-"));
const script = "export const words = 'Rechnung, facture, factura';\n".repeat(200);
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "assets/index-a1.js"), script);
writeFileSync(join(dist, "assets/font-a1.woff2"), "font");
writeFileSync(join(dist, "secret.txt"), "secret");
afterAll(() => rmSync(dist, { recursive: true }));

// As in the app, where the origin already makes a difference.
const app = new Hono()
  .use(cors({ origin: "http://localhost" }))
  .get("/assets/*", serveAssets(dist));
const get = (path: string, encoding: string) =>
  app.request(path, { headers: { "Accept-Encoding": encoding } });

describe("the built files of the frontend", () => {
  test("a script goes out compressed, also the second time", async () => {
    for (let i = 0; i < 2; i++) {
      const res = await get("/assets/index-a1.js", "gzip, deflate, br");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Encoding")).toBe("gzip");
      expect(res.headers.get("Content-Type")).toContain("javascript");
      expect(res.headers.get("Cache-Control")).toContain("immutable");
      expect(res.headers.get("Vary")).toBe("Accept-Encoding, Origin");
      const body = new Uint8Array(await res.arrayBuffer());
      expect(body.length).toBeLessThan(script.length / 3);
      expect(new TextDecoder().decode(Bun.gunzipSync(body))).toBe(script);
    }
  });

  test("it stays plain for whoever does not take gzip, and so does a font", async () => {
    const plain = await get("/assets/index-a1.js", "identity");
    expect(plain.headers.get("Content-Encoding")).toBeNull();
    expect(plain.headers.get("Vary")).toBe("Accept-Encoding, Origin");
    expect(await plain.text()).toBe(script);

    const font = await get("/assets/font-a1.woff2", "gzip");
    expect(font.headers.get("Content-Encoding")).toBeNull();
    expect(await font.text()).toBe("font");
  });

  test("a file that is not there is a 404", async () => {
    expect((await get("/assets/index-b2.js", "gzip")).status).toBe(404);
    expect((await get("/assets/..%2fsecret.txt", "gzip")).status).toBe(404);
  });
});
