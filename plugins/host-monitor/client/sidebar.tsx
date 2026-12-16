import type { PluginTheme, RpcOutput } from "@getpaseo/plugin";
import { useSettings, type PluginHostProps, type PluginPopoverProps, type PluginScreenProps, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useState, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { defaults, footerMetrics, settingsDefinition, type MetricKey, type MonitorSettings } from "../shared/settings";
import type { GpuUsage, hostStatsRpc } from "../shared/stats";
import { formatBytes, formatCompactRate, formatPercent, formatRate, formatUptime, gpuActivityRatio, gpuSummary } from "./format";
import { useLabels, type Translate } from "./messages";
import { GpuSection } from "./gpus";
import { NetworkSection } from "./network";
import {
  Meter,
  MonitorCard,
  Sparkline,
  diskPercent,
  memoryPercent,
  memorySeverity,
  percentSeverity,
  severityColor,
  sumDisks,
  useHostGpus,
  useHostStats,
  type Severity,
} from "./stats";
import { Button, FOOTER, FooterItem, PanelHeader, PopoverShell, font, kit, tabular } from "./ui-kit";

// Geometry follows the built-in usage summary in the same footer.
const ICON_SIZE = 14;
const FONT_SIZE = 12;
const ICON_GAP = 6;
const METRIC_GAP = 10;
const MIN_METER_WIDTH = 16;
const METER_GAP = 4;
const METER_HEIGHT = FOOTER.meter;
// Between the download and upload numbers that share one icon.
const PAIR_SEPARATOR = "/";
const PAIR_SEPARATOR_WIDTH = 8;

export const HOST_MONITOR_SCREEN_ID = "host-monitor";

type HostStats = RpcOutput<typeof hostStatsRpc>;

/** Which metrics fit, and whether the percentages get meters. */
interface LineLayout {
  shown: readonly Metric[];
  meters: boolean;
}

interface Metric {
  key: MetricKey;
  icon: string;
  /** One number, or two (download and upload) sharing the icon. */
  texts: readonly string[];
  valueWidth?: number;
  percent?: number;
  /** Sets the color of a metric with a percent. */
  severity?: Severity;
}

// Keep the processor readings together when space is tight.
const DROP_ORDER: readonly MetricKey[] = ["network", "disk"];

function metricsOf(stats: HostStats, gpu: ReturnType<typeof gpuSummary>, gpuText: string, gpuWidth: number): Metric[] {
  const { current, memory, network, disks } = stats;
  const ram = memoryPercent(memory);
  const metrics: Metric[] = [
    {
      key: "cpu",
      icon: "Cpu",
      texts: [formatPercent(current.cpuPercent)],
      percent: current.cpuPercent,
      severity: percentSeverity(current.cpuPercent),
    },
    {
      key: "memory",
      icon: "MemoryStick",
      texts: [formatPercent(ram)],
      percent: ram,
      severity: memorySeverity(memory),
    },
  ];
  if (gpu) {
    const percent = gpu.total === 1 ? gpu.average ?? undefined : undefined;
    metrics.push({
      key: "gpu",
      icon: "CircuitBoard",
      texts: [gpuText],
      valueWidth: gpu.total > 1 ? gpuWidth : undefined,
      percent,
      severity: percent === undefined ? undefined : percentSeverity(percent),
    });
  }
  if (disks.length > 0) {
    const { percent } = sumDisks(disks);
    metrics.push({
      key: "disk",
      icon: "HardDrive",
      texts: [formatPercent(percent)],
      percent,
      severity: percentSeverity(percent),
    });
  }
  if (network) {
    metrics.push({
      key: "network",
      icon: "ArrowDownUp",
      texts: current.networkRateAvailable === false ? ["—", "—"]
        : [formatCompactRate(current.rxBytesPerSec), formatCompactRate(current.txBytesPerSec)],
    });
  }
  return metrics;
}

// The widest text a slot can hold: rounded percents top out at 100%, compact rates at 4 characters.
const SLOT_TEMPLATES = ["100%", "888K", "8.8M"];
// Used until the templates are measured.
const ESTIMATED_SLOT_WIDTH = FONT_SIZE * 2.6;
const TEXT_GAP = 4;

function MetricLine({
  theme,
  layout,
  slotWidth,
}: {
  theme: PluginTheme;
  layout: LineLayout;
  slotWidth: number;
}) {
  return layout.shown.map((metric, index) => {
    const metered = layout.meters && metric.percent !== undefined;
    const valueColor =
      metric.severity !== undefined && metric.severity !== "normal"
        ? severityColor(theme, metric.severity)
        : theme.colors.foreground;
    const textStyle = { color: valueColor, fontSize: FONT_SIZE, fontVariant: ["tabular-nums" as const] };
    const [first, second] = metric.texts;
    return (
      <View
        key={metric.key}
        style={{
          flexDirection: "row",
          alignItems: "center",
          marginLeft: index === 0 ? 0 : METRIC_GAP,
          // Meter slots share the leftover width, so the line fills the row.
          flexGrow: metered ? 1 : 0,
          flexShrink: metered ? 1 : 0,
        }}
      >
        <Icon name={metric.icon} size={ICON_SIZE} color={theme.colors.foregroundMuted} />
        {metered ? (
          <Meter
            theme={theme}
            percent={metric.percent ?? 0}
            severity={metric.severity}
            height={METER_HEIGHT}
            style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: MIN_METER_WIDTH, marginLeft: ICON_GAP }}
          />
        ) : null}
        {/* Fixed slots: changing digits never move anything around them. A lone number sits
            right-aligned; a pair hugs the separator between them. */}
        <Text
          numberOfLines={1}
          style={[textStyle, { width: metric.valueWidth ?? slotWidth, marginLeft: metered ? METER_GAP : TEXT_GAP, textAlign: "right" }]}
        >
          {first}
        </Text>
        {second !== undefined ? (
          <>
            <Text
              style={{
                width: PAIR_SEPARATOR_WIDTH,
                textAlign: "center",
                color: theme.colors.foregroundMuted,
                fontSize: FONT_SIZE,
              }}
            >
              {PAIR_SEPARATOR}
            </Text>
            <Text numberOfLines={1} style={[textStyle, { width: slotWidth, textAlign: "left" }]}>
              {second}
            </Text>
          </>
        ) : null}
      </View>
    );
  });
}

