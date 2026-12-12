/**
 * Value axis ticks from 0 past `max` in round steps (1, 2, 2.5 or 5 times a
 * power of ten), at most four of them, so the axis reads $0, $5K, $10K, $15K
 * rather than $0, $3,125, $6,250.
 */
export function niceTicks(max: number): number[] {
  if (!(max > 0)) return [0];
  const raw = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? raw;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}
