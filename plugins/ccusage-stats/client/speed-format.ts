import type { SessionSpeedSample } from "../shared/speed";

const BASIS_PRIORITY: Record<SessionSpeedSample["basis"], number> = {
  decode: 0,
  response: 1,
  "model-time": 2,
  "whole-turn": 3,
};
const REFERENCE_AGE_MS = 10 * 60_000;

export function hasMeasuredSpeed(sample: SessionSpeedSample | undefined): sample is SessionSpeedSample {
  return !!sample && Number.isFinite(sample.tokensPerSecond) && sample.tokensPerSecond > 0;
}

export function groupTurnSpeeds(samples: readonly SessionSpeedSample[]): SessionSpeedSample[][] {
  const turns = new Map<string, SessionSpeedSample[]>();
  for (const sample of samples) {
    if (!hasMeasuredSpeed(sample)) continue;
    const previous = turns.get(sample.turnId);
    if (!previous) turns.set(sample.turnId, [sample]);
    else if (!previous.some(({ basis, source }) => basis === sample.basis && source === sample.source)) previous.push(sample);
  }
  return [...turns.values()].map((turn) => turn.sort((a, b) => BASIS_PRIORITY[a.basis] - BASIS_PRIORITY[b.basis]));
}

/** A session reference from recent measured turns, excluding estimates and the active turn. */
export function recentSpeedReference(turns: SessionSpeedSample[][], now: number, activeTurnId?: string | null) {
  const measured = turns.flat().filter((sample) => {
    const age = now - Date.parse(sample.measuredAt);
    return sample.turnId !== activeTurnId && sample.basis !== "whole-turn" && !sample.approximate &&
      age >= 0 && age <= REFERENCE_AGE_MS && hasMeasuredSpeed(sample);
  }).sort((a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt));
  const latest = measured[0];
  if (!latest) return null;
  if (!latest.durationMs) return { basis: latest.basis, rate: latest.tokensPerSecond };

  let duration = 0;
  let weightedRate = 0;
  const seen = new Set<string>();
  for (const sample of measured) {
    if (sample.basis !== latest.basis || !sample.durationMs || seen.has(sample.turnId)) continue;
    duration += sample.durationMs;
    weightedRate += sample.tokensPerSecond * sample.durationMs;
    seen.add(sample.turnId);
    if (seen.size === 3) break;
  }
  return { basis: latest.basis, rate: weightedRate / duration };
}

export function formatRate(rate: number, locale: string): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return rate < 0.1 ? `<${number.format(0.1)}` : number.format(rate);
}