/** Width of a meterless line; depends only on fixed sizes, never on values. */
function lineWidth(metrics: readonly Metric[], slotWidth: number): number {
  let width = Math.max(metrics.length - 1, 0) * METRIC_GAP;
  for (const { texts, valueWidth } of metrics) {
    width += ICON_SIZE + TEXT_GAP + (valueWidth ?? slotWidth) + (texts.length - 1) * (slotWidth + PAIR_SEPARATOR_WIDTH);
  }
  return width;
}

/** Meters when everything fits, else plain numbers; when neither fits, drop a metric and retry. */
function chooseLayout(available: number | null, metrics: readonly Metric[], slotWidth: number): LineLayout {
  let shown = metrics;
  if (available === null) return { shown, meters: false };
  for (const drop of [...DROP_ORDER, null]) {
    const plain = lineWidth(shown, slotWidth);
    const meterCount = shown.filter((m) => m.percent !== undefined).length;
    if (plain + meterCount * (ICON_GAP + MIN_METER_WIDTH + METER_GAP - TEXT_GAP) <= available) {
      return { shown, meters: true };
    }
    if (plain <= available || drop === null) return { shown, meters: false };
    shown = shown.filter((m) => m.key !== drop);
  }
  return { shown, meters: false };
}

const pressureKeys = {
  normal: "pressureNormal",
  warning: "pressureWarning",
  critical: "pressureCritical",
} as const satisfies Record<Severity, "pressureNormal" | "pressureWarning" | "pressureCritical">;

