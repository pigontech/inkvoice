// Release notes are read into a tree and never inserted as HTML. These tests
// pin down the Markdown that GitHub release notes use.

import { describe, expect, test } from "bun:test";
import {
  type Block,
  type Inline,
  inlineText,
  leadParagraph,
  parseInline,
  parseMarkdown,
  safeHref,
} from "@/lib/markdown";

const text = (value: string): Inline => ({ type: "text", text: value });

function items(block: Block | undefined): Block[][] {
  if (block?.type !== "list") throw new Error(`not a list: ${JSON.stringify(block)}`);
  return block.items;
}

describe("blocks", () => {
  test("a release note: summary, headings, lists and a code block", () => {
    const blocks = parseMarkdown(
      [
        "82 commits since v0.5.0: every list reworked.",
        "",
        "## Lists",
        "",
        "* **One toolbar on every list.** Search and dates.",
        "* Tags as chips.",
        "",
        "## Run it",
        "",
        "```",
        "docker pull ghcr.io/pigontech/inkvoice:0.6.0",
        "```",
      ].join("\n"),
    );
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "heading", "list", "heading", "code"]);
    expect(blocks[1]).toEqual({ type: "heading", level: 2, children: [text("Lists")] });
    expect(items(blocks[2])).toHaveLength(2);
    expect(blocks[4]).toEqual({
      type: "code",
      text: "docker pull ghcr.io/pigontech/inkvoice:0.6.0",
    });
  });

  test("nested bullets and paragraphs inside an item", () => {
    const blocks = parseMarkdown(
      [
        "* **Reports now check permissions.** Two things followed:",
        "  * Any non-admin could read the log.",
        "  * A Viewer could export.",
        "",
        "  Both are fixed.",
        "* Next item",
      ].join("\n"),
    );
    expect(blocks).toHaveLength(1);
    const [first, second] = items(blocks[0]);
    expect(first.map((b) => b.type)).toEqual(["paragraph", "list", "paragraph"]);
    expect(items(first[1])).toHaveLength(2);
    expect(second).toEqual([{ type: "paragraph", children: [text("Next item")] }]);
  });

  test("a loose list stays one list", () => {
    const blocks = parseMarkdown("* one\n\n* two\n\nAfter");
    expect(blocks.map((b) => b.type)).toEqual(["list", "paragraph"]);
    expect(items(blocks[0])).toHaveLength(2);
  });

  test("numbered lists keep their start", () => {
    const [list] = parseMarkdown("3. three\n4. four");
    expect(list).toMatchObject({ type: "list", ordered: true, start: 3 });
    expect(items(list)).toHaveLength(2);
  });

  test("a different marker starts a new list", () => {
    expect(parseMarkdown("* a\n- b").map((b) => b.type)).toEqual(["list", "list"]);
  });

  test("lazy continuation lines join the item", () => {
    const [list] = parseMarkdown("* first line\nsecond line");
    expect(items(list)[0][0]).toEqual({
      type: "paragraph",
      children: [text("first line"), { type: "break" }, text("second line")],
    });
  });

  test("rules, quotes and headings with closing hashes", () => {
    const blocks = parseMarkdown("> quoted\nstill quoted\n\n* * *\n\n### Title ###");
    expect(blocks[0]).toMatchObject({ type: "quote" });
    expect(blocks[1]).toEqual({ type: "rule" });
    expect(blocks[2]).toEqual({ type: "heading", level: 3, children: [text("Title")] });
  });

  test("a hash without a space is text, not a heading", () => {
    expect(parseMarkdown("#hashtag")[0]).toMatchObject({ type: "paragraph" });
  });

  test("an unclosed fence runs to the end", () => {
    expect(parseMarkdown("```\ncode\nmore")).toEqual([{ type: "code", text: "code\nmore" }]);
  });

  test("a numbered line only breaks a paragraph when it starts at 1", () => {
    expect(parseMarkdown("Since\n2026. That year")).toHaveLength(1);
    expect(parseMarkdown("Steps\n1. First").map((b) => b.type)).toEqual(["paragraph", "list"]);
  });

  test("Windows line endings", () => {
    expect(parseMarkdown("## A\r\n\r\nB").map((b) => b.type)).toEqual(["heading", "paragraph"]);
  });
});

