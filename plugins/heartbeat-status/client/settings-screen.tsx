import { useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { layoutPreset, layoutSettings, presets, type Layout } from "../shared/layout";
import { RowContent } from "./sidebar";
import { messages } from "./messages";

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
  return <View style={{ padding: 12, gap: 12 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("layoutHint")}</Text>
    <SettingsSection title={t("preview")}><SettingsCard>
      <View style={{ padding: 10, gap: 0 }}>
        <Text style={{ color: theme.colors.foregroundMuted, marginBottom: 5, marginTop: prefs.groupGap }}>{t("sampleGroup")}</Text>
        <RowContent theme={theme} layout={prefs} title={t("sample")} indicator="running" time="10:24"
          details={[prefs.showBranch && "main", prefs.showPath && "~/research", prefs.showLabels && "QA", prefs.showChanges && "+12 −3"].filter((s): s is string => !!s)}
          activity={{ workspaceId: "preview", count: 2, heartbeat: true }} />
        <View style={{ marginTop: 12 + prefs.rowGap }}>
          <RowContent theme={theme} layout={prefs} title={t("sampleTwo")} indicator="done" time="09:12" details={[]} />
        </View>
      </View>
    </SettingsCard></SettingsSection>
    <SettingsSection title={t("spacing")}><SettingsCard>
      <SettingsSelect label={t("preset")} value={preset} disabled={settings.saving}
        options={(preset === "custom" ? ["custom", "compact", "standard", "spacious"] as const : ["compact", "standard", "spacious"] as const)
          .map(value => ({ value, label: t(value) }))}
        onValueChange={value => { if (value !== "custom") save(presets[value]); }} />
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
  </View>;
}
