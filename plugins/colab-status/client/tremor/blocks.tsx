// React Native adaptation of Tremor Blocks' KPI Card 01 and Grid List 06.
// Copyright (c) 2025 Tremor Labs, Inc. MIT; see LICENSE.
// https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-01.tsx
// https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx
import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Text, View } from "react-native";

export function StatusBadge({ label, tone, theme }: {
  label: string; tone: "live" | "neutral" | "warning"; theme: PluginTheme;
}) {
  const backgroundColor = tone === "live" ? "#10B98118" : tone === "warning" ? "#F59E0B1A" : theme.colors.surface2;
  const borderColor = tone === "live" ? "#10B98130" : tone === "warning" ? "#F59E0B33" : theme.colors.border;
  return <View style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 5, borderRadius: 5,
    paddingHorizontal: 6, paddingVertical: 1, backgroundColor, borderWidth: 1, borderColor }}>
    {tone !== "neutral" && <View style={{ width: 6, height: 6, borderRadius: 3,
      backgroundColor: tone === "live" ? "#10B981" : "#D97706" }} />}
    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11, lineHeight: 16, fontWeight: "500", color: theme.colors.foreground,
      fontVariant: ["tabular-nums"] }}>{label}</Text>
  </View>;
}

export function Kpi({ theme, label, value, unit, valueLabel, valueId, children }: {
  theme: PluginTheme; label: string; value: string; unit: string;
  valueLabel?: string; valueId?: string; children?: ReactNode;
}) {
  return <View style={{ flexBasis: "44%", flexGrow: 1, minWidth: 105, gap: 3 }}>
    <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foregroundMuted }}>{label}</Text>
    <Text testID={valueId} accessibilityLabel={valueLabel} style={{ fontSize: 22, lineHeight: 27, fontWeight: "600",
      letterSpacing: -0.7, fontVariant: ["tabular-nums"], color: theme.colors.foreground }}>
      {value}<Text style={{ fontSize: 12, letterSpacing: 0, fontWeight: "500", color: theme.colors.foregroundMuted }}> {unit}</Text>
    </Text>
    {children}
  </View>;
}
