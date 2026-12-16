import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Text, View, type ViewStyle } from "react-native";
import { font, kit, mix } from "./ui-kit";
import {
  GPU_RECHECK_MS,
  GPU_REFRESH_MS,
  gpuStatsRpc,
  hostStatsRpc,
  type DiskUsage,
  type MemoryPressure,
  type MemoryUsage,
} from "../shared/stats";

export function useHostStats(hostId: string, refreshMs: number, enabled = true) {
  const getStats = useRpc(hostStatsRpc);
  return useQuery({
    queryKey: ["host-stats", hostId],
    queryFn: () => getStats({}),
    enabled,
    staleTime: refreshMs,
    refetchInterval: refreshMs,
  });
}

export function useHostGpus(hostId: string, refreshMs: number, enabled = true) {
  const getGpus = useRpc(gpuStatsRpc);
  return useQuery({
    queryKey: ["host-gpus", hostId],
    queryFn: () => getGpus({}),
    enabled,
    staleTime: (query) => query.state.data?.length === 0 ? GPU_RECHECK_MS : Math.max(refreshMs, GPU_REFRESH_MS),
    refetchInterval: (query) => query.state.data?.length ? Math.max(refreshMs, GPU_REFRESH_MS) : GPU_RECHECK_MS,
    retry: false,
  });
}

/** How hot a resource runs; anything but normal gets a status color. */
export type Severity = MemoryPressure;

export function percentSeverity(percent: number): Severity {
  if (percent >= 90) return "critical";
  if (percent >= 70) return "warning";
  return "normal";
}

/** Muted until a resource runs hot, like the built-in usage summary. */
export function severityColor(theme: PluginTheme, severity: Severity): string {
  if (severity === "critical") return theme.colors.statusDanger;
  if (severity === "warning") return theme.colors.statusWarning;
  return theme.colors.foregroundMuted;
}

export function memoryPercent(memory: Pick<MemoryUsage, "usedBytes" | "totalBytes">): number {
  return memory.totalBytes > 0 ? (memory.usedBytes / memory.totalBytes) * 100 : 0;
}

/**
 * macOS reports memory pressure, which is what decides whether the Mac is short of memory: it can
 * run at high usage with no pressure at all. Elsewhere the percentage stands in for it.
 */
export function memorySeverity(memory: MemoryUsage): Severity {
  return memory.pressure ?? percentSeverity(memoryPercent(memory));
}

/** Like df: the share of the space a user can fill, so a disk at 100% really has no room left. */
export function diskPercent(disk: Pick<DiskUsage, "usedBytes" | "availableBytes">): number {
  const usable = disk.usedBytes + disk.availableBytes;
  return usable > 0 ? (disk.usedBytes / usable) * 100 : 0;
}

/** All disks added together, as one figure for the sidebar. */
export function sumDisks(disks: readonly DiskUsage[]) {
  const sum = { totalBytes: 0, usedBytes: 0, availableBytes: 0 };
  for (const disk of disks) {
    sum.totalBytes += disk.totalBytes;
    sum.usedBytes += disk.usedBytes;
    sum.availableBytes += disk.availableBytes;
  }
  return { ...sum, percent: diskPercent(sum) };
}

// A load above zero always shows a sliver, so a nearly idle meter is not mistaken for an empty one.
const MIN_FILL_WIDTH = 2;

/** A horizontal bar filled to `percent`, colored by load unless `severity` is given. Size it with `style`. */
export function Meter({
  theme,
  percent,
  severity,
  height,
  style,
}: {
  theme: PluginTheme;
  percent: number;
  severity?: Severity;
  height: number;
  style?: ViewStyle;
}) {
  const k = kit(theme);
  const clamped = Number.isFinite(percent) ? Math.min(Math.max(percent, 0), 100) : 0;
  const level = severity ?? percentSeverity(clamped);
  return (
    <View
      style={[
        {
          height,
          borderRadius: height / 2,
          overflow: "hidden",
          backgroundColor: k.c.track,
        },
        style,
      ]}
    >
      <View
        style={{
          height: "100%",
          width: `${clamped}%`,
          minWidth: clamped > 0 ? MIN_FILL_WIDTH : 0,
          borderRadius: height / 2,
          backgroundColor: level === "normal" ? mix(k.c.muted, k.c.track, 0.75) : severityColor(theme, level),
        }}
      />
    </View>
  );
}

interface SparklineProps {
  /** Values on a 0-100 scale, oldest first. */
  values: readonly number[];
  color: string;
  height: number;
}

const SPARKLINE_BARS = 32;

export function Sparkline({ values, color, height }: SparklineProps) {
  const count = Math.min(values.length, SPARKLINE_BARS);
  // Keep brief spikes visible while spacing the bars evenly in a narrow card.
  const bars = count === values.length ? values : Array.from({ length: count }, (_, index) => {
    const from = Math.floor(index * values.length / count);
    const to = Math.floor((index + 1) * values.length / count);
    let peak = 0;
    for (let sample = from; sample < to; sample++) peak = Math.max(peak, values[sample]);
    return peak;
  });
  return (
    <View aria-hidden style={{ flexDirection: "row", alignItems: "flex-end", height, gap: 2 }}>
      {bars.map((value, index) => (
        <View
          key={index}
          style={{
            flex: 1,
            height: Math.max(2, ((Number.isFinite(value) ? Math.min(Math.max(value, 0), 100) : 0) / 100) * height),
            borderTopLeftRadius: 1.5,
            borderTopRightRadius: 1.5,
            backgroundColor: color,
            // Older samples fade so the latest reading reads first.
            opacity: 0.28 + 0.62 * ((index + 1) / Math.max(1, bars.length)),
          }}
        />
      ))}
    </View>
  );
}

export function MonitorCard({ theme, icon, title, style, children, trailing, variant = "raised" }: {
  theme: PluginTheme;
  icon: string;
  title: string;
  style?: ViewStyle;
  children: ReactNode;
  trailing?: ReactNode;
  variant?: "raised" | "inset";
}) {
  const k = kit(theme);
  const inset = variant === "inset";
  return (
    <View style={[{
      minWidth: 0, padding: 14, gap: 10, borderWidth: inset ? 0 : 1, borderRadius: 12,
      borderColor: inset ? "transparent" : k.c.lineSoft, backgroundColor: inset ? k.c.inset : k.c.raised,
    }, style]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
        <Icon name={icon} size={13} color={k.c.muted} />
        <Text accessibilityRole="header" numberOfLines={1} style={[font.micro, { flex: 1, color: k.c.muted }]}>
          {title}
        </Text>
        {trailing}
      </View>
      {children}
    </View>
  );
}
