import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { refreshSeconds, settingsDefinition } from "../shared/settings";
import { useLabels } from "./messages";
import { Skeleton } from "./ui-kit";

export function ColabSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(settingsDefinition);
  const { t } = useLabels();
  if (settings.status === "loading") return <View accessibilityLabel={t("loading")} style={{ gap: 8, padding: 12 }}><Skeleton theme={theme} width="40%" /><Skeleton theme={theme} height={44} /><Skeleton theme={theme} height={44} /></View>;
  if (settings.status !== "ready") {
    const invalid = settings.status === "invalid";
    return <SettingsCard><SettingsAction label={settings.error} actionLabel={t(invalid ? "reset" : "retry")} disabled={settings.saving}
      onPress={() => { void (invalid ? settings.reset() : settings.reload()); }} /></SettingsCard>;
  }
  const { values, revision, saving } = settings;
  return <View style={{ gap: 12 }}>
    <SettingsSection title={t("display")}>
      <SettingsCard>
        <SettingsSelect label={t("cadence")} value={values.refreshSeconds} disabled={saving}
          options={refreshSeconds.map(value => ({ value, label: t("seconds", { n: value }) }))}
          onValueChange={value => { void settings.save({ ...values, refreshSeconds: value }, revision); }} />
        <SettingsSwitch label={t("rateSetting")} value={values.showRate} disabled={saving}
          onValueChange={value => { void settings.save({ ...values, showRate: value }, revision); }} />
      </SettingsCard>
    </SettingsSection>
    {settings.saveError && <SettingsCard><SettingsAction label={settings.saveError} actionLabel={t("retry")} onPress={() => { void settings.reload(); }} /></SettingsCard>}
  </View>;
}
