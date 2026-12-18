// React Native port of Tremor Blocks' KPI cards 06/24, Grid List 06 and line/solid Tabs.
// Copyright (c) 2025 Tremor Labs, Inc. MIT. See LICENSE and the pinned examples in the plugin README.
// Restyled on the shared Paseo Kit tokens (client/ui-kit.tsx): every tone is derived from the theme.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { font, kit, mix, motion, tabular, type PressState, type Tone as KitTone } from "../ui-kit";

type IconName = ComponentProps<typeof Icon>["name"];
type Tone = "blue" | "violet" | "green" | "amber" | "red" | "gray";

const kitTone: Record<Exclude<Tone, "violet">, KitTone> = {
  blue: "accent", green: "success", amber: "warning", red: "danger", gray: "neutral",
};

/** Foreground ink and tinted surface for a tone, derived from the active theme. */
export function toneColors(theme: PluginTheme, tone: Tone): readonly [string, string] {
  const k = kit(theme);
  if (tone === "violet") {
    const base = k.series(2);
    return [mix(base, k.c.fg, k.dark ? 0.86 : 0.8), mix(base, k.c.raised, k.dark ? 0.16 : 0.1)];
  }
  const t = k.tone(kitTone[tone]);
  return [tone === "gray" ? k.c.muted : t.fg, t.soft];
}

export const cardGrid: ViewStyle = { flexDirection: "row", flexWrap: "wrap", gap: 10 };

export function cardSurface(theme: PluginTheme): ViewStyle {
  const k = kit(theme);
  return { backgroundColor: k.c.raised, borderColor: k.c.lineSoft, borderWidth: 1, borderRadius: 12 };
}

export function StatusBadge({ theme, tone, label, icon, dot = false }: {
  theme: PluginTheme; tone: Tone; label: string; icon?: IconName; dot?: boolean;
}) {
  const [ink, bg] = toneColors(theme, tone);
  return <View style={{ alignSelf: "flex-start", flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: 7, minHeight: 20, borderRadius: 999, backgroundColor: bg }}>
    {icon && <Icon name={icon} size={11} color={ink} />}
    {dot && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ink }} />}
    <Text numberOfLines={1} style={[font.caption, tabular, { color: ink, fontWeight: "600" }]}>{label}</Text>
  </View>;
}

export function KpiCard({ theme, label, value, note, icon, tone = "blue", badge, footer, footerTone = "muted", placeholder = false, testID, valueID, dense = false, surface = "raised", selected, onPress }: {
  theme: PluginTheme; label: string; value: string; note?: string; icon?: IconName; tone?: Tone;
  badge?: ReactNode; footer?: string; footerTone?: "muted" | "faint"; placeholder?: boolean;
  testID?: string; valueID?: string; dense?: boolean;
  surface?: "raised" | "inset"; selected?: boolean; onPress?(): void;
}) {
  const k = kit(theme);
  const [ink, bg] = toneColors(theme, tone);
  let valueText: ReactNode;
  if (placeholder) {
    valueText = <Text testID={valueID} numberOfLines={1} style={{
      color: k.c.muted,
      fontSize: dense ? 13 : 15,
      lineHeight: dense ? 19 : 22,
      fontWeight: "500",
    }}>{value}</Text>;
  } else {
    const [number, ...suffix] = value.split(" ");
    valueText = <Text testID={valueID} numberOfLines={1} style={[tabular, { color: k.c.fg, fontSize: dense ? 15.5 : 26, lineHeight: dense ? 19 : 31,
      fontWeight: "600", letterSpacing: dense ? -0.4 : -0.8 }]}>
      {number}{suffix.length > 0 && <Text style={{ color: k.c.muted, fontSize: dense ? 11 : 12, fontWeight: "500", letterSpacing: 0 }}> {suffix.join(" ")}</Text>}
    </Text>;
  }
  const noteText = note && <Text style={[font.caption, tabular, { color: k.c.muted }]}>{note}</Text>;
  const body = <>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {icon && <View style={{ backgroundColor: bg, borderRadius: 6, width: dense ? 16 : 22, height: dense ? 16 : 22, alignItems: "center", justifyContent: "center" }}>
        <Icon name={icon} size={dense ? 10 : 12} color={ink} />
      </View>}
      <Text numberOfLines={1} style={[font.micro, { color: k.c.muted, flexShrink: 1 }]}>{label}</Text>
    </View>
    {dense ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 5, rowGap: 1 }}>
      {valueText}{badge}{noteText}
    </View> : <View style={{ gap: 4 }}>{valueText}{badge}{noteText}</View>}
    {footer && <View style={{ borderTopWidth: 1, borderColor: k.c.lineSoft, paddingTop: dense ? 4 : 8, marginTop: "auto" }}>
      <Text style={[font.caption, tabular, { color: footerTone === "faint" ? k.c.faint : k.c.muted }]}>{footer}</Text>
    </View>}
  </>;
  const baseSurface: ViewStyle = surface === "inset"
    ? { backgroundColor: k.c.inset, borderRadius: 11, borderWidth: 0 }
    : cardSurface(theme);
  const frame: ViewStyle = {
    flexBasis: "45%", flexGrow: 1, minWidth: 128, paddingHorizontal: dense ? 10 : 14, paddingVertical: dense ? 7 : 14, gap: dense ? 3 : 10,
  };
  if (!onPress) return <View testID={testID} style={[baseSurface, frame]}>{body}</View>;
  return <Pressable testID={testID} accessibilityRole="tab" accessibilityState={{ selected: !!selected }} aria-selected={!!selected} onPress={onPress}
    style={({ hovered, pressed }: PressState) => [baseSurface, frame, {
      borderWidth: 1,
      borderColor: selected ? mix(k.c.accent, k.c.raised, 0.7) : surface === "inset" ? "transparent" : k.c.lineSoft,
      backgroundColor: pressed ? k.c.press : selected ? k.tone("accent").soft : hovered ? mix(k.c.fg, k.c.raised, 0.03) : baseSurface.backgroundColor,
    }, motion()]}>
    {selected ? <View pointerEvents="none" style={{ position: "absolute", left: 14, right: 14, top: -1, height: 2, borderRadius: 1, backgroundColor: k.c.accent }} /> : null}
    {body}
  </Pressable>;
}

