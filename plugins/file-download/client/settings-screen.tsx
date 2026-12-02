import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { useDownloadLabels } from "./messages";
import { downloadSettings } from "../shared/settings";

export function DownloadSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(downloadSettings);
  const { t } = useDownloadLabels();
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>{t("loading")}</Text>;
  if (settings.status !== "ready") {
    return <SettingsCard><SettingsAction label={settings.error} actionLabel={t("retrySettings")}
      onPress={() => { void settings.reload(); }} /></SettingsCard>;
  }
  return (
    <SettingsSection title={t("settings")}>
      <SettingsCard>
        <SettingsSwitch label={t("shortcut")} hint={t("shortcutHint")}
          value={settings.values.saveShortcut} disabled={settings.saving} error={settings.saveError}
          onValueChange={(saveShortcut) => { void settings.save({ saveShortcut }, settings.revision); }} />
      </SettingsCard>
    </SettingsSection>
  );
}