function describe(t: Translate, hostLabel: string, stats: HostStats, gpuText: string, settings: MonitorSettings): string {
  const { current, memory, network, disks } = stats;
  const parts: string[] = [];
  if (settings.cpu) parts.push(t("cpuSummary", { value: formatPercent(current.cpuPercent) }));
  if (settings.memory) parts.push(t("memorySummary", { value: formatPercent(memoryPercent(memory)) }));
  if (settings.memory && memory.pressure) {
    parts.push(t("memoryPressureSummary", { value: t(pressureKeys[memory.pressure]) }));
  }
  if (settings.gpu && gpuText) parts.push(t("gpuSummaryLabel", { value: gpuText }));
  if (settings.disk && disks.length > 0) {
    const disk = sumDisks(disks);
    parts.push(t("diskSummary", { percent: formatPercent(disk.percent), available: formatBytes(disk.availableBytes) }));
  }
  if (settings.network && network) {
    if (current.networkRateAvailable === false) parts.push(t("networkUnavailable"));
    else parts.push(
      t("downloadSummary", { value: formatRate(current.rxBytesPerSec) }),
      t("uploadSummary", { value: formatRate(current.txBytesPerSec) }),
    );
  }
  return t("hostStatusSummary", { host: hostLabel, parts: parts.join(t("listSeparator")) });
}

function layoutWidth(event: LayoutChangeEvent): number {
  return event.nativeEvent.layout.width;
}

export function HostStatusItem({ theme, host, openPopover }: PluginSidebarItemProps) {
  const { t } = useLabels();
  const preferences = useSettings(settingsDefinition);
  const settings = preferences.status === "ready" ? preferences.values : defaults;
  const refreshMs = Number(settings.refreshSeconds) * 1000;
  const visible = preferences.status !== "loading" && footerMetrics.some(key => settings[key]);
  const { data } = useHostStats(host.id, refreshMs, visible);
  const { data: gpus } = useHostGpus(host.id, refreshMs, visible && settings.gpu);
  const [available, setAvailable] = useState<number | null>(null);
  const [measuredSlot, setMeasuredSlot] = useState<number | null>(null);
  const [gpuWidth, setGpuWidth] = useState(2 * ESTIMATED_SLOT_WIDTH);
  const onAvailable = useCallback((e: LayoutChangeEvent) => setAvailable(layoutWidth(e)), []);
  const onTemplate = useCallback((e: LayoutChangeEvent) => {
    const width = Math.ceil(layoutWidth(e));
    setMeasuredSlot((current) => Math.max(current ?? 0, width));
  }, []);

  // Like the built-in usage summary: nothing until there is something to show.
  if (!visible || !data) return null;
  const gpu = settings.gpu ? gpuSummary(gpus) : null;
  let gpuText = "";
  if (gpu) {
    gpuText = gpu.total > 1 ? t("active", { value: gpuActivityRatio(gpu) })
      : gpu.average === null ? "—" : formatPercent(gpu.average);
  }
  const metrics = metricsOf(data, gpu, gpuText, gpuWidth).filter(metric => settings[metric.key]);
  if (!metrics.length) return null;
  const slotWidth = measuredSlot ?? ESTIMATED_SLOT_WIDTH;
  const layout = chooseLayout(available, metrics, slotWidth);

  return (
    <FooterItem
      theme={theme}
      testID="host-monitor-status"
      accessibilityLabel={describe(t, host.label, data, gpuText, settings)}
      onPress={() => openPopover(HostPopover)}
    >
      <View
        style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", overflow: "hidden" }}
        onLayout={onAvailable}
      >
        <MetricLine theme={theme} layout={layout} slotWidth={slotWidth} />
      </View>
      {/* Off-screen templates fix the slot width once, independent of live values. */}
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ position: "absolute", top: 0, left: 0, width: 10_000, opacity: 0 }}
      >
        {SLOT_TEMPLATES.map((template) => (
          <Text
            key={template}
            onLayout={onTemplate}
            style={{ alignSelf: "flex-start", fontSize: FONT_SIZE, fontVariant: ["tabular-nums"] }}
          >
            {template}
          </Text>
        ))}
        {gpu && gpu.total > 1 ? (
          <Text onLayout={e => setGpuWidth(Math.ceil(layoutWidth(e)) + 1)}
            style={{ alignSelf: "flex-start", fontSize: FONT_SIZE, fontVariant: ["tabular-nums"] }}>
            {gpuText}
          </Text>
        ) : null}
      </View>
    </FooterItem>
  );
}

