import type { GpuUsage } from "../shared/stats";

// Steps of 1024 carry IEC names: 994,610,155,520 bytes is 926.3 GiB, not 926.3 GB.
const UNITS = ["B", "KiB", "MiB", "GiB", "TiB"];

export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${UNITS[unit]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`;
}

/** "5K", "1.2M": no unit suffix, for tight spaces like the sidebar. Steps of 1024, like formatBytes. */
export function formatCompactRate(bytesPerSec: number): string {
  // Never more than four characters, so it fits the sidebar's fixed slot. Thresholds sit below
  // the rounding points: 9.96 would print as "10.0", 999.6 as "1000".
  if (bytesPerSec < 999.5) return `${Math.round(Math.max(bytesPerSec, 0))}`;
  let value = bytesPerSec / 1024;
  for (const unit of ["K", "M", "G"]) {
    if (value < 9.95) return `${value.toFixed(1)}${unit}`;
    if (value < 999.5 || unit === "G") return `${Math.round(value)}${unit}`;
    value /= 1024;
  }
  return "";
}

export function formatUptime(seconds: number, locale = "en"): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (locale.startsWith("zh")) {
    if (days > 0) return `${days}天 ${hours}小时`;
    if (hours > 0) return `${hours}小时 ${minutes}分`;
    return `${minutes}分`;
  }
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** "0%", "0.4%", "37%": one decimal below 10, so a nearly idle host does not read as zero. */
export function formatPercent(percent: number): string {
  const value = Math.min(Math.max(percent, 0), 100);
  if (value < 0.05) return "0%";
  // 9.95 and up would print as "10.0"; keep the text within the "100%" slot.
  if (value < 9.95) return `${value.toFixed(1)}%`;
  return `${Math.round(value)}%`;
}

export interface GpuSummary {
  total: number;
  active: number;
  unknown: number;
  average: number | null;
  peak: number | null;
}

export function gpuSummary(gpus: readonly GpuUsage[] | undefined): GpuSummary | null {
  if (!gpus?.length) return null;
  const loads = gpus.map(gpu => gpu.utilizationPercent).filter(load => load !== null);
  return {
    total: gpus.length,
    active: loads.filter(load => load > 0).length,
    unknown: gpus.length - loads.length,
    average: loads.length ? loads.reduce((sum, load) => sum + load, 0) / loads.length : null,
    peak: loads.length ? Math.max(...loads) : null,
  };
}

export function gpuActivityRatio({ active, total, unknown }: GpuSummary): string {
  if (unknown === total) return `—/${total}`;
  if (unknown) return `${active}–${active + unknown}/${total}`;
  return `${active}/${total}`;
}