describe("inline", () => {
  test("strong, emphasis, strikethrough and code", () => {
    expect(parseInline("**bold** *it* _it_ ~~gone~~ `a <id> b`")).toEqual([
      { type: "strong", children: [text("bold")] },
      text(" "),
      { type: "em", children: [text("it")] },
      text(" "),
      { type: "em", children: [text("it")] },
      text(" "),
      { type: "del", children: [text("gone")] },
      text(" "),
      { type: "code", text: "a <id> b" },
    ]);
  });

  test("nested emphasis", () => {
    expect(parseInline("**bold *and* more**")).toEqual([
      {
        type: "strong",
        children: [text("bold "), { type: "em", children: [text("and")] }, text(" more")],
      },
    ]);
    expect(parseInline("***both***")).toEqual([
      { type: "strong", children: [{ type: "em", children: [text("both")] }] },
    ]);
  });

  test("emphasis around a code span", () => {
    expect(parseInline("**`COOKIE_SECURE` now defaults to `true`.** Set it")).toEqual([
      {
        type: "strong",
        children: [
          { type: "code", text: "COOKIE_SECURE" },
          text(" now defaults to "),
          { type: "code", text: "true" },
          text("."),
        ],
      },
      text(" Set it"),
    ]);
  });

  test("underscores inside words and lone stars stay text", () => {
    expect(parseInline("snake_case_name and 5 * 3")).toEqual([text("snake_case_name and 5 * 3")]);
    expect(parseInline("**not closed")).toEqual([text("**not closed")]);
  });

  test("code spans keep Markdown and HTML as text", () => {
    expect(parseInline("`**x**` `` a`b ``")).toEqual([
      { type: "code", text: "**x**" },
      text(" "),
      { type: "code", text: "a`b" },
    ]);
  });

  test("escapes", () => {
    expect(parseInline("\\*not em\\*")).toEqual([text("*not em*")]);
  });

  test("links, with parentheses in the address", () => {
    expect(parseInline("See [the guide](https://docs.inkvoice.app/guide).")).toEqual([
      text("See "),
      {
        type: "link",
        href: "https://docs.inkvoice.app/guide",
        children: [text("the guide")],
      },
      text("."),
    ]);
    expect(parseInline('[w](https://en.wikipedia.org/wiki/A_(b) "t")')[0]).toMatchObject({
      href: "https://en.wikipedia.org/wiki/A_(b)",
    });
  });

  test("a link label is formatted but never links again", () => {
    expect(parseInline("[**see** https://x.org](https://y.org)")).toEqual([
      {
        type: "link",
        href: "https://y.org/",
        children: [{ type: "strong", children: [text("see")] }, text(" https://x.org")],
      },
    ]);
  });

  test("bare URLs drop the punctuation that ends a sentence", () => {
    expect(
      parseInline("Demo: https://demo.inkvoice.app. Docs (https://docs.inkvoice.app)"),
    ).toEqual([
      text("Demo: "),
      {
        type: "link",
        href: "https://demo.inkvoice.app/",
        children: [text("https://demo.inkvoice.app")],
      },
      text(". Docs ("),
      {
        type: "link",
        href: "https://docs.inkvoice.app/",
        children: [text("https://docs.inkvoice.app")],
      },
      text(")"),
    ]);
  });

  test("@mentions and #references link to GitHub", () => {
    expect(parseInline("Thanks @octo-cat for #39!")).toEqual([
      text("Thanks "),
      { type: "link", href: "https://github.com/octo-cat", children: [text("@octo-cat")] },
      text(" for "),
      {
        type: "link",
        href: "https://github.com/pigontech/inkvoice/issues/39",
        children: [text("#39")],
      },
      text("!"),
    ]);
  });

  test("email addresses and entities are not mentions or references", () => {
    expect(parseInline("mail me@example.com about &#39;")).toEqual([
      text("mail me@example.com about &#39;"),
    ]);
  });

  test("unsafe link targets show as plain text", () => {
    expect(parseInline("[click](javascript:alert)")).toEqual([text("click")]);
    expect(parseInline("[file](./docs/x.md)")).toEqual([text("file")]);
  });

  test("images are not loaded: their description links to them", () => {
    expect(parseInline("![Screenshot](https://example.com/a.png)")).toEqual([
      { type: "link", href: "https://example.com/a.png", children: [text("Screenshot")] },
    ]);
  });

  test("raw HTML is text", () => {
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([
      text("<img src=x onerror=alert(1)>"),
    ]);
  });
});

describe("helpers", () => {
  test("safeHref allows web and mail addresses only", () => {
    expect(safeHref("https://a.org/x")).toBe("https://a.org/x");
    expect(safeHref("www.a.org")).toBe("https://www.a.org/");
    expect(safeHref("mailto:a@b.org")).toBe("mailto:a@b.org");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
    expect(safeHref("/relative")).toBeNull();
  });

  test("the lead paragraph sums up a release", () => {
    const blocks = parseMarkdown("## Heading\n\nA **security** release.\n\nMore.");
    const lead = leadParagraph(blocks);
    expect(lead && inlineText(lead)).toBe("A security release.");
    expect(leadParagraph(parseMarkdown("* only a list"))).toBeNull();
  });
});
