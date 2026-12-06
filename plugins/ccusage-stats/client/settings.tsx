import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { CCUSAGE_SETTINGS, SPEED_WINDOWS } from "../shared/settings";
import { ModelPricingSettings } from "./model-pricing";
import { useSpeedMessages } from "./speed-messages";
import { kit, Skeleton } from "./ui-kit";

const windows = SPEED_WINDOWS.map((seconds) => String(seconds));
const bases = { first: "firstLatency", live: "liveBasis", decode: "decodeBasis", "whole-turn": "adjustedTurn" } as const;
const basisOrder = ["live", "decode", "whole-turn", "first"] as const;

export function UsageSettings({ theme, host, layout }: PluginSurfaceProps) {
  const { t } = useSpeedMessages();
  const settings = useSettings(CCUSAGE_SETTINGS);
  return (
    <View style={{ gap: 20 }}>
      {settings.status === "loading" ? (
        <View accessibilityLabel={t("settingsLoading")} style={{ gap: 8 }}><Skeleton theme={theme} width="40%" /><Skeleton theme={theme} height={44} /></View>
      ) : settings.status !== "ready" ? (
        <SettingsSection title={t("settings")}>
          <SettingsCard>
            <SettingsAction
              label={t("settingsUnavailable")}
              hint={settings.error}
              actionLabel={t("retry")}
              onPress={() => void settings.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      ) : (
        <SettingsSection title={t("settings")}>
          <SettingsCard>
            <SettingsSwitch
              testID="usage-show-output-speed"
              label={t("showSpeed")}
              value={settings.values.showSessionSpeed}
              disabled={settings.saving}
              onValueChange={(showSessionSpeed) => void settings.save({ ...settings.values, showSessionSpeed }, settings.revision)}
            />
            <SettingsSelect
              testID="usage-speed-pill-basis"
              label={t("speedPillBasis")}
              value={settings.values.speedPillBasis}
              options={basisOrder.map((value) => ({ value, label: t(bases[value]) }))}
              disabled={settings.saving || !settings.values.showSessionSpeed}
              onValueChange={(speedPillBasis) => void settings.save({ ...settings.values, speedPillBasis }, settings.revision)}
            />
            <SettingsSelect
              testID="usage-live-speed-window"
              label={t("speedWindow")}
              value={String(settings.values.speedWindowSeconds)}
              options={windows.map((value) => ({ value, label: t("seconds", { value }) }))}
              disabled={settings.saving || !settings.values.showSessionSpeed}
              onValueChange={(value) => {
                const speedWindowSeconds = SPEED_WINDOWS.find((seconds) => String(seconds) === value);
                if (speedWindowSeconds) void settings.save({ ...settings.values, speedWindowSeconds }, settings.revision);
              }}
            />
          </SettingsCard>
          {settings.saveError ? (
            <Text accessibilityLiveRegion="polite" style={{ color: kit(theme).tone("warning").fg }}>
              {t("settingsSaveFailed")} {settings.saveError}
            </Text>
          ) : null}
        </SettingsSection>
      )}
      <ModelPricingSettings theme={theme} hostId={host.id} compact={layout.compact} />
    </View>
  );
}