const summaryCard: ViewStyle = { flexBasis: 132, flexGrow: 1, flexShrink: 1 };
const reading: TextStyle = { fontWeight: "600", fontVariant: ["tabular-nums"] };

function ResourceTrend({ theme, icon, title, percent, detail, severity, values, variant = "raised" }: {
  theme: PluginTheme;
  icon: string;
  title: string;
  percent: number;
  detail: string;
  severity: Severity;
  values: readonly number[];
  variant?: "raised" | "inset";
}) {
  const k = kit(theme);
  const normal = severity === "normal";
  const color = normal ? k.c.accent : severityColor(theme, severity);
  return (
    <MonitorCard theme={theme} icon={icon} title={title} style={summaryCard} variant={variant}
      trailing={!normal ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} /> : null}>
      <View style={{ flexGrow: 1, gap: 2 }}>
        <Text style={[font.display, tabular, { color: normal ? k.c.fg : color }]}>
          {formatPercent(percent)}
        </Text>
      </View>
      <View style={{ paddingHorizontal: 1 }}>
        <Sparkline values={values} color={color} height={28} />
      </View>
      <Text numberOfLines={2} style={[font.caption, tabular, { color: k.c.muted }]}>{detail}</Text>
    </MonitorCard>
  );
}

/** macOS also reports reclaimable files and pressure. */
function memoryDetail(t: Translate, memory: HostStats["memory"]): string {
  const parts = [`${formatBytes(memory.usedBytes)} / ${formatBytes(memory.totalBytes)}`];
  if (memory.cachedBytes !== null) parts.push(t("cachedFiles", { value: formatBytes(memory.cachedBytes) }));
  if (memory.pressure !== null) parts.push(t("pressure", { value: t(pressureKeys[memory.pressure]) }));
  return parts.join(" · ");
}

