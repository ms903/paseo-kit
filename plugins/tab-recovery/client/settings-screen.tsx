import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { View } from "react-native";
import { historySettings, limits } from "../shared/settings";
import { useRecoveryText } from "./messages";
import { Notice, Skeleton } from "./ui-kit";

const options = limits.map((limit) => ({ value: limit, label: limit }));

export function HistorySettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(historySettings);
  const { t } = useRecoveryText();
  if (settings.status === "loading") return <View style={{ gap: 8, padding: 12 }}><Skeleton theme={theme} width="40%" /><Skeleton theme={theme} height={44} /></View>;
  if (settings.status !== "ready") {
    return (
      <SettingsCard>
        <SettingsAction
          label={settings.error}
          actionLabel={t(settings.status === "invalid" ? "reset" : "retry")}
          onPress={() => { void (settings.status === "invalid" ? settings.reset() : settings.reload()); }}
        />
      </SettingsCard>
    );
  }
  return (
    <SettingsSection title={t("heading")}>
      <View style={{ gap: 12 }}>
      <Notice theme={theme} icon="ArchiveRestore" body={t("description")} />
      <SettingsCard>
        <SettingsSelect
          label={t("limit")}
          options={options}
          value={settings.values.limit}
          disabled={settings.saving}
          error={settings.saveError}
          onValueChange={(limit) => { void settings.save({ limit }, settings.revision); }}
        />
      </SettingsCard>
      </View>
    </SettingsSection>
  );
}
