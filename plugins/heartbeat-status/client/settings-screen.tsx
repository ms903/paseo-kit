import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { layoutPreset, layoutSettings, presets, type Layout } from "../shared/layout";
import { RowContent } from "./sidebar";
import { messages } from "./messages";
import { font, kit, motion, Notice, tabular, type PressState } from "./ui-kit";

const dimensions = {
  groupGap: [0, 4, 8, 12, 16, 24, 32], rowGap: [0, 2, 4, 6, 8, 12, 16],
  fontSize: [12, 13, 14, 15, 16, 18, 20, 22], lineSpacing: [0, 2, 4, 6, 8, 12], titleLines: [1, 2, 3],
};
const fields = ["showBranch", "showPath", "showLabels", "showLastActivity", "showChanges", "showActivity", "showHeartbeat"] as const;
export function LayoutScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(layoutSettings);
  const { t } = useTranslation(messages);
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>{t("loading")}</Text>;
  if (settings.status !== "ready") return <SettingsCard><SettingsAction label={settings.error} actionLabel={t(settings.status === "invalid" ? "reset" : "reload")}
    onPress={() => { void (settings.status === "invalid" ? settings.reset() : settings.reload()); }} /></SettingsCard>;
  const prefs = settings.values;
  const preset = layoutPreset(prefs);
  const save = (patch: Partial<Layout>) => { void settings.save({ ...prefs, ...patch }, settings.revision); };
  const k = kit(theme);
  return <View style={{ paddingVertical: 8, gap: 18 }}>
    <SettingsSection title={t("preview")}><SettingsCard>
      <View style={{ margin: 12, padding: 10, paddingTop: 6, borderRadius: 12, backgroundColor: k.c.well, borderWidth: 1, borderColor: k.c.lineSoft }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: prefs.groupGap, marginBottom: 4, paddingHorizontal: 8 }}>
          <Icon name="ChevronDown" size={12} color={k.c.faint} />
          <Text style={{ flex: 1, color: k.c.muted, fontWeight: "600", fontSize: Math.max(12, prefs.fontSize - 2) }}>{t("sampleGroup")}</Text>
          <Text style={[tabular, { color: k.c.faint, fontSize: 11 }]}>2</Text>
        </View>
        <View style={{ paddingVertical: 7, paddingLeft: 10, paddingRight: 10, borderRadius: 8, backgroundColor: k.c.overlay }}>
          <View pointerEvents="none" style={{ position: "absolute", left: 2, top: 7, bottom: 7, width: 2.5, borderRadius: 1.5, backgroundColor: k.c.accent }} />
          <RowContent theme={theme} layout={prefs} title={t("sample")} indicator="running" time="10:24"
            details={[prefs.showBranch && "main", prefs.showPath && "~/research", prefs.showLabels && "QA"].filter((s): s is string => !!s)}
            changes={prefs.showChanges ? { additions: 12, deletions: 3 } : null}
            activity={{ workspaceId: "preview", count: 2, heartbeat: true }} />
        </View>
        <View style={{ marginTop: prefs.rowGap, paddingVertical: 7, paddingLeft: 10, paddingRight: 10 }}>
          <RowContent theme={theme} layout={prefs} title={t("sampleTwo")} indicator="done" time="09:12" details={[]} />
        </View>
      </View>
    </SettingsCard></SettingsSection>
    <SettingsSection title={t("spacing")}><SettingsCard>
      <View style={{ gap: 10, paddingHorizontal: 14, paddingVertical: 12 }}>
        <Text style={[font.label, { color: k.c.fg }]}>
          {t("preset")}{preset === "custom" ? " · " + t("custom") : ""}
        </Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={t("preset")} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {(["compact", "standard", "spacious"] as const).map(value => {
            const selected = preset === value;
            const p = presets[value];
            return <Pressable accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: settings.saving }} key={value}
              disabled={settings.saving} onPress={() => save(p)} style={({ hovered, pressed }: PressState) => [{
                flex: 1, minWidth: 88, minHeight: 64, padding: 10, gap: 8, borderRadius: 10, borderWidth: selected ? 1.5 : 1,
                borderColor: selected ? k.c.accent : k.c.lineSoft,
                backgroundColor: selected ? k.tone("accent").soft : pressed ? k.c.press : hovered ? k.c.hover : k.c.raised,
              }, motion()]}>
              <View style={{ gap: Math.max(2, p.rowGap + 2), height: 22, justifyContent: "center" }}>
                {[0.9, 0.62, 0.78].slice(0, value === "spacious" ? 2 : 3).map((w, i) => <View key={i}
                  style={{ height: value === "spacious" ? 5 : value === "standard" ? 4 : 3, width: `${w * 100}%`, borderRadius: 2,
                    backgroundColor: selected ? k.tone("accent").line : k.c.track }} />)}
              </View>
              <Text style={[font.small, { fontWeight: selected ? "600" : "500", color: selected ? k.tone("accent").fg : k.c.muted }]}>{t(value)}</Text>
            </Pressable>;
          })}
        </View>
      </View>
      {(Object.keys(dimensions) as (keyof typeof dimensions)[]).map(key => <SettingsSelect key={key} label={t(key)}
        value={String(prefs[key])} disabled={settings.saving}
        options={dimensions[key].map(value => ({ value: String(value), label: String(value) }))}
        onValueChange={value => save({ [key]: Number(value) })} />)}
      <SettingsSelect label={t("order")} value={prefs.order} disabled={settings.saving}
        options={(["recent", "name"] as const).map(value => ({ value, label: t(value) }))}
        onValueChange={order => save({ order })} />
    </SettingsCard></SettingsSection>
    <SettingsSection title={t("content")}><SettingsCard>
      {fields.map(key => <SettingsSwitch key={key} label={t(key)} disabled={settings.saving}
        value={prefs[key]} onValueChange={value => save({ [key]: value })} />)}
      <SettingsAction label={t("layout")} actionLabel={t("reset")} disabled={settings.saving} onPress={() => { void settings.reset(); }} />
      {settings.saveError ? <SettingsAction label={settings.saveError} actionLabel={t("reload")} onPress={() => { void settings.reload(); }} /> : null}
    </SettingsCard></SettingsSection>
    <Notice theme={theme} icon="Info" body={t("layoutHint")} />
  </View>;
}
