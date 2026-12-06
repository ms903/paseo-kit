import type { PluginTheme } from "@getpaseo/plugin";
import { useComposers, useRpc, useTranslation, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, Select, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View, type PressableStateCallbackType } from "react-native";
import { listArtifacts, readArtifact, type Artifact } from "../../shared/artifacts";
import { messages } from "./messages";
import { Badge, Button, EmptyState, font, IconButton, kit, mono, Notice, Skeleton } from "../ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };
const fileIcons = { text: "FileText", image: "Image", file: "File" };

function artifactKey(item: Artifact) {
  return `${item.conversationId}/${item.path}`;
}

function bytesLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Action({ theme, label, icon, onPress, disabled }: {
  theme: PluginTheme;
  label: string;
  icon: string;
  onPress(): void;
  disabled?: boolean;
}) {
  return <Button theme={theme} size="sm" icon={icon} label={label} disabled={disabled} onPress={onPress} />;
}

function Preview({ theme, hostId, scope, item, rootConversationId }: {
  theme: PluginTheme;
  hostId: string;
  scope: { agentId: string; workspaceId: string };
  item: Artifact;
  rootConversationId: string;
}) {
  const { colors } = theme;
  const { t } = useTranslation(messages);
  const toast = useToast();
  const [composer] = useComposers({ agentId: scope.agentId });
  const read = useRpc(readArtifact);
  const result = useQuery({
    queryKey: ["antigravity-accounts", "artifacts", "preview", hostId, scope.workspaceId, scope.agentId,
      rootConversationId, item.ownerAgentId, artifactKey(item), item.modifiedAt, item.bytes],
    queryFn: () => read({ ...scope, rootConversationId, artifact: {
      ownerAgentId: item.ownerAgentId, conversationId: item.conversationId, path: item.path,
    } }),
    retry: false,
    gcTime: 0,
  });
  const data = result.isError ? undefined : result.data;
  const k = kit(theme);
  const slash = item.path.lastIndexOf("/");
  const copy = async (value: string, message: string) => {
    try {
      await copyText(value);
      toast.show(message);
    } catch {
      toast.show(t("copyError"));
    }
  };
  const insert = async () => {
    if (!data || !composer) return;
    const reference = t("reference", { path: JSON.stringify(data.absolutePath) });
    const errorMessage = t("insertError");
    try {
      composer.insertText(`\n${reference}\n`);
      await composer.focus();
    } catch {
      toast.show(errorMessage);
    }
  };
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <View style={{ width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center",
          backgroundColor: k.tone("accent").soft, borderWidth: 1, borderColor: k.tone("accent").line }}>
          <Icon name={fileIcons[item.kind]} size={16} color={k.tone("accent").fg} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text accessibilityRole="header" selectable numberOfLines={2} style={[font.title, { color: k.c.fg }]}>
            {item.path.slice(slash + 1)}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {slash > 0 ? <Text selectable numberOfLines={1} style={[mono(), { fontSize: 11, color: k.c.muted, flexShrink: 1 }]}>{item.path.slice(0, slash)}</Text> : null}
            <Badge theme={theme} size="xs" label={bytesLabel(item.bytes)} />
          </View>
        </View>
      </View>
      {result.isPending ? <View style={{ gap: 8 }}><Skeleton theme={theme} width="60%" /><Skeleton theme={theme} height={160} /></View> : null}
      {result.isError ? <Notice theme={theme} tone="danger" body={t("previewError")} /> : null}
      {data ? (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Action theme={theme} label={t("copy")} icon="Copy" onPress={() => void copy(data.absolutePath, t("copied"))} />
            {data.kind === "text" ? <Action theme={theme} label={t("copyContent")} icon="Clipboard"
              onPress={() => void copy(data.text, t("copiedContent"))} /> : null}
            {composer ? <Action theme={theme} label={t("insert")} icon="TextCursorInput" onPress={() => void insert()} /> : null}
          </View>
          {data.kind === "image" ? (
            <Image accessibilityLabel={item.path} source={{ uri: data.dataUri }} resizeMode="contain"
              style={{ height: 360, width: "100%", backgroundColor: k.c.well, borderRadius: 12, borderWidth: 1, borderColor: k.c.lineSoft }} />
          ) : null}
          {data.kind === "text" ? (
            <>
              {data.truncated ? <Notice theme={theme} tone="warning" body={t("previewLimit")} /> : null}
              {/\.(md|markdown)$/i.test(item.path) ? <Markdown>{data.text}</Markdown> :
                <Text selectable style={[mono(), { padding: 12, backgroundColor: k.c.well, color: k.c.fg, borderWidth: 1, borderColor: k.c.lineSoft,
                  borderRadius: 10, fontSize: 12, lineHeight: 19 }]}>{data.text}</Text>}
            </>
          ) : null}
          {data.kind === "tooLarge" ? <Notice theme={theme} icon="ImageOff" body={t("imageLimit")} /> : null}
          {data.kind === "file" ? <Notice theme={theme} icon="File" body={t("otherFile")} /> : null}
        </>
      ) : null}
    </ScrollView>
  );
}

