import crypto from "node:crypto";
import { getDb } from "../database/connection";
import { nameKey } from "../utils/search-text";

export type TagItemType = "invoice" | "customer" | "quote";

/** SQLite knows the order of A to Z only, and would put "Énergie" behind "Zoll". */
const byName = new Intl.Collator("en").compare;

/** Every tag, the oldest first. */
const allTags = () =>
  getDb().query("SELECT id, name FROM tags ORDER BY rowid").all() as { id: string; name: string }[];

/**
 * Trim and collapse whitespace, drop empties, and dedupe case-insensitively
 * (preserving the casing of the first occurrence).
 */
function normalize(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name) continue;
    const key = nameKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/**
 * An item's tags from A to Z. Older versions made two tags of "ÖNCELİKLİ" and
 * "Öncelikli": on an item that has both, and in the list, the older one counts.
 */
const inOrder = (names: string[]) => normalize(names).sort(byName);

/** Delete tag rows no longer referenced by any item (shared with setItemTags). */
function pruneUnusedTags(): void {
  const db = getDb();
  db.run(
    `DELETE FROM tags WHERE NOT EXISTS (
       SELECT 1 FROM item_tags WHERE item_tags.tag_id = tags.id
     )`,
  );
}

/**
 * Replace the tags on an item with the given set. Returns the stored names
 * (existing tags keep their original casing even when re-added with different
 * casing). Orphaned tag rows are pruned in the same transaction.
 */
export function setItemTags(itemId: string, itemType: TagItemType, names: string[]): string[] {
  const db = getDb();
  const clean = normalize(names);
  const stored: string[] = [];

  db.transaction(() => {
    db.run("DELETE FROM item_tags WHERE item_id = ? AND item_type = ?", [itemId, itemType]);

    const known = clean.length ? allTags() : [];
    for (const name of clean) {
      const existing = known.find((tag) => nameKey(tag.name) === nameKey(name));
      const tagId = existing?.id ?? crypto.randomBytes(16).toString("hex");
      const tagName = existing?.name ?? name;
      if (!existing) {
        db.run("INSERT INTO tags (id, name) VALUES (?, ?)", [tagId, tagName]);
      }
      db.run("INSERT OR IGNORE INTO item_tags (tag_id, item_id, item_type) VALUES (?, ?, ?)", [
        tagId,
        itemId,
        itemType,
      ]);
      stored.push(tagName);
    }

    pruneUnusedTags();
  })();

  return stored;
}

export function getTagsForItem(itemId: string, itemType: TagItemType): string[] {
  const db = getDb();
  const rows = db
    .query(
      `SELECT t.name FROM tags t
       JOIN item_tags it ON it.tag_id = t.id
       WHERE it.item_id = ? AND it.item_type = ? ORDER BY t.rowid`,
    )
    .all(itemId, itemType) as { name: string }[];
  return inOrder(rows.map((r) => r.name));
}

/**
 * Load tags for a batch of item ids in one query (for list pages). Returns a
 * map of item id → sorted tag names.
 */
export function getTagsForItems(itemIds: string[], itemType: TagItemType): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (itemIds.length === 0) return map;
  const db = getDb();
  const placeholders = itemIds.map(() => "?").join(",");
  const rows = db
    .query(
      `SELECT it.item_id, t.name FROM item_tags it
       JOIN tags t ON t.id = it.tag_id
       WHERE it.item_type = ? AND it.item_id IN (${placeholders}) ORDER BY t.rowid`,
    )
    .all(itemType, ...itemIds) as { item_id: string; name: string }[];
  for (const row of rows) {
    const arr = map.get(row.item_id);
    if (arr) arr.push(row.name);
    else map.set(row.item_id, [row.name]);
  }
  for (const [id, names] of map) map.set(id, inOrder(names));
  return map;
}

/**
 * SQL that is true for an item with one of the tags in a list's `tags`
 * parameter, and its parameters; null when the parameter names none. A tag
 * that nobody has finds nothing.
 */
export function tagFilter(
  itemType: TagItemType,
  idColumn: string,
  tags: string | undefined,
): { sql: string; params: string[] } | null {
  const wanted = new Set(normalize((tags ?? "").split(",")).map(nameKey));
  if (wanted.size === 0) return null;
  const params = allTags()
    .filter((tag) => wanted.has(nameKey(tag.name)))
    .map((tag) => tag.id);
  return {
    sql: `EXISTS (
           SELECT 1 FROM item_tags it
           WHERE it.item_type = '${itemType}' AND it.item_id = ${idColumn}
             AND it.tag_id IN (${params.map(() => "?").join(",")})
         )`,
    params,
  };
}

export function removeItemTags(itemId: string, itemType: TagItemType): void {
  const db = getDb();
  db.transaction(() => {
    db.run("DELETE FROM item_tags WHERE item_id = ? AND item_type = ?", [itemId, itemType]);
    pruneUnusedTags();
  })();
}

/**
 * All tags ever used, with the number of tagged items. Primarily feeds the
 * tag filter suggestions and the tag input autocomplete. Two that older versions
 * made of one name are one here.
 */
export function listTags(): { name: string; count: number }[] {
  const rows = getDb()
    .query(
      `SELECT t.name, COUNT(it.tag_id) AS count FROM tags t
       LEFT JOIN item_tags it ON it.tag_id = t.id
       GROUP BY t.id ORDER BY t.rowid`,
    )
    .all() as { name: string; count: number }[];
  const tags = new Map<string, { name: string; count: number }>();
  for (const row of rows) {
    const older = tags.get(nameKey(row.name));
    if (older) older.count += row.count;
    else tags.set(nameKey(row.name), row);
  }
  return [...tags.values()].sort((a, b) => byName(a.name, b.name));
}
