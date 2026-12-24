import { formatCurrency } from "@/lib/utils";

/**
 * Value axis ticks from 0 past `max` in round steps (1, 2, 2.5 or 5 times a
 * power of ten), at most four of them, so the axis reads $0, $5K, $10K, $15K
 * rather than $0, $3,125, $6,250. With a `min` below 0 they start before it.
 */
export function niceTicks(max: number, min = 0): number[] {
  const range = Math.max(0, max) - Math.min(0, min);
  if (!(range > 0)) return [0];
  const raw = range / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  const first = Math.min(0, Math.floor(min / step));
  const last = Math.max(0, Math.ceil(max / step));
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

/** An amount as a value axis writes it, such as $1.5K. */
export function compactMoney(value: number, currency: string): string {
  return formatCurrency(value, currency, undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
}

let measureContext: CanvasRenderingContext2D | null | undefined;

/** The width of a label in a chart's type, to size the axes to their labels. */
export function chartTextWidth(text: string, weight = 400, size = 12): number {
  if (measureContext === undefined)
    measureContext = document.createElement("canvas").getContext("2d");
  if (!measureContext) return text.length * 7;
  measureContext.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
  return measureContext.measureText(text).width;
}

/** The width of a value axis with these labels. */
export function valueAxisWidth(labels: string[], size = 12): number {
  return Math.ceil(Math.max(...labels.map((label) => chartTextWidth(label, 400, size)))) + 10;
}
