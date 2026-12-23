// Reads the Markdown of an invoice or quote: bold, italic, links and lists, in
// the descriptions of its lines, its notes and its payment terms. Everything
// else stays as it was typed, HTML and line breaks included, so a text without
// these signs reads the same with Markdown and without.
//
// The server prints the result and the browser shows it, so this file is in
// both packages, word for word: packages/backend/src/utils and
// packages/frontend/src/lib. A test compares the two.

export type Inline =
  | { type: "text"; text: string }
  | { type: "break" }
  | { type: "strong" | "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export interface ListItem {
  /** What a numbered list prints in front of it. */
  number: number;
  blocks: Block[];
}

export type Block =
  | { type: "text"; children: Inline[] }
  | { type: "list"; ordered: boolean; items: ListItem[] };

// ---------------------------------------------------------------- inline

/** `[text](address)`: an http(s) or mailto address, any other stays as typed. */
const LINK =
  /\[((?:\\.|[^\\[\]\n])+)\]\(((?:https?:\/\/|mailto:)(?=[^\s<>()])[^\s<>()]*(?:\([^\s<>()]*\)[^\s<>()]*)*)\)/iy;

/** An address written out, without the signs behind it. Its _ and * mean nothing. */
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>]*[^\s<>*_.,:;!?'")\]]/iy;

const BLANK_LINE = /\n[ \t]*(?=\n)/y;

// What ends or starts a word, a number or a bracket. A sign between two of
// them is part of the text: A_1_B, 2*3*4, (a)*(b).
const ENDS_VALUE = /[\p{L}\p{N}\p{Sc})\]}%°²³]/u;
const STARTS_VALUE = /[\p{L}\p{N}\p{Sc}([{]/u;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

function parseInline(text: string, inLink = false): Inline[] {
  const out: Inline[] = [];
  /** Signs that may still get their other half. Until then they are text, at `at` in `out`. */
  const open: { sign: string; at: number }[] = [];
  let typed = "";
  const push = (node?: Inline) => {
    if (typed) out.push({ type: "text", text: typed });
    typed = "";
    if (node) out.push(node);
  };

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const before = text[i - 1] ?? "";
    if (char === "\\" && /[*_[\]]/.test(text[i + 1] ?? "")) {
      typed += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "\n") {
      if (matchAt(BLANK_LINE, text, i)) open.length = 0;
      push({ type: "break" });
      i++;
      continue;
    }
    const link = char === "[" && !inLink && matchAt(LINK, text, i);
    if (link) {
      push({ type: "link", href: link[2], children: parseInline(link[1], true) });
      i += link[0].length;
      continue;
    }
    const url = /[hw]/i.test(char) && !ENDS_VALUE.test(before) && matchAt(BARE_URL, text, i);
    if (url) {
      typed += url[0];
      i += url[0].length;
      continue;
    }
    if (char !== "*" && char !== "_") {
      typed += char;
      i++;
      continue;
    }

    let size = 1;
    while (text[i + size] === char) size++;
    const after = text[i + size] ?? "";
    i += size;
    // One is italic, two are bold, three are both. More are a line to fill in.
    if (size > 3) {
      typed += char.repeat(size);
      continue;
    }
    if (before && !/[\s([{]/.test(before) && !STARTS_VALUE.test(after)) {
      for (let at = open.length - 1; at >= 0 && size > 0; at--) {
        const { sign, at: start } = open[at];
        if (sign[0] !== char || (sign.length !== size && size !== 3)) continue;
        push();
        open.length = at;
        out[start] = {
          type: sign.length === 2 ? "strong" : "em",
          children: out.splice(start + 1),
        };
        size -= sign.length;
      }
    }
    const opens = after && !/[\s)\]}.,;:!?]/.test(after) && !ENDS_VALUE.test(before);
    if (!opens) {
      typed += char.repeat(size);
      continue;
    }
    for (const length of size === 3 ? [2, 1] : size ? [size] : []) {
      const sign = char.repeat(length);
      push({ type: "text", text: sign });
      open.push({ sign, at: out.length - 1 });
    }
  }
  push();
  return out;
}

// ---------------------------------------------------------------- blocks

const ITEM = /^([ \t]*)(?:([-*])|(\d{1,9})([.)]))[ \t]+(?=\S)/;
/** A line drawn with signs, such as "- - -". */
const RULE = /^[\s*_-]*$/;

const isBlank = (line: string) => !line.trim();
const indentOf = (line: string) => line.length - line.trimStart().length;

/** The marker a line starts with, if it has one. */
function markerOf(line: string) {
  const match = RULE.test(line) ? null : ITEM.exec(line);
  if (!match) return null;
  const [all, indent, bullet, number, end] = match;
  return { width: all.length, indent: indent.length, sign: bullet ?? end, number: Number(number) };
}

/**
 * The list that starts at a line, with the lines of each item, or null. A
 * number alone starts none: "24. December" and "1. Instalment" are text.
 */
function listAt(lines: string[], start: number) {
  const first = markerOf(lines[start]);
  if (!first || first.number > 1) return null;
  const ordered = !Number.isNaN(first.number);
  if (ordered && first.number !== 1) return null;
  const items: { number: number; lines: string[] }[] = [];
  const skipBlank = (at: number) => {
    let next = at;
    while (next < lines.length && isBlank(lines[next])) next++;
    return next;
  };

  let i = start;
  for (let marker: typeof first | null = first; marker?.sign === first.sign; ) {
    const item = [lines[i].slice(marker.width)];
    let next = skipBlank(i + 1);
    // A line belongs to the item above when it stands further in.
    while (next < lines.length && indentOf(lines[next]) >= first.indent + 2) {
      for (i++; i < next; i++) item.push("");
      item.push(lines[i].slice(Math.min(indentOf(lines[i]), marker.width)));
      next = skipBlank(i + 1);
    }
    // Typed numbers stay, and "1. 1. 1." counts on.
    const above = items[items.length - 1]?.number ?? 0;
    items.push({ number: ordered ? Math.max(marker.number, above + 1) : 0, lines: item });
    i++;
    marker = next < lines.length ? markerOf(lines[next]) : null;
    if (marker?.sign === first.sign) i = next;
  }
  return ordered && items.length < 2 ? null : { ordered, items, next: i };
}

/** The first line of an item is always text, so "- - a" is a list with "- a" in it. */
function parseBlocks(lines: string[], inItem = false): Block[] {
  const blocks: Block[] = [];
  let text: string[] = [];
  const endText = (beforeList: boolean) => {
    // A list has its own space around it.
    if (blocks.length) while (text.length && isBlank(text[0])) text.shift();
    if (beforeList) while (text.length && isBlank(text[text.length - 1])) text.pop();
    if (text.length) blocks.push({ type: "text", children: parseInline(text.join("\n")) });
    text = [];
  };

  let i = 0;
  while (i < lines.length) {
    const list = inItem && i === 0 ? null : listAt(lines, i);
    if (list) {
      endText(true);
      blocks.push({
        type: "list",
        ordered: list.ordered,
        items: list.items.map((item) => ({
          number: item.number,
          blocks: parseBlocks(item.lines, true),
        })),
      });
      i = list.next;
      continue;
    }
    // A backslash before the marker: "\- a" and "1\. a" are no items.
    text.push(lines[i].replace(/^([ \t]*)\\(?=-[ \t])|^([ \t]*\d{1,9})\\(?=[.)])/, "$1$2"));
    i++;
  }
  endText(false);
  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.split(/\r?\n/));
}

// ---------------------------------------------------------------- text

function inlineText(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text") return node.text;
      if (node.type === "break") return "\n";
      const text = inlineText(node.children);
      if (node.type !== "link") return text;
      const address = node.href.replace(/^mailto:/i, "");
      return text === address ? text : `${text} (${address})`;
    })
    .join("");
}

function blocksText(blocks: Block[]): string {
  return blocks
    .map((block) => {
      if (block.type === "text") return inlineText(block.children);
      return block.items
        .map((item) => {
          const marker = block.ordered ? `${item.number}. ` : "- ";
          return (
            marker + blocksText(item.blocks).replace(/\n(?=.)/g, `\n${" ".repeat(marker.length)}`)
          );
        })
        .join("\n");
    })
    .join("\n");
}

/** The words without the signs, for wherever there is only text. A link keeps its address. */
export const markdownText = (source: string) => blocksText(parseMarkdown(source));
