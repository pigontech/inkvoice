import { Check, ChevronDown } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export interface OverflowTab {
  value: string;
  label: string;
  /** A number after the label, such as how many rows the tab holds. Zero shows nothing. */
  count?: number;
  /** "danger" draws the count in red, for rows that need attention. */
  tone?: "danger";
  /** Tabs with a lower priority keep their place longer when room runs out. Defaults to the position. */
  priority?: number;
}

interface Props {
  tabs: OverflowTab[];
  /** The selected tab's value (the parent <Tabs> is controlled). */
  value: string;
  onValueChange: (value: string) => void;
  /** Label of the menu that holds the tabs that don't fit, such as "More". */
  moreLabel: string;
  className?: string;
}

// Same box as TabsTrigger. Text is measured at the selected (semibold) weight,
// so which tabs fit never depends on which tab is selected.
const slotClass =
  "inline-flex h-[23px] flex-none items-center gap-1.5 rounded-sm border border-transparent px-2.5 text-[12.5px] whitespace-nowrap";

const sum = (values: number[]) => values.reduce((total, v) => total + v, 0);

/**
 * How many leading tabs fit in front of the overflow menu. The menu slot is
 * sized for what it shows: "More", or the selected tab's label when that tab
 * is in the menu. Tabs are measured at the selected weight, so picking a
 * visible tab never changes what fits.
 */
export function fitTabCount(
  tabWidths: number[],
  slotWidths: number[],
  moreWidth: number,
  available: number,
  selectedIndex: number,
): number {
  const n = tabWidths.length;
  if (sum(tabWidths) <= available) return n;
  for (let count = n - 1; count >= 0; count--) {
    const slot = selectedIndex >= count ? (slotWidths[selectedIndex] ?? moreWidth) : moreWidth;
    if (sum(tabWidths.slice(0, count)) + slot <= available) return count;
  }
  return 0;
}

/**
 * Tab positions in the order they keep their place: by priority, then by
 * position. The first ones stay in the row; the last ones move to the menu first.
 */
