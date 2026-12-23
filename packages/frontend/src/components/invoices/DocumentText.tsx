import { Fragment } from "react";
import { useTranslation } from "@/i18n";
import { type Block, type Inline, parseMarkdown } from "@/lib/document-markdown";
import { useSettingsStore } from "@/stores/settings.store";

function Inlines({ nodes }: { nodes: Inline[] }) {
  return nodes.map((node, i) => {
    if (node.type === "text") return <Fragment key={i}>{node.text}</Fragment>;
    if (node.type === "break") return <br key={i} />;
    const children = <Inlines nodes={node.children} />;
    if (node.type !== "link") {
      const Tag = node.type;
      return <Tag key={i}>{children}</Tag>;
    }
    return (
      <a
        key={i}
        href={node.href}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
      >
        {children}
      </a>
    );
  });
}

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, i) => {
    if (block.type === "text") return <Inlines key={i} nodes={block.children} />;
    const List = block.ordered ? "ol" : "ul";
    return (
      <List key={i} className={block.ordered ? "my-1 list-decimal pl-5" : "my-1 list-disc pl-5"}>
        {block.items.map((item, n) => (
          <li key={n} value={block.ordered ? item.number : undefined}>
            <Blocks blocks={item.blocks} />
          </li>
        ))}
      </List>
    );
  });
}

/** A description, note or payment terms, as the document prints them. Needs `whitespace-pre-line`. */
export function DocumentText({ text, markdown }: { text: string; markdown: boolean }) {
  return markdown ? <Blocks blocks={parseMarkdown(text)} /> : text;
}

/** What can be typed in these fields, when Markdown is on in Settings. */
export function MarkdownHint() {
  const { t } = useTranslation();
  const on = useSettingsStore((s) => s.settings.markdown_enabled === "true");
  return on && <p className="text-xs text-muted-foreground">{t("invoice_form.markdown_hint")}</p>;
}
