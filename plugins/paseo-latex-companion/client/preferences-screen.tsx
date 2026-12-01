import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { scales, type Companion } from "./preferences";

export function FormulaSettings({ companion, chinese, theme }: { companion: Companion; chinese: boolean; theme: PluginTheme }) {
  const values = useSyncExternalStore(companion.subscribe, companion.read, companion.read);
  const sample = useRef<View>(null);
  const { colors } = theme;
  const size = chinese ? "公式字号" : "Formula size";
  useEffect(() => {
    // This companion is registered on React Native Web. KaTeX owns only the contents of this view.
    const element = sample.current as unknown as Element | null;
    if (element?.replaceChildren) companion.preview(element);
  }, [companion, values.scale]);
  return <SettingsSection title={chinese ? "公式显示" : "Formula display"}>
    <SettingsCard>
      <View style={{ padding: 14, gap: 12 }}>
        <View accessibilityLabel={chinese ? "公式预览" : "Formula preview"} style={{
          minHeight: 88, justifyContent: "center", backgroundColor: colors.surface2, borderRadius: 8, paddingHorizontal: 8,
        }}>
          <View ref={sample} style={{ color: colors.foreground } as import("react-native").TextStyle} />
        </View>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "500" }}>{size}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={size} style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {scales.map(scale => <Pressable key={scale} accessibilityRole="radio" accessibilityLabel={scale + "%"}
            accessibilityState={{ checked: values.scale === scale }} onPress={() => companion.update({ scale })}
            style={({ pressed }) => ({ flex: 1, minWidth: 50, minHeight: 42, alignItems: "center", justifyContent: "center",
              borderRadius: 7, borderWidth: 1, borderColor: values.scale === scale ? colors.accent : colors.border,
              backgroundColor: pressed || values.scale === scale ? colors.surface2 : colors.surface0 })}>
            <Text style={{ color: values.scale === scale ? colors.accent : colors.foreground, fontSize: 13,
              fontVariant: ["tabular-nums"], fontWeight: values.scale === scale ? "600" : "400" }}>{scale}%</Text>
          </Pressable>)}
        </View>
      </View>
      <SettingsSwitch label={chinese ? "排版表格中的公式" : "Typeset formulas in tables"} value={values.tables}
        onValueChange={tables => companion.update({ tables })} />
    </SettingsCard>
  </SettingsSection>;
}
