// Reads the Markdown of GitHub release notes, the only Markdown the app shows.
// It covers what release notes use: headings, nested lists, fenced code,
// quotes, rules, emphasis, code spans, links, bare URLs, @mentions and #issue
// references. The result is a tree that components render as React elements;
// nothing is ever inserted as HTML, so raw HTML in a note shows as text and a
// link can only point to an http(s) or mailto address.

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "break" }
  | { type: "strong" | "em" | "del"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export type Block =
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "quote"; children: Block[] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "rule" };

/** Where @mentions and #references point. */
const GITHUB_URL = "https://github.com";
const REPO_URL = `${GITHUB_URL}/pigontech/inkvoice`;

// ---------------------------------------------------------------- blocks

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( {0,3})([*+-]|\d{1,9}[.)])(?:( +)(.*))?$/;

interface ListItem {
  ordered: boolean;
  /** "*", "-", "+" for bullets; "." or ")" for numbers. */
  marker: string;
  number: number;
  /** Column where the item's content starts. */
  offset: number;
  content: string;
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function listItem(line: string): ListItem | null {
  if (RULE.test(line)) return null;
  const m = ITEM.exec(line);
  if (!m) return null;
  const ordered = /\d/.test(m[2]);
  const spaces = m[3]?.length ?? 0;
  return {
    ordered,
    marker: ordered ? m[2].slice(-1) : m[2],
    number: ordered ? Number.parseInt(m[2], 10) : 1,
    // More than four spaces after the marker would be indented code; read one.
    offset: m[1].length + m[2].length + (spaces >= 1 && spaces <= 4 ? spaces : 1),
    content: m[4] ?? "",
  };
}

function sameList(a: ListItem, b: ListItem): boolean {
  return a.ordered === b.ordered && a.marker === b.marker;
}

/** Whether a line ends the paragraph above it. */
function interruptsParagraph(line: string): boolean {
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)) return true;
  const item = listItem(line);
  // As in CommonMark, only a numbered item starting at 1 breaks into a paragraph.
  return !!item && item.content.trim() !== "" && (!item.ordered || item.number === 1);
}

function closesFence(line: string, fence: string): boolean {
  const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  return !!m && m[1][0] === fence[0] && m[1].length >= fence.length;
}

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = listItem(lines[start]) as ListItem;
  const items: Block[][] = [];
  let i = start;
  while (i < lines.length) {
    const item = listItem(lines[i]);
    if (!item || !sameList(item, first)) break;
    const content = [item.content];
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) {
        // A blank line stays in the item when the item goes on after it.
        let j = i + 1;
        while (j < lines.length && isBlank(lines[j])) j++;
        if (j < lines.length && indentOf(lines[j]) >= item.offset) {
          for (; i < j; i++) content.push("");
          continue;
        }
        break;
      }
      if (indentOf(line) >= item.offset) {
        content.push(line.slice(item.offset));
      } else if (
        !isBlank(content[content.length - 1]) &&
        !interruptsParagraph(line) &&
        !listItem(line)
      ) {
        // A lazy continuation line of the item's last paragraph.
        content.push(line.trim());
      } else {
        break;
      }
      i++;
    }
    items.push(parseBlocks(content));

    // Blank lines between two items of the same list.
    let j = i;
    while (j < lines.length && isBlank(lines[j])) j++;
    if (j > i) {
      const next = j < lines.length ? listItem(lines[j]) : null;
      if (!next || !sameList(next, first)) break;
      i = j;
    }
  }
  return {
    block: { type: "list", ordered: first.ordered, start: first.number, items },
    next: i,
  };
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const indent = indentOf(line);
      const code: string[] = [];
      for (i++; i < lines.length && !closesFence(lines[i], fence[1]); i++) {
        code.push(lines[i].slice(Math.min(indent, indentOf(lines[i]))));
      }
      i++;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1].length,
        children: parseInline(heading[2] ?? ""),
      });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      for (; i < lines.length && !isBlank(lines[i]); i++) {
        const m = QUOTE.exec(lines[i]);
        if (m) quoted.push(m[1]);
        else if (!interruptsParagraph(lines[i])) quoted.push(lines[i]);
        else break;
      }
      blocks.push({ type: "quote", children: parseBlocks(quoted) });
      continue;
    }

    if (listItem(line)) {
      const { block, next } = parseList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }

    const paragraph = [line.trim()];
    for (i++; i < lines.length && !isBlank(lines[i]) && !interruptsParagraph(lines[i]); i++) {
      paragraph.push(lines[i].trim());
    }
    blocks.push({ type: "paragraph", children: parseInline(paragraph.join("\n")) });
  }
  return blocks;
}

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"));
}

