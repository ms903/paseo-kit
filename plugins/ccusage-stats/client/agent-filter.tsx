import type { PluginTheme } from "@getpaseo/plugin";
import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { SwatchDot } from "./charts";
import { agentSeriesKey, agentSwatch } from "./data";
import { agentLabel } from "./format";
import { font, kit, mix, motion } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

const en = {
  allAgents: "All agents",
  filter: "Filter report by agent, {{agent}}",
  clear: "Clear agent filter",
  group: "Report agent",
};
const translations = typeof defineTranslations === "function" && typeof useTranslation === "function"
  ? defineTranslations({ resources: { en, "zh-CN": {
    allAgents: "全部 Agent",
    filter: "按 Agent 筛选报表，当前为 {{agent}}",
    clear: "清除 Agent 筛选",
    group: "报表 Agent",
  } } }) : null;
const useFilterLabel: () => (key: keyof typeof en, options?: { agent: string }) => string = translations
  ? () => useTranslation(translations).t
  : () => (key, options) => en[key].replace("{{agent}}", options?.agent ?? "");

export function AgentFilterButton({ theme, agent, open, toggle, clear, compact = false }: {
  theme: PluginTheme;
  agent: string | null;
  open: boolean;
  toggle(): void;
  clear(): void;
  compact?: boolean;
}) {
  const t = useFilterLabel();
  const k = kit(theme);
  const active = agent !== null;
  const label = active ? agentLabel(agent) : t("allAgents");
  const fg = active ? k.tone("accent").fg : k.c.fg;
  const iconColor = active ? k.tone("accent").fg : k.c.muted;
  const controlHeight = compact ? 40 : 36;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" }}>
      <Pressable
        testID="usage-agent-filter"
        accessibilityRole="button"
        accessibilityLabel={t("filter", { agent: label })}
        accessibilityState={{ expanded: open, selected: active }}
        aria-expanded={open}
        onPress={toggle}
        style={({ hovered, pressed }: HoverState) => [{
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          minHeight: controlHeight,
          height: compact ? undefined : controlHeight,
          minWidth: 0,
          flexShrink: 1,
          paddingHorizontal: 11,
          borderRadius: 9,
          borderWidth: 1,
          borderColor: active ? k.tone("accent").line : open ? mix(k.c.accent, k.c.raised, 0.45) : k.c.lineSoft,
          backgroundColor: pressed
            ? k.c.press
            : active
              ? k.tone("accent").soft
              : hovered
                ? k.c.hover
                : k.c.raised,
        }, motion()]}
      >
        <Icon name="Filter" size={13} color={iconColor} />
        <Text numberOfLines={1} style={[font.small, { flexShrink: 1, fontWeight: active ? "600" : "500", color: fg }]}>
          {label}
        </Text>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={iconColor} />
      </Pressable>
      {active ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("clear")}
          onPress={clear}
          style={({ hovered, pressed }: HoverState) => [{
            width: controlHeight,
            minHeight: controlHeight,
            height: compact ? undefined : controlHeight,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: k.c.lineSoft,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : k.c.raised,
          }, motion()]}
        >
          <Icon name="X" size={14} color={k.c.muted} />
        </Pressable>
      ) : null}
    </View>
  );
}

export function AgentFilterOptions({ theme, options, order, agent, onSelect, compact = false }: {
  theme: PluginTheme;
  options: readonly string[];
  order: readonly string[];
  agent: string | null;
  onSelect(agent: string | null): void;
  compact?: boolean;
}) {
  const t = useFilterLabel();
  const k = kit(theme);
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={t("group")} style={{
      flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 8, borderRadius: 10, borderWidth: 1,
      borderColor: k.c.lineSoft, backgroundColor: k.c.well,
    }}>
      {[null, ...options].map((option) => {
        const checked = agent === option;
        const label = option === null ? t("allAgents") : agentLabel(option);
        return (
          <Pressable key={agentSeriesKey(option)} accessibilityRole="radio" accessibilityState={{ checked }} aria-checked={checked}
            accessibilityLabel={label} onPress={() => onSelect(option)}
            style={({ hovered, pressed }: HoverState) => [{
              flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 38 : 32, maxWidth: "100%",
              paddingHorizontal: 10, borderRadius: 8, borderWidth: 1,
              borderColor: checked ? k.tone("accent").line : k.c.lineSoft,
              backgroundColor: pressed ? k.c.press : checked ? k.tone("accent").soft : hovered ? k.c.hover : k.c.raised,
            }, motion()]}>
            {option === null ? null : <SwatchDot swatch={agentSwatch(theme, order, option)} />}
            <Text style={[font.small, { flexShrink: 1, color: checked ? k.tone("accent").fg : k.c.fg, fontWeight: checked ? "600" : "500" }]}>
              {label}
            </Text>
            {checked ? <Icon name="Check" size={13} color={k.tone("accent").fg} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}
