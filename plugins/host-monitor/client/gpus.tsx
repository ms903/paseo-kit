import type { PluginTheme } from "@getpaseo/plugin";
import { Text, View, type TextStyle } from "react-native";
import type { GpuUsage } from "../shared/stats";
import { formatBytes, formatPercent, gpuActivityRatio, gpuSummary } from "./format";
import { useLabels } from "./messages";
import { Meter, MonitorCard, percentSeverity, severityColor } from "./stats";
import { kit } from "./ui-kit";

function SingleGpu({ theme, gpu }: { theme: PluginTheme; gpu: GpuUsage }) {
  const { t } = useLabels();
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  const value: TextStyle = { color: theme.colors.foreground, fontSize: 12, fontVariant: ["tabular-nums"] };
  return (
    <View style={{ gap: 7 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={[value, { flex: 1, fontWeight: "500" }]}>{gpu.name}</Text>
        {gpu.temperatureCelsius !== null ? <Text style={value}>{gpu.temperatureCelsius} °C</Text> : null}
      </View>
      {gpu.utilizationPercent !== null ? (
        <>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
            <Text style={muted}>{t("utilization")}</Text>
            <Text style={value}>{formatPercent(gpu.utilizationPercent)}</Text>
          </View>
          <Meter theme={theme} percent={gpu.utilizationPercent} height={4} />
        </>
      ) : null}
      {gpu.vramUsedBytes !== null || gpu.vramTotalBytes !== null ? (
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
          <Text style={muted}>{t("vram")}</Text>
          <Text style={value}>
            {gpu.vramUsedBytes !== null && gpu.vramTotalBytes !== null
              ? `${formatBytes(gpu.vramUsedBytes)} / ${formatBytes(gpu.vramTotalBytes)}`
              : gpu.vramTotalBytes !== null
                ? t("vramTotal", { value: formatBytes(gpu.vramTotalBytes) })
                : gpu.vramUsedBytes !== null
                  ? t("vramUsed", { value: formatBytes(gpu.vramUsedBytes) })
                  : null}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function GpuTableRow({ theme, device, model, load, memory, temperature, loadColor, memoryColor, header = false, alternate = false }: {
  theme: PluginTheme;
  device: string;
  model?: string;
  load?: string;
  memory?: string;
  temperature?: string;
  loadColor?: string;
  memoryColor?: string;
  header?: boolean;
  alternate?: boolean;
}) {
  const k = kit(theme);
  const style: TextStyle = {
    color: header ? k.c.muted : k.c.fg,
    fontSize: header ? 10 : 12,
    letterSpacing: header ? 0.5 : 0,
    fontVariant: ["tabular-nums"],
  };
  const numeric: TextStyle = { ...style, textAlign: "right" };
  return (
    <View style={{
      paddingVertical: header ? 6 : 6, paddingHorizontal: 9, gap: 2,
      borderTopWidth: header ? 0 : 1, borderTopColor: k.c.lineSoft,
      backgroundColor: header ? k.c.well : alternate ? k.c.well : "transparent",
    }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={[style, { flex: 1, minWidth: 0, fontWeight: "600" }]}>{device}</Text>
        {load !== undefined ? <Text style={[numeric, { width: 35, color: loadColor ?? numeric.color }]}>{load}</Text> : null}
        {memory !== undefined ? <Text style={[numeric, { width: 73, color: memoryColor ?? numeric.color }]}>{memory}</Text> : null}
        {temperature !== undefined ? <Text style={[numeric, { width: 42 }]}>{temperature}</Text> : null}
      </View>
      {model ? <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>{model}</Text> : null}
    </View>
  );
}

function gib(bytes: number | null): string {
  return bytes === null ? "—" : (bytes / 1024 ** 3).toFixed(1);
}

function readingColor(theme: PluginTheme, percent: number | null) {
  if (percent === null || percent === 0) return theme.colors.foregroundMuted;
  const severity = percentSeverity(percent);
  return severity === "normal" ? theme.colors.foreground : severityColor(theme, severity);
}

function GpuTable({ theme, gpus, showNames, inset = false }: { theme: PluginTheme; gpus: readonly GpuUsage[]; showNames: boolean; inset?: boolean }) {
  const { t } = useLabels();
  const hasLoad = gpus.some((gpu) => gpu.utilizationPercent !== null);
  const hasMemory = gpus.some((gpu) => gpu.vramUsedBytes !== null || gpu.vramTotalBytes !== null);
  const hasTemp = gpus.some((gpu) => gpu.temperatureCelsius !== null);
  return (
    <View style={{ borderRadius: 8, borderWidth: inset ? 0 : 1, borderColor: inset ? "transparent" : kit(theme).c.lineSoft,
      backgroundColor: inset ? kit(theme).c.well : "transparent", overflow: "hidden" }}>
      <GpuTableRow theme={theme} header device="GPU" load={hasLoad ? t("load") : undefined}
        memory={hasMemory ? t("vramGib") : undefined} temperature={hasTemp ? t("temperature") : undefined} />
      {gpus.map((gpu, index) => {
        const vramPercent = gpu.vramUsedBytes !== null && gpu.vramTotalBytes
          ? (gpu.vramUsedBytes / gpu.vramTotalBytes) * 100 : null;
        return (
          <GpuTableRow key={gpu.id} theme={theme} device={gpu.deviceLabel ?? gpu.id}
            model={showNames ? gpu.name : undefined} alternate={index % 2 === 1}
            load={hasLoad ? (gpu.utilizationPercent === null ? "—" : formatPercent(gpu.utilizationPercent)) : undefined}
            loadColor={readingColor(theme, gpu.utilizationPercent)}
            memory={hasMemory ? `${gib(gpu.vramUsedBytes)} / ${gib(gpu.vramTotalBytes)}` : undefined}
            memoryColor={readingColor(theme, vramPercent)}
            temperature={hasTemp ? (gpu.temperatureCelsius === null ? "—" : `${Math.round(gpu.temperatureCelsius)} °C`) : undefined} />
        );
      })}
    </View>
  );
}

export function GpuSection({ theme, gpus, variant = "raised" }: { theme: PluginTheme; gpus?: readonly GpuUsage[]; variant?: "raised" | "inset" }) {
  const { t } = useLabels();
  const summary = gpuSummary(gpus);
  if (!gpus?.length || !summary) return null;
  const first = gpus[0];
  const sharedName = gpus.length > 1 && gpus.every((gpu) => gpu.name === first.name) ? first.name : null;
  const multiple = gpus.length > 1;
  const title = multiple ? `GPU · ${t("active", { value: gpuActivityRatio(summary) })}` : "GPU";
  const detail = [];
  if (summary.average !== null && summary.peak !== null) {
    detail.push(t(summary.unknown ? "reportedAverage" : "average", { value: formatPercent(summary.average) }));
    detail.push(t("peak", { value: formatPercent(summary.peak) }));
  }
  if (summary.unknown) detail.push(t("unknown", { value: String(summary.unknown) }));
  return (
    <MonitorCard theme={theme} icon="CircuitBoard" title={title} variant={variant}>
      {sharedName ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{sharedName}</Text> : null}
      {multiple ? <View style={{ gap: 5 }} testID="gpu-group-activity">
        <View style={{ flexDirection: "row", gap: 2 }} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {gpus.map(gpu => <View key={gpu.id}
            style={{ flex: 1, height: 6, overflow: "hidden", borderRadius: 3, backgroundColor: kit(theme).c.track,
              ...(gpu.utilizationPercent === null ? { borderWidth: 1, borderStyle: "dashed", borderColor: theme.colors.foregroundMuted } : {}) }}>
            {gpu.utilizationPercent !== null && Number.isFinite(gpu.utilizationPercent) && gpu.utilizationPercent > 0 ? <View style={{ height: "100%", minWidth: 1,
              width: `${Math.min(100, Math.max(0, gpu.utilizationPercent))}%`, backgroundColor: theme.colors.accent }} /> : null}
          </View>)}
        </View>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
          {detail.join(" · ")}
        </Text>
      </View> : null}
      {!multiple
        ? <SingleGpu theme={theme} gpu={first} />
        : <GpuTable theme={theme} gpus={gpus} showNames={!sharedName} inset={variant === "inset"} />}
    </MonitorCard>
  );
}
