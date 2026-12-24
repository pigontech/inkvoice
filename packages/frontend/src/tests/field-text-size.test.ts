import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// An iPhone zooms the page when a field with letters under 16 px is tapped. The
// shared fields have 16 px on a phone and 14 px from `md` on, and a plain
// `text-xs` or `text-sm` on one of them takes the 16 px away.
test("no text field makes its letters smaller on a phone", () => {
  const root = join(import.meta.dir, "..");
  const small: string[] = [];
  let seen = 0;
  for (const file of readdirSync(root, { recursive: true }) as string[]) {
    if (!file.endsWith(".tsx") || file.startsWith("tests")) continue;
    const source = readFileSync(join(root, file), "utf8");
    for (const [field] of source.matchAll(/<(?:Input|Textarea)\s[\s\S]*?\/>/g)) {
      seen++;
      if (/[\s"`']text-(?:xs|sm)\b/.test(field)) small.push(`${file}: ${field.slice(0, 80)}`);
    }
  }
  expect(seen).toBeGreaterThan(50);
  expect(small).toEqual([]);
});
