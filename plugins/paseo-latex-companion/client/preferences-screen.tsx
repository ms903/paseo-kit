import type { PluginTheme } from "@getpaseo/plugin";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { useFormulaLabels } from "./messages";
import { scales, type Companion } from "./preferences";
import { kit, motion, type PressState } from "./ui-kit";

export function FormulaSettings({ companion, theme }: { companion: Companion; theme: PluginTheme }) {
  const { t } = useFormulaLabels();
  const values = useSyncExternalStore(companion.subscribe, companion.read, companion.read);
  const sample = useRef<View>(null);
  const cell = useRef<HTMLTableCellElement>(null);
  const { colors } = theme;
  const k = kit(theme);
  const size = t("size");
  useEffect(() => {
    // The settings screen is registered on web. KaTeX owns only these two empty elements.
    const element = sample.current as unknown as Element | null;
    if (element?.replaceChildren) companion.preview(element, "display");
  }, [companion, values.scale]);
  useEffect(() => {
    if (cell.current) companion.preview(cell.current, "table");
  }, [companion, values.scale, values.tables]);
  return <SettingsSection title={t("title")}>
    <SettingsCard>
      <View style={{ padding: 16, gap: 14 }}>
        <Text style={{ color: k.c.muted, fontSize: 10, lineHeight: 14, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" }}>{t("preview")}</Text>
        <View accessibilityLabel={t("preview")} style={{
          justifyContent: "center", backgroundColor: k.c.inset, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, gap: 4,
        }}>
          <View ref={sample} style={{ color: colors.foreground, minHeight: 74, justifyContent: "center" } as import("react-native").TextStyle} />
          <table aria-label={t("tablePreview")} style={{ width: "100%", borderCollapse: "collapse",
            color: colors.foreground, borderTop: "1px solid " + k.c.lineSoft }}>
            <tbody><tr>
              <th scope="row" style={{ color: colors.foregroundMuted, textAlign: "left", fontSize: 12, fontWeight: 500, paddingBlock: 8 }}>
                {t("tableCell")}
              </th>
              <td ref={cell} style={{ textAlign: "right", paddingBlock: 8, overflowWrap: "anywhere" }} />
            </tr></tbody>
          </table>
        </View>
        <View style={{ gap: 8 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{size}</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel={size} style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, padding: 3,
            borderRadius: 10, backgroundColor: k.c.well, borderWidth: 1, borderColor: k.c.lineSoft }}>
            {scales.map(scale => {
              const selected = values.scale === scale;
              return <Pressable key={scale} accessibilityRole="radio" accessibilityLabel={scale + "%"}
                aria-checked={selected} onPress={() => companion.update({ scale })}
                style={({ hovered, pressed }: PressState) => [{ flex: 1, minWidth: 52, minHeight: 38, alignItems: "center", justifyContent: "center",
                  borderRadius: 8, borderWidth: 1, borderColor: selected ? k.c.lineSoft : "transparent",
                  backgroundColor: selected ? k.c.raised : pressed ? k.c.press : hovered ? k.c.hover : "transparent" }, motion()]}>
                <Text style={{ color: selected ? k.c.fg : k.c.muted, fontSize: 13,
                  fontVariant: ["tabular-nums"], fontWeight: selected ? "600" : "500" }}>{scale}%</Text>
              </Pressable>;
            })}
          </View>
        </View>
      </View>
      <SettingsSwitch label={t("tables")} value={values.tables}
        onValueChange={tables => companion.update({ tables })} />
    </SettingsCard>
  </SettingsSection>;
}
