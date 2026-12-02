import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { scales, type Companion } from "./preferences";

export function FormulaSettings({ companion, chinese, theme }: { companion: Companion; chinese: boolean; theme: PluginTheme }) {
  const values = useSyncExternalStore(companion.subscribe, companion.read, companion.read);
  const sample = useRef<View>(null);
  const cell = useRef<HTMLTableCellElement>(null);
  const { colors } = theme;
  const size = chinese ? "公式字号" : "Formula size";
  useEffect(() => {
    // The settings screen is registered on web. KaTeX owns only these two empty elements.
    const element = sample.current as unknown as Element | null;
    if (element?.replaceChildren) companion.preview(element, "display");
  }, [companion, values.scale]);
  useEffect(() => {
    if (cell.current) companion.preview(cell.current, "table");
  }, [companion, values.scale, values.tables]);
  return <SettingsSection title={chinese ? "公式显示" : "Formula display"}>
    <SettingsCard>
      <View style={{ padding: 14, gap: 12 }}>
        <View accessibilityLabel={chinese ? "公式预览" : "Formula preview"} style={{
          justifyContent: "center", backgroundColor: colors.surface2, borderRadius: 8, paddingHorizontal: 10,
        }}>
          <View ref={sample} style={{ color: colors.foreground, minHeight: 72, justifyContent: "center" } as import("react-native").TextStyle} />
          <table aria-label={chinese ? "表格公式预览" : "Table formula preview"} style={{ width: "100%", borderCollapse: "collapse",
            color: colors.foreground, borderTop: "1px solid " + colors.border }}>
            <tbody><tr>
              <th scope="row" style={{ color: colors.foregroundMuted, textAlign: "left", fontSize: 12, fontWeight: 500, paddingBlock: 6 }}>
                {chinese ? "表格单元格" : "Table cell"}
              </th>
              <td ref={cell} style={{ textAlign: "right", paddingBlock: 6, overflowWrap: "anywhere" }} />
            </tr></tbody>
          </table>
        </View>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "500" }}>{size}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={size} style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
          {scales.map(scale => <Pressable key={scale} accessibilityRole="radio" accessibilityLabel={scale + "%"}
            aria-checked={values.scale === scale} onPress={() => companion.update({ scale })}
            style={({ pressed }) => ({ flex: 1, minWidth: 50, minHeight: 44, alignItems: "center", justifyContent: "center",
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
