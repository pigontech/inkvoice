import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { textHtml } from "../../../backend/src/services/document-text";
import { DocumentText } from "../components/invoices/DocumentText";

test("the browser reads Markdown with the server's own code", () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, path), "utf8");
  expect(read("../lib/document-markdown.ts")).toBe(
    read("../../../backend/src/utils/document-markdown.ts"),
  );
});

describe("a page shows what the document prints", () => {
  for (const text of [
    "**Bold**, *italic*, ***both*** and A_1_B",
    "[Site](https://a.example/?a=1&b=2) [**Mail**](mailto:a@b.example) [no](javascript:alert(1))",
    'To do:\n\n- one\n  more\n  1. a\n  2. b\n- two\n\nEnd\n\nand <b>end</b> "it"',
    "1. a\n1. b\n5. c",
  ])
    test(JSON.stringify(text), () => {
      const page = renderToStaticMarkup(<DocumentText text={text} markdown />)
        .replace(/ (class|target|rel)="[^"]*"/g, "")
        .replace(/<br\/>/g, "<br>")
        .replace(/&#x27;/g, "&#39;");
      expect(page).toBe(textHtml(text, true));
    });

  test("and the text as typed without Markdown", () => {
    const page = renderToStaticMarkup(<DocumentText text="**A** <b>" markdown={false} />);
    expect(page).toBe("**A** &lt;b&gt;");
  });
});
