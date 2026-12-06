import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { Skeleton } from "./ui-kit";
import { useDownloadLabels } from "./messages";
import { downloadSettings } from "../shared/settings";

export function DownloadSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(downloadSettings);
  const { t } = useDownloadLabels();
  if (settings.status === "loading") return <View accessibilityLabel={t("loading")} style={{ gap: 8, padding: 12 }}><Skeleton theme={theme} width="40%" /><Skeleton theme={theme} height={44} /></View>;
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
