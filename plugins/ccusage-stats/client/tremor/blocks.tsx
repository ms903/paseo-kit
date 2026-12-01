// React Native port of Tremor Blocks' KPI cards 06/24, Grid List 06 and line/solid Tabs.
// Copyright (c) 2025 Tremor Labs, Inc. MIT. See LICENSE and the pinned examples in the plugin README.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { isDarkSurface } from "../data";

type IconName = ComponentProps<typeof Icon>["name"];
type Tone = "blue" | "violet" | "green" | "amber" | "red" | "gray";

// Tailwind tones used by Tremor. The two entries are foreground and tinted surface.
const light = {
  blue: ["#1D4ED8", "#EFF6FF"], violet: ["#6D28D9", "#F5F3FF"], green: ["#047857", "#ECFDF5"],
  amber: ["#92400E", "#FFFBEB"], red: ["#BE123C", "#FFF1F2"], gray: ["#475569", "#F1F5F9"],
} as const;
const dark = {
  blue: ["#93C5FD", "#172944"], violet: ["#C4B5FD", "#2C2143"], green: ["#6EE7B7", "#12342B"],
  amber: ["#FCD34D", "#392D16"], red: ["#FDA4AF", "#3D1E2B"], gray: ["#CBD5E1", "#252B36"],
} as const;

export function toneColors(theme: PluginTheme, tone: Tone) {
  return (isDarkSurface(theme) ? dark : light)[tone];
}

export const cardGrid: ViewStyle = { flexDirection: "row", flexWrap: "wrap", gap: 8 };

export function cardSurface(theme: PluginTheme): ViewStyle {
  return { backgroundColor: theme.colors.surface0, borderColor: theme.colors.border, borderWidth: 1, borderRadius: 10 };
}

export function StatusBadge({ theme, tone, label, icon, dot = false }: {
  theme: PluginTheme; tone: Tone; label: string; icon?: IconName; dot?: boolean;
}) {
  const [ink, bg] = toneColors(theme, tone);
  return <View style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, backgroundColor: bg }}>
    {icon && <Icon name={icon} size={12} color={ink} />}
    {dot && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ink }} />}
    <Text style={{ color: ink, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{label}</Text>
  </View>;
}

export function KpiCard({ theme, label, value, note, icon, tone = "blue", badge, footer, testID, valueID, dense = false }: {
  theme: PluginTheme; label: string; value: string; note?: string; icon?: IconName; tone?: Tone;
  badge?: ReactNode; footer?: string; testID?: string; valueID?: string; dense?: boolean;
}) {
  const [ink, bg] = toneColors(theme, tone);
  const [number, ...suffix] = value.split(" ");
  const valueText = <Text testID={valueID} style={{ color: theme.colors.foreground, fontSize: dense ? 20 : icon ? 27 : 22, fontWeight: "600",
    letterSpacing: -0.65, fontVariant: ["tabular-nums"] }}>
    {number}{suffix.length > 0 && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500", letterSpacing: 0 }}> {suffix.join(" ")}</Text>}
  </Text>;
  const noteText = note && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{note}</Text>;
  return <View testID={testID} style={[cardSurface(theme), {
    flexBasis: "45%", flexGrow: 1, minWidth: 118, paddingHorizontal: dense ? 9 : 12, paddingVertical: dense ? 6 : 12, gap: dense ? 3 : 8,
  }]}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
      {icon && <View style={{ backgroundColor: bg, borderRadius: 6, padding: dense ? 2 : 5 }}>
        <Icon name={icon} size={dense ? 12 : 14} color={ink} />
      </View>}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500", flexShrink: 1 }}>{label}</Text>
    </View>
    {dense ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 6, rowGap: 2 }}>
      {valueText}{badge}{noteText}
    </View> : <>{valueText}{badge}{noteText}</>}
    {footer && <View style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: dense ? 3 : 6 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{footer}</Text>
    </View>}
  </View>;
}

export function Tabs<K extends string>({ theme, items, selected, onSelect, label, solid = false, dense = false }: {
  theme: PluginTheme; items: readonly { key: K; text: string; id?: string; icon?: IconName }[];
  selected: K; onSelect(tab: K): void; label: string; solid?: boolean; dense?: boolean;
}) {
  const ink = toneColors(theme, "blue")[0];
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={{
    flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: solid ? 3 : 4,
    borderBottomWidth: solid ? 0 : 1, borderColor: theme.colors.border, borderRadius: solid ? 8 : 0,
    padding: solid ? 3 : 0, backgroundColor: solid ? theme.colors.surface2 : undefined,
  }}>
    {items.map(item => {
      const on = item.key === selected;
      const color = on ? solid ? theme.colors.foreground : ink : theme.colors.foregroundMuted;
      return <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on}
        testID={item.id} onPress={() => onSelect(item.key)} style={({ pressed }) => ({
          flexGrow: 1, flexBasis: 0, minWidth: 68, paddingHorizontal: 4, paddingVertical: dense ? 3 : 6, minHeight: dense ? 30 : solid ? 36 : 42,
          alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 5,
          borderRadius: solid ? 6 : 0, borderBottomWidth: solid ? 0 : 2,
          borderColor: !solid && on ? ink : "transparent", backgroundColor: solid && on ? theme.colors.surface0 : pressed ? theme.colors.surface1 : undefined,
        })}>
        {item.icon && <Icon name={item.icon} size={13} color={color} />}
        <Text style={{ color, fontSize: 12, fontWeight: on ? "600" : "500", flexShrink: 1 }}>{item.text}</Text>
      </Pressable>;
    })}
  </View>;
}
