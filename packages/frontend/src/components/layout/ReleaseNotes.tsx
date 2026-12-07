// "What's new": the project's GitHub release notes in a side panel, opened from
// the sidebar. The server reads them from GitHub and caches them; with its
// UPDATE_CHECK=false the item and the panel stay hidden.

import { ArrowRight, ArrowUpRight, ChevronLeft, Sparkles, X } from "lucide-react";
import { useEffect } from "react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useTranslation } from "@/i18n";
import { type Block, type Inline, inlineText, leadParagraph, parseMarkdown } from "@/lib/markdown";
import { type ReleaseNote, releaseTitle, splitReleases } from "@/lib/release-notes";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";
import { useReleaseNotesStore, useUnseenReleaseCount } from "@/stores/release-notes.store";

const NO_RELEASES: ReleaseNote[] = [];

const iconButton =
  "inline-flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-1.5 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground";

// A note's Markdown is read once and kept with the note.
const parsed = new WeakMap<ReleaseNote, Block[]>();
function blocksOf(note: ReleaseNote): Block[] {
  let blocks = parsed.get(note);
  if (!blocks) {
    blocks = parseMarkdown(note.body);
    parsed.set(note, blocks);
  }
  return blocks;
}

function useReleaseDate() {
  const { language } = useTranslation();
  return (iso: string) =>
    new Intl.DateTimeFormat(language, { year: "numeric", month: "short", day: "numeric" }).format(
      new Date(iso),
    );
}

function useTitle() {
  const { t } = useTranslation();
  return (note: ReleaseNote) =>
    releaseTitle(note, t("release_notes.release_title", { version: note.version }));
}

function useReleases(): ReleaseNote[] {
  return useReleaseNotesStore((s) => (s.notes?.enabled ? s.notes.releases : NO_RELEASES));
}

/** Sidebar footer item, above the account menu. Hidden until there is something to read. */
export function ReleaseNotesSidebarItem({ compact }: { compact: boolean }) {
  const { t } = useTranslation();
  const hasReleases = useReleases().length > 0;
  const count = useUnseenReleaseCount();
  const open = useReleaseNotesStore((s) => s.open);
  const openPanel = useReleaseNotesStore((s) => s.openPanel);
  if (!hasReleases) return null;
  const label = count > 0 ? t("release_notes.title_unread", { count }) : t("release_notes.title");
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-label={label}
      title={compact ? label : undefined}
      onClick={() => openPanel()}
      className={cn(
        "relative flex h-[30px] w-full items-center gap-2 rounded-md text-left text-[13px] transition-colors",
        compact ? "justify-center px-0" : "px-2",
        open
          ? "bg-accent font-semibold text-foreground"
          : "font-medium text-secondary-foreground hover:bg-accent hover:text-foreground",
      )}
    >
      <Sparkles className="h-4 w-4 shrink-0" />
      {compact ? (
        count > 0 &&
        !open && (
          <span
            aria-hidden="true"
            className="absolute top-1 right-1.5 h-2 w-2 rounded-full bg-primary ring-2 ring-sidebar"
          />
        )
      ) : (
        <>
          <span className="flex-1 truncate">{t("release_notes.title")}</span>
          {count > 0 && !open && (
            <span
              aria-hidden="true"
              className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-brand px-[5px] text-[11px] font-semibold text-brand-foreground"
            >
              {count > 9 ? "9+" : count}
            </span>
          )}
        </>
      )}
    </button>
  );
}