function StorageUsage({ theme, percent, total, used, available, mount }: {
  theme: PluginTheme;
  percent: number;
  total: number;
  used: number;
  available: number;
  mount?: string;
}) {
  const { t } = useLabels();
  const severity = percentSeverity(percent);
  const k = kit(theme);
  const color = severity === "normal" ? k.c.muted : severityColor(theme, severity);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 6 }}>
        <Text style={{
          flex: 1, minWidth: 0, fontSize: mount === undefined ? 18 : 12, letterSpacing: mount === undefined ? -0.3 : 0,
          fontWeight: "600", color: k.c.fg,
        }} numberOfLines={mount === undefined ? undefined : 2} ellipsizeMode="tail">
          {mount ?? t("available", { value: formatBytes(available) })}
        </Text>
        <Text style={[reading, { color, fontSize: 11, minWidth: 65, textAlign: "right", flexShrink: 0 }]}>
          {t("used", { value: formatPercent(percent) })}
        </Text>
      </View>
      <Meter theme={theme} percent={percent} height={mount === undefined ? 6 : 4} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 8, rowGap: 3 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {formatBytes(used)} / {formatBytes(total)}
        </Text>
        {mount !== undefined ? (
          <Text style={{ color: theme.colors.foreground, fontSize: 11 }}>
            {t("available", { value: formatBytes(available) })}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function DiskSection({ theme, disks, variant = "raised" }: { theme: PluginTheme; disks: HostStats["disks"]; variant?: "raised" | "inset" }) {
  const { t } = useLabels();
  const total = sumDisks(disks);
  return (
    <MonitorCard theme={theme} icon="HardDrive" title={t("storage")} variant={variant}>
      <StorageUsage theme={theme} percent={total.percent} used={total.usedBytes}
        total={total.totalBytes} available={total.availableBytes} />
      {disks.some((disk) => disk.fsType === "apfs") ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{t("apfsHint")}</Text>
      ) : null}
      {disks.length > 1 ? disks.map((disk) => (
        <View key={disk.mount} style={{ borderTopWidth: 1, borderTopColor: kit(theme).c.lineSoft, paddingTop: 10 }}>
          <StorageUsage theme={theme} mount={disk.mount} percent={diskPercent(disk)} used={disk.usedBytes}
            total={disk.totalBytes} available={disk.availableBytes} />
        </View>
      )) : null}
    </MonitorCard>
  );
}

function HostMetrics({ theme, data, gpus, variant = "raised" }: { theme: PluginTheme; data: HostStats; gpus?: GpuUsage[]; variant?: "raised" | "inset" }) {
  const { t } = useLabels();
  const { current, history, memory, network, disks } = data;
  const coresDetail = data.cpuCount === 1 ? t("oneCore") : t("cores", { value: String(data.cpuCount) });
  return (
    <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <ResourceTrend theme={theme} icon="Cpu" title={t("cpu")} percent={current.cpuPercent}
          detail={coresDetail} severity={percentSeverity(current.cpuPercent)}
          values={history.map((sample) => sample.cpuPercent)} variant={variant} />
        <ResourceTrend theme={theme} icon="MemoryStick" title={t("memory")} percent={memoryPercent(memory)}
          detail={memoryDetail(t, memory)} severity={memorySeverity(memory)}
          values={history.map((sample) => sample.memoryPercent)} variant={variant} />
      </View>
      <GpuSection theme={theme} gpus={gpus} variant={variant} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {network ? <View style={{ flexBasis: 300, flexGrow: 1, minWidth: 0 }}>
          <NetworkSection theme={theme} current={current} history={history} variant={variant} />
        </View> : null}
        {disks.length > 0 ? <View style={{ flexBasis: 300, flexGrow: 1, minWidth: 0 }}>
          <DiskSection theme={theme} disks={disks} variant={variant} />
        </View> : null}
      </View>
    </>
  );
}

function HostDetails({ theme, host, action, inPopover = false }: Pick<PluginHostProps, "theme" | "host"> & { action?: ReactNode; inPopover?: boolean }) {
  const { locale, t } = useLabels();
  const preferences = useSettings(settingsDefinition);
  const seconds = preferences.status === "ready" ? preferences.values.refreshSeconds : defaults.refreshSeconds;
  const refreshMs = Number(seconds) * 1000;
  const { data, isError } = useHostStats(host.id, refreshMs);
  const { data: gpus } = useHostGpus(host.id, refreshMs);

  return (
    <>
      <PanelHeader
        theme={theme}
        icon="Server"
        title={host.label}
        subtitle={data ? [
          data.hostname !== host.label ? data.hostname : null,
          t("uptime", { value: formatUptime(data.uptimeSeconds, locale) }),
          t("loadAvg", { value: data.loadAverage.map((n) => n.toFixed(2)).join(" ") }),
        ].filter(Boolean).join(" · ") : null}
        trailing={action}
      />
      {data ? <HostMetrics theme={theme} data={data} gpus={gpus} variant={inPopover ? "inset" : "raised"} /> : (
        <Text style={{ color: isError ? kit(theme).tone("danger").fg : kit(theme).c.muted, fontSize: FONT_SIZE }}>
          {isError ? t("metricsError") : t("loadingMetrics")}
        </Text>
      )}
    </>
  );
}

function HostPopover({ theme, layout, host, openScreen, close }: PluginPopoverProps) {
  const { t } = useLabels();
  return (
    <PopoverShell theme={theme} compact={layout.compact} width={380} minWidth={308} gap={12}>
      <HostDetails
        theme={theme}
        host={host}
        inPopover
        action={(
          <Button
            theme={theme}
            size="sm"
            variant="ghost"
            label={t("details")}
            accessibilityLabel={t("openDetails")}
            trailingIcon="ChevronRight"
            onPress={() => {
              close();
              openScreen({ screenId: HOST_MONITOR_SCREEN_ID });
            }}
          />
        )}
      />
    </PopoverShell>
  );
}

export function HostMonitorScreen({ theme, layout, host }: PluginScreenProps) {
  return (
    <ScrollView style={{ backgroundColor: kit(theme).c.bg }}
      contentContainerStyle={{ padding: layout.compact ? 12 : 28 }}>
      <View style={{
        alignSelf: "center",
        width: "100%",
        maxWidth: 880,
        gap: 14,
      }}>
        <HostDetails theme={theme} host={host} />
      </View>
    </ScrollView>
  );
}
