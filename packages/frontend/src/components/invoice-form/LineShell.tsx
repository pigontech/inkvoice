import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical, X } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

interface LineShellProps {
  sortId: string;
  /** The columns, with the grid areas `drag` and `remove` at the ends. */
  grid: string;
  canRemove: boolean;
  onRemove: () => void;
  /** Enter in any field of the line: go to the next line, or start one. */
  onEnter: () => void;
  error?: string;
  errorId: string;
  children: ReactNode;
  /** Under the columns, across the line. */
  below?: ReactNode;
}

/** What every line of the editor has: the drag handle, the remove button, Enter and its error. */
export function LineShell({
  sortId,
  grid,
  canRemove,
  onRemove,
  onEnter,
  error,
  errorId,
  children,
  below,
}: LineShellProps) {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: sortId });

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The catalog list stops Enter itself when it picks an entry.
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") return;
    // Shift+Enter starts a new line in the item text.
    if (tag === "TEXTAREA" && e.shiftKey) return;
    e.preventDefault();
    onEnter();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Enter moves between lines; the fields inside handle everything else
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        position: isDragging ? "relative" : undefined,
      }}
      className={cn(
        "border-b border-border py-2.5 last:border-b-0 @min-[640px]/items:border-b-0 @min-[640px]/items:py-1",
        isDragging && "opacity-50",
      )}
      onKeyDown={handleKeyDown}
    >
      <div className={grid}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          className="flex h-8 cursor-grab items-center justify-center text-muted-foreground transition-colors [grid-area:drag] hover:text-foreground active:cursor-grabbing"
          aria-label={t("a11y.drag_to_reorder")}
        >
          <GripVertical className="h-4 w-4" />
        </button>

        {children}

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="mt-0.5 text-muted-foreground [grid-area:remove]"
          aria-label={t("a11y.remove_item")}
          onClick={onRemove}
          disabled={!canRemove}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {below}
      {error && (
        <p id={errorId} className="mt-1 pl-6 text-xs text-destructive animate-slide-down">
          {error}
        </p>
      )}
    </div>
  );
}