// ---------------------------------------------------------------- inline

const ESCAPABLE = /[!-/:-@[-`{-~]/;

function runLength(text: string, at: number, ch: string): number {
  let end = at;
  while (text[end] === ch) end++;
  return end - at;
}

/** Start of the next run of exactly `size` backticks from `from`, or -1. */
function closingBackticks(text: string, from: number, size: number): number {
  for (let i = from; i < text.length; ) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    const run = runLength(text, i, "`");
    if (run === size) return i;
    i += run;
  }
  return -1;
}

/** Index after a code span starting at `at`, or `at` + 1 when it never closes. */
function skipCode(text: string, at: number): number {
  const run = runLength(text, at, "`");
  const close = closingBackticks(text, at + run, run);
  return close === -1 ? at + run : close + run;
}

/** An http(s) or mailto address the app may link to, or null. */
export function safeHref(raw: string): string | null {
  const value = raw.trim();
  try {
    const url = new URL(/^www\./i.test(value) ? `https://${value}` : value);
    return ["https:", "http:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** `[label](destination "title")` starting at the "[" at `open`. */
function readLink(text: string, open: number): { label: string; href: string; end: number } | null {
  let depth = 0;
  let close = open;
  for (; close < text.length; close++) {
    const c = text[close];
    if (c === "\\") close++;
    else if (c === "`") close = skipCode(text, close) - 1;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) break;
  }
  if (close >= text.length || text[close + 1] !== "(") return null;

  let i = close + 2;
  while (text[i] === " ") i++;
  let href: string;
  if (text[i] === "<") {
    const end = text.indexOf(">", i);
    if (end === -1) return null;
    href = text.slice(i + 1, end);
    i = end + 1;
  } else {
    const from = i;
    for (let parens = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "\\") i++;
      else if (c === " " || c === "\n") break;
      else if (c === "(") parens++;
      else if (c === ")" && parens-- === 0) break;
    }
    href = text.slice(from, i);
  }
  while (text[i] === " " || text[i] === "\n") i++;
  if (text[i] === '"' || text[i] === "'") {
    const end = text.indexOf(text[i], i + 1);
    if (end === -1) return null;
    i = end + 1;
    while (text[i] === " ") i++;
  }
  if (text[i] !== ")") return null;
  return {
    label: text.slice(open + 1, close),
    href: href.replace(/\\([!-/:-@[-`{-~])/g, "$1"),
    end: i + 1,
  };
}

const BARE_URL = /^(?:https?:\/\/|www\.)[^\s<]*/i;

/** A URL written out in the text, without the punctuation that ends a sentence. */
function readBareUrl(text: string, at: number): string | null {
  const m = BARE_URL.exec(text.slice(at));
  if (!m) return null;
  let url = m[0];
  for (;;) {
    const last = url[url.length - 1];
    const unbalanced = last === ")" && url.split("(").length < url.split(")").length;
    if (/[?!.,:;*_~'"]/.test(last) || unbalanced) url = url.slice(0, -1);
    else break;
  }
  return /^(?:https?:\/\/|www\.)[a-z0-9]/i.test(url) ? url : null;
}

const MENTION = /^@([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)(?![\w-])/i;
const ISSUE = /^#(\d{1,7})(?!\w)/;

/** `**strong**`, `*em*`, `_em_`, `__strong__` or `~~del~~` opening at `at`. */
function readEmphasis(
  text: string,
  at: number,
  inLink: boolean,
): { node: Inline; end: number } | null {
  const ch = text[at];
  const run = runLength(text, at, ch);
  if (ch === "~" && run !== 2) return null;
  const size = run >= 2 ? 2 : 1;
  const after = text[at + size];
  if (after === undefined || /\s/.test(after)) return null;
  if (ch === "_" && at > 0 && /[\p{L}\p{N}]/u.test(text[at - 1])) return null;

  for (let i = at + size; i < text.length; ) {
    const c = text[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "`") {
      i = skipCode(text, i);
      continue;
    }
    if (c !== ch) {
      i++;
      continue;
    }
    const len = runLength(text, i, ch);
    // A run of three closes a nested one-character run and this one.
    const closer = len === size ? i : size === 2 && len === 3 ? i + 1 : -1;
    const followed = text[closer + size];
    const valid =
      closer > at + size &&
      !/\s/.test(text[closer - 1]) &&
      (ch !== "_" || followed === undefined || !/[\p{L}\p{N}]/u.test(followed));
    if (valid) {
      const type = ch === "~" ? "del" : size === 2 ? "strong" : "em";
      return {
        node: { type, children: parseInline(text.slice(at + size, closer), inLink) },
        end: closer + size,
      };
    }
    i += len;
  }
  return null;
}

/** Inline content. Inside a link's label nothing links again. */
export function parseInline(text: string, inLink = false): Inline[] {
  const out: Inline[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ type: "text", text: buffer });
    buffer = "";
  };
  const link = (href: string | null, children: Inline[]) => {
    flush();
    if (href) out.push({ type: "link", href, children });
    else out.push(...children);
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const before = i > 0 ? text[i - 1] : "";

    if (ch === "\\" && text[i + 1] === "\n") {
      flush();
      out.push({ type: "break" });
      i += 2;
      continue;
    }
    if (ch === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === "\n") {
      // GitHub shows a line break in a release note as one.
      buffer = buffer.replace(/ +$/, "");
      flush();
      out.push({ type: "break" });
      i++;
      continue;
    }
    if (ch === "`") {
      const end = skipCode(text, i);
      const run = runLength(text, i, "`");
      if (end > i + run) {
        let code = text.slice(i + run, end - run).replace(/\n/g, " ");
        if (/^ .*[^ ].* $/.test(code)) code = code.slice(1, -1);
        flush();
        out.push({ type: "code", text: code });
      } else {
        buffer += text.slice(i, end);
      }
      i = end;
      continue;
    }
    if (!inLink && (ch === "[" || (ch === "!" && text[i + 1] === "["))) {
      const image = ch === "!";
      const found = readLink(text, image ? i + 1 : i);
      if (found) {
        // Images are not loaded: their description links to them instead.
        const label = image
          ? [{ type: "text" as const, text: found.label || found.href }]
          : parseInline(found.label, true);
        link(safeHref(found.href), label);
        i = found.end;
        continue;
      }
    }
    if (!inLink && ch === "<") {
      const auto = /^<((?:https?|mailto):[^\s<>]+)>/i.exec(text.slice(i));
      if (auto) {
        link(safeHref(auto[1]), [{ type: "text", text: auto[1].replace(/^mailto:/i, "") }]);
        i += auto[0].length;
        continue;
      }
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      const emphasis = readEmphasis(text, i, inLink);
      if (emphasis) {
        flush();
        out.push(emphasis.node);
        i = emphasis.end;
      } else {
        const run = runLength(text, i, ch);
        buffer += ch.repeat(run);
        i += run;
      }
      continue;
    }
    if (inLink) {
      buffer += ch;
      i++;
      continue;
    }
    if ((ch === "h" || ch === "w" || ch === "H" || ch === "W") && /^$|[\s*_~(]/.test(before)) {
      const url = readBareUrl(text, i);
      if (url) {
        link(safeHref(url), [{ type: "text", text: url }]);
        i += url.length;
        continue;
      }
    }
    if (ch === "@" && !/[\w`/@.]/.test(before)) {
      const mention = MENTION.exec(text.slice(i));
      if (mention) {
        link(`${GITHUB_URL}/${mention[1]}`, [{ type: "text", text: mention[0] }]);
        i += mention[0].length;
        continue;
      }
    }
    if (ch === "#" && !/[\w&/#]/.test(before)) {
      const issue = ISSUE.exec(text.slice(i));
      if (issue) {
        link(`${REPO_URL}/issues/${issue[1]}`, [{ type: "text", text: issue[0] }]);
        i += issue[0].length;
        continue;
      }
    }
    buffer += ch;
    i++;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- text

/** The words of inline content, for excerpts and labels. */
export function inlineText(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      if (node.type === "text" || node.type === "code") return node.text;
      if (node.type === "break") return " ";
      return inlineText(node.children);
    })
    .join("");
}

/** The first paragraph, which in release notes sums up the release. */
export function leadParagraph(blocks: Block[]): Inline[] | null {
  const first = blocks.find((block) => block.type === "paragraph");
  return first?.type === "paragraph" ? first.children : null;
}
