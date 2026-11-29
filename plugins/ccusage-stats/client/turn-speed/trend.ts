export const TREND_SECONDS = 60;

export interface SpeedTrend {
  second: number;
  points: readonly (number | null)[];
}

/** Sample the displayed rate at one-second intervals. Missing intervals stay blank. */
export function sampleTrend(previous: SpeedTrend | undefined, second: number, rate: number | null): SpeedTrend | undefined {
  if (previous?.second === second) return previous;
  const elapsed = previous ? second - previous.second : 0;
  const points = elapsed > 0 && elapsed < TREND_SECONDS && previous
    ? [...previous.points.slice(elapsed - TREND_SECONDS), ...Array<null>(elapsed - 1).fill(null), rate]
    : [rate];
  return points.some((point) => point !== null) ? { second, points } : undefined;
}
