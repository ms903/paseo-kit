import { defineAttachmentSource } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ArtifactsPanel } from "./client/panel";
import { messages } from "./client/messages";
import { isAntigravity, searchArtifacts } from "./shared/artifacts";

export default function contribute(client: PluginClientContext) {
  const removePanel = client.addAgentPanel({ id: "artifacts", title: messages.message("title"), icon: "FileStack", Component: ArtifactsPanel });
  const removeCommand = client.addCommandCenterItem({
    id: "open-artifacts",
    title: messages.message("open"),
    icon: "FileStack",
    keywords: ["artifacts", "brain", "产物"],
    context: "agent",
    onSelect({ agent, workspaceLayout }) {
      if (!isAntigravity(agent.provider)) throw new Error(client.i18n.t(messages, "unavailable"));
      workspaceLayout.open(
        { panelId: "artifacts", params: { agentId: agent.id } },
        { placement: { type: "focused" } },
      );
    },
  });
  const removeAttachment = client.addAttachmentSource(defineAttachmentSource({
    id: "agy-artifacts",
    title: messages.message("title"),
    icon: "FileStack",
    search: searchArtifacts,
    pickerTitle: messages.message("title"),
    searchPlaceholder: messages.message("search"),
  }));
  return () => { removeAttachment(); removeCommand(); removePanel(); };
}