export function Tabs<K extends string>({ theme, items, selected, onSelect, label, solid = false, dense = false, fit = false }: {
  theme: PluginTheme; items: readonly { key: K; text: string; id?: string; icon?: IconName }[];
  selected: K; onSelect(tab: K): void; label: string; solid?: boolean; dense?: boolean;
  /** Size each tab to its label instead of sharing the row equally (for content-width containers). */
  fit?: boolean;
}) {
  const k = kit(theme);
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={{
    flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", gap: solid ? 2 : 4,
    borderBottomWidth: solid ? 1 : 1, borderColor: solid ? k.c.lineSoft : k.c.lineSoft, borderTopWidth: solid ? 1 : 0, borderLeftWidth: solid ? 1 : 0, borderRightWidth: solid ? 1 : 0,
    borderRadius: solid ? 10 : 0, padding: solid ? 2 : 0, backgroundColor: solid ? k.c.well : undefined,
  }}>
    {items.map(item => {
      const on = item.key === selected;
      const color = on ? solid ? k.c.fg : k.c.accent : k.c.muted;
      return <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected: on }} aria-selected={on}
        testID={item.id} onPress={() => onSelect(item.key)} style={({ pressed, hovered }: PressState) => [{
          flexGrow: fit ? 0 : 1, flexShrink: fit ? 0 : 1, flexBasis: fit ? "auto" : 0, minWidth: 68, paddingHorizontal: 10, paddingVertical: dense ? 2 : 6, minHeight: dense ? 26 : solid ? 34 : 40,
          alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 6,
          borderRadius: solid ? 8 : 0, borderBottomWidth: solid ? 1 : 2, borderTopWidth: solid ? 1 : 0, borderLeftWidth: solid ? 1 : 0, borderRightWidth: solid ? 1 : 0,
          borderColor: solid ? (on ? k.c.lineSoft : "transparent") : on ? k.c.accent : "transparent",
          backgroundColor: solid && on ? k.c.raised : pressed ? k.c.press : hovered ? k.c.hover : undefined,
        }, motion()]}>
        {item.icon && <Icon name={item.icon} size={13} color={color} />}
        <Text numberOfLines={1} style={[font.small, { color, fontWeight: on ? "600" : "500", flexShrink: 1 }]}>{item.text}</Text>
      </Pressable>;
    })}
  </View>;
}
