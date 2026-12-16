import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { HostSample } from "../shared/stats";
import { formatRate } from "./format";
import { useLabels } from "./messages";
import { MonitorCard } from "./stats";
import { trafficHistory } from "./traffic";
import { font, kit, tabular } from "./ui-kit";

// Mirrored receive/send history as in btop's network panel, with one scale for both directions.
// https://github.com/aristocratos/btop/blob/dff655f59e11bd0a571df43ca9128a96466c35bf/src/btop_draw.cpp#L1509-L1536
export function NetworkSection({ theme, current, history, variant = "raised" }: {
  theme: PluginTheme;
  current: HostSample;
  history: readonly HostSample[];
  variant?: "raised" | "inset";
}) {
  const { t } = useLabels();
  const chart = trafficHistory(history);
  const k = kit(theme);
  const lanes = [
    { key: "rx", label: t("download"), icon: "ArrowDown", value: current.rxBytesPerSec, color: theme.colors.accent },
    { key: "tx", label: t("upload"), icon: "ArrowUp", value: current.txBytesPerSec, color: k.series(2) },
  ] as const;

  return (
    <MonitorCard theme={theme} icon="ArrowDownUp" title={t("network")} variant={variant}>
      <View style={{ gap: 8 }}>
        {lanes.map(({ key, label, icon, value, color }) => (
          <View key={key} style={{ flexDirection: "row", alignItems: "center", columnGap: 12 }}>
            <View style={{ flexGrow: 0, flexShrink: 1, flexBasis: 108, minWidth: 0, gap: 1 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Icon name={icon} size={12} color={color} />
                <Text style={[font.caption, { color: k.c.muted }]}>{label}</Text>
              </View>
              <Text style={[font.title, tabular, { color: k.c.fg }]}>
                {current.networkRateAvailable === false ? "—" : formatRate(value)}
              </Text>
            </View>
            {chart && <View testID={`host-network-${key}-history`} aria-hidden style={{
              flex: 1, height: 28, flexDirection: "row",
              alignItems: key === "rx" ? "flex-end" : "flex-start", gap: 1.5,
              borderRadius: 6, paddingHorizontal: 4, paddingVertical: 3,
              backgroundColor: variant === "inset" ? k.c.well : k.c.inset,
            }}>
              {chart.columns.map((bucket, i) => (
                <View key={i} style={{
                  flex: 1, height: chart.peak > 0 ? Math.max(bucket[key] > 0 ? 1.5 : 0, bucket[key] / chart.peak * 22) : 0,
                  backgroundColor: color, opacity: 0.85, borderRadius: 1,
                }} />
              ))}
            </View>}
          </View>
        ))}
      </View>
      {chart && <Text style={[font.caption, tabular, { color: k.c.muted }]}>
        {t("historySpan", { value: String(chart.seconds) })} · {t("sharedPeak", { value: formatRate(chart.peak) })}
      </Text>}
    </MonitorCard>
  );
}
