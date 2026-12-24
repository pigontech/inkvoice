import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Beside a button, a card's description gets half the width of a phone.
test("a card's description runs under its button, not beside it", () => {
  const root = join(import.meta.dir, "..");
  const beside: string[] = [];
  let seen = 0;
  for (const file of readdirSync(root, { recursive: true }) as string[]) {
    if (!file.endsWith(".tsx") || file.startsWith("tests")) continue;
    const source = readFileSync(join(root, file), "utf8");
    for (const [header] of source.matchAll(/<CardHeader[\s\S]*?<\/CardHeader>/g)) {
      if (!header.includes("<CardAction") || !header.includes("<CardDescription")) continue;
      seen++;
      if (!/<CardDescription className="[^"]*\bcol-span-2\b/.test(header)) beside.push(file);
    }
  }
  expect(seen).toBeGreaterThan(2);
  expect(beside).toEqual([]);
});
