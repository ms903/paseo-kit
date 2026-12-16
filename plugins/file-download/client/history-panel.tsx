import type { PluginTheme } from "@getpaseo/plugin";
import { useWorkspace, type PluginClientContext, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { copyText, FlatList, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import {
  clearFinishedRecords,
  cancelDownload,
  downloadFile,
  removeRecord,
  useDownloadRecords,
  type DownloadRecord,
} from "./downloads";
import { formatAgo, formatBytes, formatPercent } from "./format";
import { isWeb } from "./web";
import { localizeDownloadError, useDownloadLabels } from "./messages";
import { Badge, Button, Divider, EmptyState, font, IconButton, kit, tabular } from "./ui-kit";

type Rpc = PluginClientContext["rpc"];

/** The downloads started in this window, newest first. Opened from the Command Center only. */
export function createHistoryPanel(rpc: Rpc) {
  return function HistoryPanel({ theme, layout }: PluginWorkspacePanelProps) {
    const records = useDownloadRecords();
    const { t } = useDownloadLabels();
    const { ordered, activeCount } = useMemo(() => {
      const active = records.filter(record => record.status === "downloading");
      const history = records.filter(record => record.status !== "downloading");
      return { ordered: [...active, ...history], activeCount: active.length };
    }, [records]);
    const historyCount = records.length - activeCount;
    const padding = layout.compact ? 12 : 16;
    const k = kit(theme);
    return (
      <View style={{ flex: 1, backgroundColor: k.c.bg }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding, paddingBottom: 12 }}>
          <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center",
            backgroundColor: k.tone("accent").soft, borderWidth: 1, borderColor: k.tone("accent").line }}>
            <Icon name="Download" size={15} color={k.tone("accent").fg} />
          </View>
          <Text style={[font.title, { flex: 1, color: k.c.fg }]} accessibilityRole="header">{t("downloads")}</Text>
          {activeCount > 0 ? <Badge theme={theme} size="sm" tone="accent" dot label={String(activeCount)} /> : null}
          {historyCount > 0 ? (
            <Button theme={theme} size="sm" variant="ghost" icon="ListX" testID="downloads-clear-history" label={t("clear")} onPress={clearFinishedRecords} />
          ) : null}
        </View>
        {records.length > 0 ? <Divider theme={theme} inset={padding} /> : null}
        {records.length === 0 ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <EmptyState theme={theme} icon="Download" title={t("empty")} body={t(isWeb ? "desktopHint" : "nativeHint")} />
          </View>
        ) : (
          <FlatList
            data={ordered}
            keyExtractor={(record) => record.id}
            contentContainerStyle={{ paddingHorizontal: padding, paddingTop: 6, paddingBottom: 24, gap: 8 }}
            renderItem={({ item, index }) => {
              const section = index === 0 && activeCount ? "active" : index === activeCount ? "history" : null;
              return <View>
                {section && <Text accessibilityRole="header" testID={`downloads-${section}`}
                  style={[font.micro, tabular, { marginHorizontal: 2, marginTop: index === 0 ? 6 : 14, marginBottom: 8, color: k.c.muted }]}>
                  {t(section)} · {section === "active" ? activeCount : historyCount}
                </Text>}
                <RecordRow theme={theme} compact={layout.compact} record={item} rpc={rpc} />
              </View>;
            }}
          />
        )}
      </View>
    );
  };
}

function RecordRow({
  theme,
  compact,
  record,
  rpc,
}: {
  theme: PluginTheme;
  compact: boolean;
  record: DownloadRecord;
  rpc: Rpc;
}) {
  const toast = useToast();
  const { t, locale } = useDownloadLabels();
  const workspaceName = useWorkspace(record.workspaceId, (workspace) => ({ name: workspace.title ?? workspace.name }))?.name;
  const k = kit(theme);
  const muted = k.c.muted;
  const tone = record.status === "failed" ? "danger" : record.status === "canceled" ? "neutral" : record.status === "downloading" ? "accent" : "success";
  const separator = Math.max(record.path.lastIndexOf("/"), record.path.lastIndexOf("\\"));
  const directory = separator < 0 ? "" : record.path.slice(0, separator) || record.path[0];
  const progress = record.total > 0 ? Math.min(100, 100 * record.received / record.total) : 0;
  const status =
    record.status === "downloading"
      ? record.total > 0
        ? `${formatBytes(record.received)} / ${formatBytes(record.total)} · ${formatPercent(record.received, record.total)}`
        : t("preparing")
      : record.status === "failed"
        ? [t("failed"), localizeDownloadError(record.error, t)].filter(Boolean).join(" · ")
        : record.status === "canceled" ? t("canceled") : [t("done"), formatBytes(record.total), record.completedAt != null && formatAgo(record.completedAt, Date.now(), locale)].filter(Boolean).join(" · ");
  return (
    <View
      style={{ flexDirection: "row", alignItems: "center", gap: compact ? 8 : 12, minHeight: 62, paddingHorizontal: compact ? 10 : 14, paddingVertical: 11,
        borderRadius: 12, borderWidth: 1, borderColor: record.status === "failed" ? k.tone("danger").line : k.c.lineSoft, backgroundColor: k.c.raised }}
    >
      {!compact && <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: k.tone(tone).soft,
        alignItems: "center", justifyContent: "center" }}>
        {record.status === "downloading" ? <ActivityIndicator size="small" color={k.c.accent} /> :
          <Icon name={record.status === "failed" ? "CircleAlert" : record.status === "canceled" ? "CircleMinus" : "FileCheck"}
            size={16} color={tone === "neutral" ? muted : k.tone(tone).fg} />}
      </View>}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: k.c.fg, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>
          {record.name}
        </Text>
        <Text numberOfLines={1} style={{ color: muted, fontSize: 11 }}>
          {[directory, workspaceName].filter(Boolean).join(" · ")}
        </Text>
        <Text
          numberOfLines={2}
          selectable
          style={[tabular, { color: record.status === "failed" ? k.tone("danger").fg : muted, fontSize: 11 }]}
        >
          {status}
        </Text>
        {record.status === "downloading" && record.total > 0 && <View accessible accessibilityRole="progressbar" accessibilityLabel={record.name}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress)}
          accessibilityValue={{ min: 0, max: 100, now: Math.floor(progress) }}
          style={{ height: 4, borderRadius: 2, backgroundColor: k.c.track, overflow: "hidden", marginTop: 4 }}>
          <View style={{ height: 4, borderRadius: 2, width: `${progress}%`, backgroundColor: k.c.accent }} />
        </View>}
      </View>
      {record.status !== "downloading" && <RowButton
        theme={theme}
        icon="RotateCcw"
        label={t("retry") + " · " + record.name}
        onPress={() => void downloadFile(rpc, record.workspaceId, record.path)}
      />}
      <RowButton
        theme={theme}
        icon="Copy"
        label={t("copy") + " · " + record.name}
        onPress={() => {
          copyText(record.path).then(
            () => toast.show(t("copied"), { variant: "success" }),
            () => toast.error(t("copyFailed")),
          );
        }}
      />
      <RowButton
        theme={theme}
        icon="X"
        label={t(record.status === "downloading" ? "cancel" : "remove") + " · " + record.name}
        onPress={() => record.status === "downloading" ? cancelDownload(record.id) : removeRecord(record.id)}
      />
    </View>
  );
}

function RowButton({
  theme,
  icon,
  label,
  onPress,
}: {
  theme: PluginTheme;
  icon: string;
  label: string;
  onPress(): void;
}) {
  return <IconButton theme={theme} icon={icon} label={label} onPress={onPress} size={36} />;
}
