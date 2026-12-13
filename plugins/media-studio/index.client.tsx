import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CARD_KIND, CARD_MAX_FILES, CARD_VERSION, cardSchema, isPreviewToolName, parseToolInput, type CardData } from "./shared/cards";
import { AMBIGUOUS_VIDEO_EXTENSIONS, AUDIO_EXTENSIONS, PANEL_IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, isWindowsPath, joinPath } from "./shared/media";
import { settingsDefinition } from "./shared/settings";
import { MediaCard } from "./client/card";
import { MediaFilePanel } from "./client/file-panel";
import { messages } from "./client/i18n";
import { MediaPanel } from "./client/media-panel";
import { contributeMediaPills } from "./client/pill";
import { disposePlayback } from "./client/playback";
import { SettingsScreen } from "./client/settings-screen";
import { mediaPanelParamsSchema, setPluginClient } from "./client/state";
import { adoptUploads, handOverUploads, uploadFiles } from "./client/transfers";
import { isWeb, pickFiles } from "./client/web";

export default function contribute(client: PluginClientContext) {
  setPluginClient(client, (key, options) =>
    client.i18n ? client.i18n.t(messages, key as never, options as never) : key,
  );
  const lifetime = new AbortController();
  void adoptUploads(lifetime.signal);

  const cleanups: (() => void)[] = [];
  cleanups.push(client.addWorkspacePanel({
    id: "media",
    title: messages.message("panel.title"),
    icon: "Clapperboard",
    locations: ["workspace", "explorer"],
    params: mediaPanelParamsSchema,
    Component: MediaPanel,
  }));

  cleanups.push(client.addFilePanel({
    id: "player",
    title: messages.message("panel.filePanel"),
    icon: "Clapperboard",
    // Paseo matches by extension alone, so .ts and .mts stay with the code viewer; transport
    // streams still open from the media panel, which checks the bytes.
    files: {
      extensions: [...VIDEO_EXTENSIONS.filter((ext) => !AMBIGUOUS_VIDEO_EXTENSIONS.includes(ext)), ...AUDIO_EXTENSIONS, ...PANEL_IMAGE_EXTENSIONS],
    },
    Component: MediaFilePanel,
  }));

  // A preview_media tool call becomes a media card, already while the call runs.
  cleanups.push(client.addTimelineTransformer({
    id: "preview-media",
    query: { itemType: "tool_call" },
    transform({ item }) {
      if (!isPreviewToolName(item.name)) return undefined;
      const detail = item.detail as { type: string; input?: unknown };
      const input = parseToolInput(detail.input);
      if (!input) return undefined;
      const data: CardData = {
        source: "tool",
        title: input.title ?? null,
        note: input.note ?? null,
        cwd: null,
        paths: input.paths.slice(0, CARD_MAX_FILES),
        more: Math.max(0, input.paths.length - CARD_MAX_FILES),
        shown: Math.min(input.paths.length, CARD_MAX_FILES),
        state: item.status === "failed" ? "failed" : item.status === "running" ? "running" : "done",
        error: item.status === "failed" && item.error ? String((item.error as { message?: string }).message ?? item.error) : null,
      };
      return { items: [{ type: "plugin", kind: CARD_KIND, version: CARD_VERSION, data }] };
    },
  }));
  cleanups.push(client.addTimelineRenderer({ kind: CARD_KIND, version: CARD_VERSION, schema: cardSchema, Component: MediaCard }));

  cleanups.push(client.addSettingsScreen({ id: "settings", title: messages.message("settings.title"), icon: "Clapperboard", Component: SettingsScreen }));

  cleanups.push(client.addCommandCenterItem({
    id: "open-media",
    title: messages.message("commands.open"),
    icon: "Clapperboard",
    keywords: ["media", "video", "audio", "image", "preview", "player", "timeline", "footage", "bin", "视频", "音频", "素材"],
    context: "workspace",
    onSelect({ workspaceLayout }) {
      workspaceLayout.open({ panelId: "media" });
    },
  }));

  if (isWeb) {
    cleanups.push(client.addCommandCenterItem({
      id: "upload-media",
      title: messages.message("commands.upload"),
      icon: "Upload",
      keywords: ["upload", "footage", "import", "上传", "素材"],
      context: "workspace",
      async onSelect({ workspace, workspaceLayout, rpc }) {
        // The picker opens first, while the selection still counts as a user gesture.
        const picking = pickFiles();
        const stored = await rpc(settingsRpc(settingsDefinition.id).read, {}).catch(() => null);
        const parsed = stored?.status === "ready" ? settingsDefinition.schema.safeParse(stored.values) : null;
        const folder = parsed?.success ? parsed.data.uploadFolder : "uploads";
        const files = await picking;
        if (files.length === 0) return;
        workspaceLayout.open({ panelId: "media" });
        await uploadFiles(files, joinPath(workspace.directory, folder || "uploads"));
      },
    }));
  }

  cleanups.push(client.addSlashCommand({
    name: "media",
    description: messages.message("commands.slash"),
    argumentHint: messages.message("commands.slashHint"),
    context: "agent",
    onSubmit({ args, agent, workspaceLayout }) {
      const target = args.trim();
      if (!target) {
        workspaceLayout.open({ panelId: "media" });
        return;
      }
      const remote = /^[A-Za-z0-9][A-Za-z0-9._-]*:/.test(target);
      const absolute = target.startsWith("/") || target.startsWith("~") || remote || isWindowsPath(target);
      workspaceLayout.open({
        panelId: "media",
        params: { path: absolute ? target : joinPath(agent.cwd, target) },
      });
    },
  }));

  const stopPills = contributeMediaPills(client);

  return () => {
    lifetime.abort();
    stopPills();
    handOverUploads();
    disposePlayback();
    for (const stop of cleanups) stop();
    setPluginClient(null);
  };
}
