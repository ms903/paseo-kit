import type { PluginTheme } from "@getpaseo/plugin";
import { View } from "react-native";
import { kit } from "./ui-kit";
import type { ColabRateSample } from "../shared/status";
import { trendCoordinates, trendHeight, trendWidth, type BalanceShare } from "./chart-data";

export { balanceShares, type BalanceShare } from "./chart-data";

// React Native adaptation of Tremor's KPI Card 21 and CategoryBar (MIT).
// Copyright (c) 2025 Tremor Labs, Inc. See tremor/LICENSE.
// https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/components/CategoryBar.tsx
// https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-21.tsx
// Account colours come from the theme-derived categorical series (see ui-kit `series`).
const accountColor = (theme: PluginTheme, index: number) => kit(theme).series(index + 1);

type BalanceBarProps = { theme: PluginTheme; shares: readonly BalanceShare[]; label: string };

export function BalanceBar({ theme, shares, label }: BalanceBarProps) {
  if (!shares.length) return null;
  return <View testID="colab-balance-bar" accessible accessibilityRole="image" accessibilityLabel={label}
    style={{ alignSelf: "stretch", height: 6, borderRadius: 3, overflow: "hidden", backgroundColor: kit(theme).c.track,
      flexDirection: "row", columnGap: 2 }}>
    {shares.filter(item => item.share > 0).map(item => (
      <View key={item.name} style={{ flexBasis: 0, flexGrow: item.share, backgroundColor: accountColor(theme, item.colorIndex) }} />
    ))}
  </View>;
}

export function AccountSwatch({ theme, shares, name }: Omit<BalanceBarProps, "label"> & { name: string }) {
  const item = shares.find(row => row.name === name);
  if (!item) return null;
  return <View aria-hidden style={{ width: 8, height: 8, borderRadius: 2.5, backgroundColor: accountColor(theme, item.colorIndex) }} />;
}

export function RateSparkline({ theme, points, label }: { theme: PluginTheme; points: readonly ColabRateSample[]; label: string }) {
  const plot = trendCoordinates(points);
  if (!plot.length) return null;
  const color = theme.colors.accent;
  const last = plot[plot.length - 1];
  return <View testID="colab-rate-trend" accessible accessibilityRole="image" accessibilityLabel={label}
    style={{ width: trendWidth, height: trendHeight, flexShrink: 0 }}>
    {plot.slice(1).map((end, i) => {
      const start = plot[i];
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.hypot(dx, dy);
      // Paseo exposes native View on every client. Rotate each stroke about its midpoint.
      return <View key={end.at} style={{ position: "absolute", left: (start.x + end.x - length) / 2,
        top: (start.y + end.y) / 2 - 1, width: length, height: 2, borderRadius: 1,
        backgroundColor: color, transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }] }} />;
    })}
    <View style={{ position: "absolute", left: last.x - 2.5, top: last.y - 2.5,
      width: 5, height: 5, borderRadius: 3, backgroundColor: color }} />
  </View>;
}
