import type { HostSample } from "../shared/stats";

type TrafficSample = Pick<HostSample, "at" | "rxBytesPerSec" | "txBytesPerSec" | "networkRateAvailable">;

export function trafficHistory(samples: readonly TrafficSample[]) {
  // Don't join data across a missing counter, a counter reset, or a new host baseline.
  let firstReading = samples.length;
  while (firstReading > 0 && samples[firstReading - 1].networkRateAvailable !== false) firstReading--;
  if (samples.length - firstReading < 2) return null;

  // A counter delta is an average throughout (previous timestamp, current timestamp].
  // If history eviction removed its predecessor, the oldest point is only a time boundary.
  firstReading = Math.max(1, firstReading);
  const start = samples[firstReading - 1].at;
  const duration = samples[samples.length - 1].at - start;
  if (duration <= 0) return null;
  const count = Math.min(samples.length - firstReading, 32);
  const width = duration / count;
  let peak = 0;
  let i = firstReading;
  const columns = Array.from({ length: count }, (_, bucket) => {
    const left = width * bucket;
    const right = width * (bucket + 1);
    let rx = 0, tx = 0;
    // Weight by time spent in each bin so changing refresh cadence preserves bytes transferred.
    while (i < samples.length) {
      const reading = samples[i];
      const end = reading.at - start;
      const overlap = Math.min(right, end) - Math.max(left, samples[i - 1].at - start);
      if (overlap > 0) {
        rx += reading.rxBytesPerSec * (overlap / width);
        tx += reading.txBytesPerSec * (overlap / width);
        peak = Math.max(peak, reading.rxBytesPerSec, reading.txBytesPerSec);
      }
      if (end > right) break;
      i++;
    }
    return { rx, tx };
  });
  return { columns, peak, seconds: Math.round(duration / 1000) };
}