export function ArtifactsPanel(props: PluginAgentPanelProps) {
  return <Panel key={JSON.stringify([props.host.id, props.workspaceId, props.params.agentId])} {...props} />;
}

function Panel({ theme, host, workspaceId, params }: PluginAgentPanelProps) {
  const { colors } = theme;
  const { t } = useTranslation(messages);
  const [width, setWidth] = useState(0);
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("");
  const [selected, select] = useState<string | null>(null);
  const list = useRpc(listArtifacts);
  const scope = { workspaceId, agentId: params.agentId };
  const query = useQuery({
    queryKey: ["antigravity-accounts", "artifacts", "list", host.id, workspaceId, params.agentId],
    queryFn: () => list(scope), retry: false, gcTime: 0,
  });
  const data = query.isError ? undefined : query.data;
  const ready = data?.status === "ready" ? data : undefined;
  const items = ready?.items ?? [];
  const match = search.trim().toLowerCase();
  const ownerLabel = (artifact: Artifact) => artifact.conversationId === ready?.conversationId ? t("main") :
    artifact.ownerTitle ?? t("child");
  const owners = new Map(items.map((artifact) => [artifact.conversationId, ownerLabel(artifact)]));
  const ownerFilter = owners.has(owner) ? owner : "";
  const visible = items.filter((item) => (!ownerFilter || item.conversationId === ownerFilter) &&
    (item.path + " " + ownerLabel(item)).toLowerCase().includes(match));
  const item = visible.find((item) => artifactKey(item) === selected);
  const split = width >= 680;
  const k = kit(theme);
  const caption = { fontSize: 12, color: k.c.muted };
  const message = query.isError ? "listError" : data && data.status !== "ready" ? data.status
    : items.length === 0 ? "empty" : visible.length === 0 ? "noMatch" : null;
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={{ flex: 1, flexDirection: split ? "row" : "column", backgroundColor: colors.surface0 }}>
      {split || !item ? (
        <View style={{ flex: split ? undefined : 1, width: split ? 285 : undefined, minHeight: 0,
          borderRightWidth: split ? 1 : 0, borderColor: kit(theme).c.lineSoft }}>
          <View style={{ padding: 12, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text accessibilityRole="header" style={[font.title, { color: k.c.fg }]}>{t("back")}</Text>
              {items.length ? <Badge theme={theme} size="xs" label={visible.length === items.length ? String(items.length) : `${visible.length} / ${items.length}`} /> : null}
              <View style={{ flex: 1 }} />
              <IconButton theme={theme} icon="RefreshCw" label={t("refresh")} busy={query.isFetching} onPress={() => void query.refetch()} size={36} />
            </View>
            {owners.size > 1 ? (
              <View style={{ alignSelf: "flex-start", maxWidth: "100%" }}>
                <Select
                  title={t("owner")}
                  icon="Bot"
                  value={ownerFilter}
                  options={[
                    { value: "", label: t("allOwners") },
                    ...[...owners].map(([value, label]) => ({ value, label })),
                  ]}
                  onValueChange={({ value }) => {
                    setOwner(value);
                    select(null);
                  }}
                />
              </View>
            ) : null}
            {items.length > 1 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: k.c.lineSoft, borderRadius: 8,
                backgroundColor: k.c.well, paddingHorizontal: 10 }}>
                <Icon name="Search" size={14} color={k.c.muted} />
                <TextInput accessibilityLabel={t("search")} placeholder={t("search")} placeholderTextColor={k.c.faint}
                  value={search} onChangeText={setSearch} autoCapitalize="none" autoCorrect={false} maxLength={160}
                  style={{ flex: 1, minWidth: 0, minHeight: 36, fontSize: 14, color: k.c.fg }} />
              </View>
            ) : null}
            {ready?.limited ? <Notice theme={theme} tone="warning" body={t("limited")} /> : null}
            {query.isPending ? <View style={{ gap: 6 }}>{[0, 1, 2].map(i => <Skeleton key={i} theme={theme} height={44} />)}</View> : null}
            {!query.isPending && message ? <EmptyState theme={theme} compact icon={message === "noMatch" ? "SearchX" : message === "listError" ? "CircleAlert" : "Files"}
              title={t(message)} /> : null}
          </View>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12, gap: 2 }}>
            {visible.map((artifact) => {
              const key = artifactKey(artifact);
              const active = key === selected;
              const ownerName = ownerLabel(artifact);
              const slash = artifact.path.lastIndexOf("/");
              const name = artifact.path.slice(slash + 1);
              const folder = slash >= 0 ? artifact.path.slice(0, slash) : "";
              return (
                <Pressable key={key} accessibilityRole="button" accessibilityLabel={`${artifact.path}, ${ownerName}`}
                  accessibilityState={{ selected: active }} onPress={() => select(key)}
                  style={({ hovered, pressed }: HoverState) => ({
                    paddingHorizontal: 10, paddingVertical: 8, minHeight: 52, flexDirection: "row", gap: 10, alignItems: "center", borderRadius: 8,
                    backgroundColor: active ? k.c.overlay : pressed ? k.c.press : hovered ? k.c.hover : undefined,
                  })}>
                  {active && <View style={{ position: "absolute", left: 0, width: 2, height: 24, borderRadius: 1, backgroundColor: k.c.accent }} />}
                  <View style={{ width: 30, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center",
                    backgroundColor: active ? k.tone("accent").soft : k.c.well, borderWidth: 1, borderColor: active ? k.tone("accent").line : k.c.lineSoft }}>
                    <Icon name={fileIcons[artifact.kind]} size={15} color={active ? k.tone("accent").fg : k.c.muted} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text numberOfLines={2} style={{ fontSize: 13, fontWeight: active ? "600" : "500", color: k.c.fg }}>{name}</Text>
                    <Text numberOfLines={1} style={caption}>{[folder, ownerName].filter(Boolean).join(" · ")}</Text>
                  </View>
                  <Text style={[caption, { fontVariant: ["tabular-nums"] }]}>{bytesLabel(artifact.bytes)}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}
      {item && ready ? (
        <View style={{ flex: 1, minWidth: 0 }}>
          {!split ? <View style={{ paddingHorizontal: 12, paddingTop: 10 }}>
            <Action theme={theme} label={t("back")} icon="ChevronLeft" onPress={() => select(null)} />
          </View> : null}
          <Preview theme={theme} hostId={host.id} scope={scope} item={item} rootConversationId={ready.conversationId} />
        </View>
      ) : split ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <EmptyState theme={theme} icon="MousePointerClick" title={t("select")} />
        </View>
      ) : null}
    </View>
  );
}
