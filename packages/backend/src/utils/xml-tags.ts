// The repo has no XML parser: what it reads (bank statements, received
// e-invoices) is flat enough that targeted matching stays honest. Tag names
// match with or without a namespace prefix, which is the choice of the program
// that wrote the file. No pattern reads past the next "<", so a file of unclosed
// tags takes no longer than any other.

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** The text between two tags: entities as characters, one space between the words. */
export const textOf = (xml: string): string =>
  xml
    .replace(
      /&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d{1,7})|#x([\da-f]{1,6}));/gi,
      (all, name, dec, hex) => {
        if (name) return ENTITIES[name.toLowerCase()];
        const code = dec ? Number(dec) : Number.parseInt(hex, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : all;
      },
    )
    .replace(/\s+/g, " ")
    .trim();

/** The parts of a text that start with one of these tags, and with `head` what is before the first. */
export function split(xml: string, names: string, head = false): string[] {
  const parts = xml.split(new RegExp(`<(?:[\\w.-]+:)?(?:${names})(?=[\\s>])`));
  return head || parts.length === 1 ? parts : parts.slice(1);
}

export function upToEnd(part: string, name: string): string | null {
  const end = part.search(new RegExp(`</(?:[\\w.-]+:)?${name}>`));
  return end < 0 ? null : part.slice(0, end);
}

/** What stands in the first element of this name, or "" without one. */
export function inside(block: string, name: string): string {
  const start = block.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^<>]*)?>`));
  if (!start) return "";
  return upToEnd(block.slice(start.index! + start[0].length), name) ?? "";
}

const tagPattern = (name: string, flags = "") =>
  // The content must be text, so wrapper elements around the value are
  // stepped over to the value itself.
  new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^<>]*)?>([^<]+)<`, flags);

export function firstTag(block: string, name: string): string | null {
  const m = block.match(tagPattern(name));
  return (m && textOf(m[1])) || null;
}

export const allTags = (block: string, name: string): string[] =>
  [...block.matchAll(tagPattern(name, "g"))].map((m) => textOf(m[1]));
