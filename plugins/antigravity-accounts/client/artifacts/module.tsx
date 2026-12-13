import { defineAttachmentSource, type RpcOutput } from "@getpaseo/plugin";
import { useSettings, useTranslation, type PluginClientContext, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text } from "react-native";
import { artifactOwner, artifactSettings } from "../../shared/artifact-settings";
import { isAntigravity, searchArtifacts } from "../../shared/artifacts";
import { ArtifactsPanel } from "./panel";
import { messages } from "./messages";

function ArtifactSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(artifactSettings);
  const { t } = useTranslation(messages);
  if (settings.status === "loading") return <Text style={{ color: theme.colors.foregroundMuted }}>{t("loading")}</Text>;
  if (settings.status !== "ready") return <SettingsCard><SettingsAction label={settings.error}
    actionLabel={t(settings.status === "invalid" ? "reset" : "reload")}
    onPress={() => { void (settings.status === "invalid" ? settings.reset() : settings.reload()); }} /></SettingsCard>;
  return <SettingsCard><SettingsSwitch label={t("enabled")} hint={t("migration")} value={settings.values.enabled}
    error={settings.saveError} disabled={settings.saving} onValueChange={enabled => { void settings.save({ enabled }, settings.revision); }} /></SettingsCard>;
}

export function contributeArtifacts(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({ id: "artifacts", title: messages.message("title"), icon: "FileStack", Component: ArtifactSettings });
  let mode: RpcOutput<typeof artifactOwner> | undefined;
  let removePanel: (() => void) | undefined;
  let removeCommand: (() => void) | undefined;
  let removeSource: (() => void) | undefined;
  let revision = 0;
  let active = true;
  function mountPanel() {
    if (!active || removePanel) return;
    removePanel = client.addAgentPanel({ id: "artifacts", title: messages.message("title"), icon: "FileStack", Component: ArtifactsPanel });
  }
  async function refresh() {
    const generation = ++revision;
    let next: NonNullable<typeof mode>;
    try { next = await client.rpc(artifactOwner, {}); } catch { return; }
    if (!active || generation !== revision || next === mode) return;
    mode = next;
    removeCommand?.(); removeCommand = undefined;
    removeSource?.(); removeSource = undefined;
    if (next !== "workbench") { removePanel?.(); removePanel = undefined; }
    if (next === "off") return;
    if (next === "workbench") {
      mountPanel();
      removeSource = client.addAttachmentSource(defineAttachmentSource({
        id: "agy-artifacts", title: messages.message("title"), icon: "FileStack", search: searchArtifacts,
        pickerTitle: messages.message("title"), searchPlaceholder: messages.message("search"),
      }));
    }
    removeCommand = client.addCommandCenterItem({ id: next === "legacy" ? "adopt-artifacts" : "open-artifacts",
      title: messages.message(next === "legacy" ? "handoff" : "open"), icon: "FileStack",
      keywords: ["artifacts", "brain", "产物", "接续"], context: "agent",
      onSelect({ agent, workspaceLayout }) {
        if (!isAntigravity(agent.provider)) throw new Error(client.i18n.t(messages, "unavailable"));
        mountPanel();
        workspaceLayout.open(
          { panelId: "artifacts", params: { agentId: agent.id } },
          { placement: { type: "focused" } },
        );
      },
    });
  }
  const feed = client.paseo.observeEvents(["status.plugin_catalog_changed", "status.plugin_settings_changed"]);
  const off = feed.subscribe({ snapshot: refresh, update: refresh });
  const timer = setInterval(refresh, 30_000);
  void refresh();
  return () => {
    active = false;
    clearInterval(timer); off(); void feed.release().catch(() => {});
    removeSource?.(); removeCommand?.(); removePanel?.(); removeSettings();
  };
}