export function keepOrder(priorities: (number | undefined)[]): number[] {
  return priorities
    .map((priority, index) => ({ index, rank: priority ?? index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.index);
}

// The count sits in its own pill, so give assistive tech "Paid (21)", not "Paid21".
const nameOf = (tab: OverflowTab) => (tab.count ? `${tab.label} (${tab.count})` : undefined);

function TabCount({ tab, selected }: { tab: OverflowTab; selected: boolean }) {
  if (!tab.count) return null;
  return (
    <span
      className={cn(
        "rounded-full px-[5px] text-[11px] leading-4 font-semibold tabular-nums",
        selected
          ? "bg-white/20 text-brand-foreground"
          : tab.tone === "danger"
            ? "bg-destructive-soft text-destructive"
            : "bg-accent text-muted-foreground",
      )}
    >
      {tab.count}
    </span>
  );
}

interface Metrics {
  tabWidths: number[];
  slotWidths: number[];
  moreWidth: number;
  available: number;
}

/**
 * A tab row that always stays on one line: tabs that don't fit move into a
 * menu at the end of the row. Use it inside a controlled <Tabs>.
 */
export function OverflowTabsList({ tabs, value, onValueChange, moreLabel, className }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState<Metrics | null>(null);

  const measure = useCallback(() => {
    const root = rootRef.current;
    const bar = barRef.current;
    const ruler = measureRef.current;
    if (!root || !bar || !ruler) return;
    const widthOf = (selector: string) =>
      Array.from(ruler.querySelectorAll<HTMLElement>(selector), (el) =>
        Math.ceil(el.getBoundingClientRect().width),
      );
    const style = getComputedStyle(bar);
    const chrome =
      Number.parseFloat(style.paddingLeft) +
      Number.parseFloat(style.paddingRight) +
      Number.parseFloat(style.borderLeftWidth) +
      Number.parseFloat(style.borderRightWidth);
    const available = root.getBoundingClientRect().width - chrome;
    setMetrics({
      tabWidths: widthOf("[data-ruler=tab]"),
      slotWidths: widthOf("[data-ruler=slot]"),
      moreWidth: widthOf("[data-ruler=more]")[0] ?? 0,
      available,
    });
  }, []);

  const labels = tabs.map((tab) => `${tab.label}\u0001${tab.count || ""}`).join("\u0000");
  // Measure before paint, then again whenever the room or the text size
  // changes (window resize, sidebar toggle, web font swap, language change).
  // biome-ignore lint/correctness/useExhaustiveDependencies: labels and moreLabel change what the ruler renders
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(() => measure());
    if (rootRef.current) observer.observe(rootRef.current);
    if (measureRef.current) observer.observe(measureRef.current);
    return () => observer.disconnect();
  }, [measure, labels, moreLabel]);

  // Until the first measurement (before paint) every tab is shown.
  const order = keepOrder(tabs.map((tab) => tab.priority));
  const keepCount = metrics
    ? fitTabCount(
        order.map((i) => metrics.tabWidths[i] ?? 0),
        order.map((i) => metrics.slotWidths[i] ?? 0),
        metrics.moreWidth,
        metrics.available,
        order.indexOf(tabs.findIndex((tab) => tab.value === value)),
      )
    : tabs.length;
  const kept = new Set(order.slice(0, keepCount));
  const visible = tabs.filter((_, i) => kept.has(i));
  const overflow = tabs.filter((_, i) => !kept.has(i));
  const selectedOverflow = overflow.find((tab) => tab.value === value);

  return (
    <div ref={rootRef} className={cn("relative flex w-full min-w-0", className)}>
      {/* Off-screen ruler with every label, so widths are known before they are shown. */}
      <div
        aria-hidden="true"
        className="pointer-events-none invisible absolute top-0 left-0 h-0 w-0 overflow-hidden"
      >
        <div ref={measureRef} className="flex w-max font-semibold">
          {tabs.map((tab) => (
            <span key={tab.value} data-ruler="tab" className={slotClass}>
              {tab.label}
              <TabCount tab={tab} selected={false} />
            </span>
          ))}
          {tabs.map((tab) => (
            <span key={tab.value} data-ruler="slot" className={slotClass}>
              {tab.label}
              <ChevronDown className="size-3.5" />
            </span>
          ))}
          <span data-ruler="more" className={slotClass}>
            {moreLabel}
            <ChevronDown className="size-3.5" />
          </span>
        </div>
      </div>

      <div
        ref={barRef}
        className="inline-flex max-w-full min-w-0 items-center rounded-md border border-border/60 bg-muted p-[3px] text-muted-foreground"
      >
        <TabsList className="min-h-0 min-w-0 flex-nowrap rounded-none border-0 bg-transparent p-0">
          {visible.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value} aria-label={nameOf(tab)}>
              {tab.label}
              <TabCount tab={tab} selected={tab.value === value} />
            </TabsTrigger>
          ))}
        </TabsList>
        {overflow.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className={cn(
                slotClass,
                "cursor-pointer font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 data-popup-open:text-foreground [&_svg]:shrink-0",
                selectedOverflow &&
                  "bg-brand font-semibold text-brand-foreground hover:text-brand-foreground data-popup-open:text-brand-foreground",
              )}
            >
              {selectedOverflow ? selectedOverflow.label : moreLabel}
              <ChevronDown className="size-3.5 opacity-80" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-44">
              {overflow.map((tab) => (
                <DropdownMenuItem
                  key={tab.value}
                  aria-label={nameOf(tab)}
                  onClick={() => onValueChange(tab.value)}
                >
                  <span className={cn("flex-1", tab.value === value && "font-medium")}>
                    {tab.label}
                  </span>
                  {!!tab.count && (
                    <span
                      className={cn(
                        "text-xs tabular-nums",
                        tab.tone === "danger" ? "text-destructive" : "text-muted-foreground",
                      )}
                    >
                      {tab.count}
                    </span>
                  )}
                  <Check
                    className={cn("text-muted-foreground", tab.value !== value && "invisible")}
                  />
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