/** The panel, mounted once in the signed-in layout. Loads the notes for the badge. */
export function ReleaseNotesPanel() {
  const userId = useAuthStore((s) => s.user?.id);
  const load = useReleaseNotesStore((s) => s.load);
  const open = useReleaseNotesStore((s) => s.open);
  const close = useReleaseNotesStore((s) => s.close);
  const version = useReleaseNotesStore((s) => s.version);
  const releases = useReleases();
  const note = version === null ? null : (releases.find((r) => r.version === version) ?? null);

  useEffect(() => {
    if (userId) load(userId);
  }, [userId, load]);

  return (
    <Sheet open={open} onOpenChange={(next) => !next && close()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="gap-0 p-0 text-[13px] leading-normal data-[side=right]:w-full data-[side=right]:sm:max-w-[420px] motion-reduce:transition-none max-sm:data-[side=right]:border-l-0"
      >
        {note ? (
          <ReleaseDetail note={note} releases={releases} />
        ) : (
          <ReleaseList releases={releases} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function CloseButton() {
  const { t } = useTranslation();
  const close = useReleaseNotesStore((s) => s.close);
  return (
    <button type="button" className={iconButton} aria-label={t("common.close")} onClick={close}>
      <X className="h-4 w-4" />
    </button>
  );
}

function NewTag() {
  const { t } = useTranslation();
  return (
    <span className="inline-flex h-[18px] items-center rounded-[4px] bg-brand-soft px-1.5 text-[11px] font-semibold whitespace-nowrap text-primary">
      {t("release_notes.new")}
    </span>
  );
}

function ReleaseList({ releases }: { releases: ReleaseNote[] }) {
  const { t } = useTranslation();
  const date = useReleaseDate();
  const title = useTitle();
  const current = useReleaseNotesStore((s) => s.notes?.current ?? "");
  const releasesUrl = useReleaseNotesStore((s) => s.notes?.releases_url);
  const fresh = useReleaseNotesStore((s) => s.fresh);
  const showRelease = useReleaseNotesStore((s) => s.showRelease);
  const { cards, earlier } = splitReleases(releases, fresh);

  return (
    <>
      <div className="flex items-start gap-1 border-b border-border px-4 pt-3.5 pb-3">
        <div className="min-w-0 flex-1">
          <SheetTitle className="text-base leading-6 font-semibold">
            {t("release_notes.title")}
          </SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            {t("release_notes.installed", { version: current })}
          </SheetDescription>
        </div>
        <CloseButton />
      </div>

      {/* Children keep their height: the container scrolls instead. */}
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto bg-background p-3 *:shrink-0">
        {releases.length === 0 && (
          <p className="px-1 py-8 text-center text-muted-foreground">{t("release_notes.empty")}</p>
        )}
        {cards.map((note) => {
          const lead = leadParagraph(blocksOf(note));
          return (
            <article
              key={note.version}
              className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3"
            >
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {fresh.includes(note.version) && <NewTag />}
                {date(note.date)}
              </div>
              <h3 className="text-[15px] leading-[22px] font-semibold">{title(note)}</h3>
              {lead && (
                <p className="line-clamp-4 text-secondary-foreground">
                  <Inlines nodes={lead} />
                </p>
              )}
              <div className="pt-0.5">
                <button
                  type="button"
                  onClick={() => showRelease(note.version)}
                  className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                >
                  {t("release_notes.read_more")}
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          );
        })}
        {earlier.length > 0 && (
          <>
            <div className="flex items-center gap-2 px-1 pt-2 text-xs font-semibold text-muted-foreground">
              {t("release_notes.earlier")}
              <span className="h-px flex-1 bg-border" />
            </div>
            <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
              {earlier.map((note, i) => {
                const lead = leadParagraph(blocksOf(note));
                return (
                  <button
                    key={note.version}
                    type="button"
                    onClick={() => showRelease(note.version)}
                    className={cn(
                      "flex flex-col gap-0.5 px-3 py-2.5 text-left transition-colors hover:bg-muted",
                      i > 0 && "border-t border-border",
                    )}
                  >
                    <span className="flex w-full items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate font-semibold">{title(note)}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {date(note.date)}
                      </span>
                    </span>
                    {lead && (
                      <span className="w-full truncate text-muted-foreground">
                        {inlineText(lead)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      {releasesUrl && (
        <div className="flex items-center border-t border-border px-4 py-2.5">
          <a
            href={releasesUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
          >
            {t("release_notes.all_releases")}
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      )}
    </>
  );
}

function ReleaseDetail({ note, releases }: { note: ReleaseNote; releases: ReleaseNote[] }) {
  const { t } = useTranslation();
  const date = useReleaseDate();
  const title = useTitle();
  const fresh = useReleaseNotesStore((s) => s.fresh);
  const showRelease = useReleaseNotesStore((s) => s.showRelease);
  const index = releases.indexOf(note);
  const newer = index > 0 ? releases[index - 1] : null;
  const older = index >= 0 && index < releases.length - 1 ? releases[index + 1] : null;

  return (
    <>
      <div className="flex h-[52px] shrink-0 items-center gap-1 border-b border-border pr-3 pl-2">
        <button
          type="button"
          className={cn(iconButton, "pr-2 pl-1")}
          onClick={() => showRelease(null)}
        >
          <ChevronLeft className="h-4 w-4" />
          {t("release_notes.title")}
        </button>
        <span className="flex-1" />
        <CloseButton />
      </div>
      <article
        key={note.version}
        className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-5 pt-4 pb-5 *:shrink-0"
      >
        <div className="flex items-center gap-2 pt-1.5 text-xs text-muted-foreground">
          {fresh.includes(note.version) && <NewTag />}
          {date(note.date)}
        </div>
        <SheetTitle className="text-xl leading-7 font-semibold tracking-[-0.01em]">
          {title(note)}
        </SheetTitle>
        <Blocks blocks={blocksOf(note)} />
        <div className="flex pt-2">
          <a
            href={note.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-[30px] items-center gap-1.5 rounded-md border border-border-strong bg-card px-3 font-medium whitespace-nowrap text-foreground transition-colors hover:bg-muted"
          >
            {t("release_notes.view_on_github")}
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
      </article>
      {(newer || older) && (
        <nav
          aria-label={t("release_notes.more_releases")}
          className="grid grid-cols-2 border-t border-border"
        >
          {[newer, older].map((other, i) =>
            other ? (
              <button
                key={other.version}
                type="button"
                onClick={() => showRelease(other.version)}
                className={cn(
                  "flex min-w-0 flex-col gap-0.5 px-3 py-2.5 transition-colors hover:bg-muted",
                  i === 0 ? "border-r border-border text-left" : "col-start-2 text-right",
                )}
              >
                <span className="text-xs text-muted-foreground">
                  {i === 0 ? t("release_notes.newer") : t("release_notes.older")}
                </span>
                <span className="truncate font-semibold">{title(other)}</span>
              </button>
            ) : null,
          )}
        </nav>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Markdown

// A parsed note never changes order, so positions make stable keys below.

function Blocks({ blocks }: { blocks: Block[] }) {
  return blocks.map((block, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: positions in a parsed note are stable
    <MarkdownBlock key={i} block={block} />
  ));
}

function MarkdownBlock({ block }: { block: Block }) {
  switch (block.type) {
    case "heading":
      return block.level <= 2 ? (
        <h3 className="pt-2 text-sm font-semibold text-foreground">
          <Inlines nodes={block.children} />
        </h3>
      ) : (
        <h4 className="pt-1 font-semibold text-foreground">
          <Inlines nodes={block.children} />
        </h4>
      );
    case "paragraph":
      return (
        <p className="text-secondary-foreground">
          <Inlines nodes={block.children} />
        </p>
      );
    case "code":
      return (
        <pre className="overflow-x-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs leading-5 text-foreground">
          <code>{block.text}</code>
        </pre>
      );
    case "quote":
      return (
        <blockquote className="flex flex-col gap-2 border-l-2 border-border-strong pl-3">
          <Blocks blocks={block.children} />
        </blockquote>
      );
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List
          start={block.ordered && block.start !== 1 ? block.start : undefined}
          className={cn(
            "space-y-1.5 pl-5 text-secondary-foreground marker:text-muted-foreground",
            block.ordered ? "list-decimal" : "list-disc",
          )}
        >
          {block.items.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: positions in a parsed note are stable
            <li key={i} className="pl-0.5">
              {item.length === 1 && item[0].type === "paragraph" ? (
                <Inlines nodes={item[0].children} />
              ) : (
                <div className="flex flex-col gap-1.5">
                  <Blocks blocks={item} />
                </div>
              )}
            </li>
          ))}
        </List>
      );
    }
    case "rule":
      return <hr className="border-border" />;
  }
}

function Inlines({ nodes }: { nodes: Inline[] }) {
  return nodes.map((node, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: positions in a parsed note are stable
    <InlineNode key={i} node={node} />
  ));
}

function InlineNode({ node }: { node: Inline }) {
  switch (node.type) {
    case "text":
      return node.text;
    case "break":
      return <br />;
    case "code":
      return (
        <code className="rounded-[4px] bg-accent px-1 py-px font-mono text-[0.92em] text-foreground">
          {node.text}
        </code>
      );
    case "strong":
      return (
        <strong className="font-semibold text-foreground">
          <Inlines nodes={node.children} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inlines nodes={node.children} />
        </em>
      );
    case "del":
      return (
        <del>
          <Inlines nodes={node.children} />
        </del>
      );
    case "link":
      return (
        <a
          href={node.href}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-primary underline-offset-2 hover:underline"
        >
          <Inlines nodes={node.children} />
        </a>
      );
  }
}
