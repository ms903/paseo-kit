import { defineTranslations, useRpc, useSettings, useTranslation, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { historySettings, limits, recoveryOwner } from "../../shared/recovery/settings";

export const recoveryText = defineTranslations({ resources: {
  en: {
    search: "Search by title, provider or model",
    clear: "Clear search",
    matches: "{{n}} of {{total}} sessions",
    noMatch: "No matching sessions.",
    description: "Reopen a closed agent with its conversation history.",
    empty: "No closed sessions in this workspace.",
    restored: "Session restored. Open it from the sidebar.",
    untitled: "Untitled agent",
    open: "Reopen",
    openAgent: "Reopen {{name}}",
    closedAt: "Closed {{time}}",
    heading: "Closed sessions",
    reopen: "Reopen a closed agent",
    enabled: "Show closed sessions",
    limit: "Maximum sessions",
    hint: "While Tab Recovery is enabled it owns this entry. Turn it off after upgrading to use the integrated panel.",
    legacyTitle: "Currently handled by Tab Recovery",
    legacyNotice: "The legacy Tab Recovery (tab-recovery) plugin is enabled on this host and currently provides the workspace history panel. Disable Tab Recovery in Settings → Plugins for the settings below to take effect.",
    loading: "Loading…",
    retry: "Retry",
    reset: "Reset",
  },
  "zh-CN": {
    search: "搜索会话名称、服务商或模型",
    clear: "清除搜索",
    matches: "匹配 {{n}} 个，共 {{total}} 个会话",
    noMatch: "没有匹配的会话。",
    description: "重新打开会话即可继续查看完整对话记录。",
    empty: "当前工作区没有已关闭的会话。",
    restored: "已恢复，可从侧栏打开会话。",
    untitled: "未命名 Agent",
    open: "重新打开",
    openAgent: "重新打开 {{name}}",
    closedAt: "关闭于 {{time}}",
    heading: "已关闭的会话",
    reopen: "重新打开已关闭的会话",
    enabled: "显示会话恢复入口",
    limit: "最多显示会话数",
    hint: "旧版「标签恢复」启用时由它提供入口。升级后停用旧插件即可切换到集成面板。",
    legacyTitle: "当前已由旧版「标签恢复」插件接管",
    legacyNotice: "检测到旧版 Tab Recovery（tab-recovery）插件处于启用状态，当前工作区历史面板由旧插件提供。在「设置 → 插件」中停用旧插件后，本页设置即刻生效。",
    loading: "正在读取…",
    retry: "重试",
    reset: "重置",
  },
} });

export function HistorySettingsScreen({ theme, host }: PluginSurfaceProps) {
  const s = useSettings(historySettings);
  const { t } = useTranslation(recoveryText);
  const checkOwner = useRpc(recoveryOwner);
  const owner = useQuery({
    queryKey: ["heartbeat-status", "recovery-owner", host.id],
    queryFn: () => checkOwner({}),
    staleTime: 0,
    refetchInterval: 5_000,
  });

  if (s.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>{t("loading")}</Text>;
  if (s.status !== "ready") {
    return (
      <SettingsCard>
        <SettingsAction
          label={s.error}
          actionLabel={t(s.status === "invalid" ? "reset" : "retry")}
          onPress={() => { void (s.status === "invalid" ? s.reset() : s.reload()); }}
        />
      </SettingsCard>
    );
  }

  const legacyActive = owner.data?.legacy === true;
  return (
    <SettingsSection title={t("heading")}>
      <View style={{ gap: 12 }}>
        {legacyActive ? (
          <View
            accessibilityRole="summary"
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 10,
              padding: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
            }}
          >
            <Icon name="Info" size={16} color={theme.colors.statusWarning} />
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                {t("legacyTitle")}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {t("legacyNotice")}
              </Text>
            </View>
          </View>
        ) : null}
        <SettingsCard>
          <SettingsSwitch
            label={t("enabled")}
            hint={legacyActive ? t("hint") : t("description")}
            value={s.values.enabled}
            disabled={s.saving}
            onValueChange={(enabled) => { void s.save({ ...s.values, enabled }, s.revision); }}
          />
          <SettingsSelect
            label={t("limit")}
            options={limits.map((value) => ({ value, label: value }))}
            value={s.values.limit}
            disabled={s.saving}
            error={s.saveError}
            onValueChange={(limit) => { void s.save({ ...s.values, limit }, s.revision); }}
          />
        </SettingsCard>
      </View>
    </SettingsSection>
  );
}
