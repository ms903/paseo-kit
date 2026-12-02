import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { Text, View } from "react-native";
import type { HostSample } from "../shared/stats";
import { formatRate } from "./format";
import { useLabels } from "./messages";
import { MonitorCard } from "./stats";
import { trafficHistory } from "./traffic";

// Mirrored receive/send history as in btop's network panel, with one scale for both directions.
// https://github.com/aristocratos/btop/blob/dff655f59e11bd0a571df43ca9128a96466c35bf/src/btop_draw.cpp#L1509-L1536
export function NetworkSection({ theme, current, history }: {
  theme: PluginTheme;
  current: HostSample;
  history: readonly HostSample[];
}) {
  const { t } = useLabels();
  const chart = trafficHistory(history);
  const lanes = [
    { key: "rx", label: t("download"), icon: "ArrowDown", value: current.rxBytesPerSec, color: theme.colors.accent },
    { key: "tx", label: t("upload"), icon: "ArrowUp", value: current.txBytesPerSec, color: theme.colors.foregroundMuted },
  ] as const;

  return (
    <MonitorCard theme={theme} icon="ArrowDownUp" title={t("network")}>
      <View style={{ gap: 3 }}>
        {lanes.map(({ key, label, icon, value, color }) => (
          <View key={key} style={{ flexDirection: "row", alignItems: "center", columnGap: 12 }}>
            <View style={{ flexGrow: 0, flexShrink: 1, flexBasis: 108, minWidth: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Icon name={icon} size={12} color={color} />
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text>
              </View>
              <Text style={{ fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"], color: theme.colors.foreground }}>
                {current.networkRateAvailable === false ? "—" : formatRate(value)}
              </Text>
            </View>
            {chart && <View testID={`host-network-${key}-history`} aria-hidden style={{
              flex: 1, height: 26, alignSelf: key === "rx" ? "flex-end" : "flex-start", flexDirection: "row",
              alignItems: key === "rx" ? "flex-end" : "flex-start", gap: 1, borderColor: theme.colors.border,
              borderBottomWidth: key === "rx" ? 1 : 0, borderTopWidth: key === "tx" ? 1 : 0,
            }}>
              {chart.columns.map((bucket, i) => (
                <View key={i} style={{
                  flex: 1, height: chart.peak > 0 ? bucket[key] / chart.peak * 24 : 0, backgroundColor: color,
                }} />
              ))}
            </View>}
          </View>
        ))}
      </View>
      {chart && <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
        {t("historySpan", { value: String(chart.seconds) })} · {t("sharedPeak", { value: formatRate(chart.peak) })}
      </Text>}
    </MonitorCard>
  );
}
