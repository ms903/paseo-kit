import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { Skeleton } from "./ui-kit";
import { footerMetrics, refreshSeconds, settingsDefinition } from "../shared/settings";

import { useLabels } from "./messages";

export function MonitorSettingsScreen({ theme }: PluginSurfaceProps) {
  const { t } = useLabels();
  const settings = useSettings(settingsDefinition);
  if (settings.status === "loading") return <View accessibilityLabel={t("loading")} style={{ gap: 8, padding: 12 }}><Skeleton theme={theme} width="40%" /><Skeleton theme={theme} height={44} /><Skeleton theme={theme} height={44} /></View>;
  if (settings.status !== "ready") {
    const invalid = settings.status === "invalid";
    return (
      <SettingsCard>
        <SettingsAction label={settings.saveError ?? settings.error}
          actionLabel={t(invalid ? "reset" : "retry")} disabled={settings.saving}
          onPress={() => { void (invalid ? settings.reset() : settings.reload()); }} />
      </SettingsCard>
    );
  }
  const { values, revision, saving } = settings;
  return (
    <View style={{ gap: 20 }}>
      <SettingsSection title={t("footer")}>
        <SettingsCard>
          {footerMetrics.map(key => (
            <SettingsSwitch key={key} label={t(key)} value={values[key]} disabled={saving}
              onValueChange={value => { void settings.save({ ...values, [key]: value }, revision); }} />
          ))}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("readings")}>
        <SettingsCard>
          <SettingsSelect label={t("interval")} hint={t("hint")}
            value={values.refreshSeconds} disabled={saving}
            options={refreshSeconds.map(value => ({ value, label: t("seconds", { value }) }))}
            onValueChange={value => { void settings.save({ ...values, refreshSeconds: value }, revision); }} />
        </SettingsCard>
      </SettingsSection>
      {settings.saveError && (
        <SettingsAction label={settings.saveError} actionLabel={t("reload")} onPress={() => { void settings.reload(); }} />
      )}
    </View>
  );
}
