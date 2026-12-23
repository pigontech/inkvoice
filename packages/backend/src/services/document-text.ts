import { type Block, type Inline, markdownText, parseMarkdown } from "../utils/document-markdown";
import { escapeHtml } from "../utils/html";
import { getSetting } from "./settings.service";

/**
 * Whether the texts of an invoice or quote are read as Markdown: as Settings
 * had it when the document went out, and as Settings has it now for a draft.
 */
export function usesMarkdown(document: { markdown: number | null }): boolean {
  if (document.markdown === null) return getSetting("markdown_enabled") === "true";
  return document.markdown === 1;
}

const inlineHtml = (nodes: Inline[]): string =>
  nodes
    .map((node) => {
      if (node.type === "text") return escapeHtml(node.text);
      if (node.type === "break") return "<br>";
      const inner = inlineHtml(node.children);
      if (node.type === "link") return `<a href="${escapeHtml(node.href)}">${inner}</a>`;
      return `<${node.type}>${inner}</${node.type}>`;
    })
    .join("");

const blocksHtml = (blocks: Block[]): string =>
  blocks
    .map((block) => {
      if (block.type === "text") return inlineHtml(block.children);
      const tag = block.ordered ? "ol" : "ul";
      const items = block.items.map(
        ({ number, blocks }) =>
          `<li${block.ordered ? ` value="${number}"` : ""}>${blocksHtml(blocks)}</li>`,
      );
      return `<${tag}>${items.join("")}</${tag}>`;
    })
    .join("");

/** A text for the `*_html` tokens of a template. Without Markdown it is only escaped. */
export function textHtml(text: string, markdown: boolean): string {
  return markdown ? blocksHtml(parseMarkdown(text)) : escapeHtml(text);
}

/** A text for where there is no formatting: e-invoices, exports, reports. */
export function plainText(text: string, markdown: boolean): string {
  return markdown ? markdownText(text) : text;
}
