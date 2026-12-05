import type { PluginTheme } from "@getpaseo/plugin";
import { useWorkspace, type PluginClientContext, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { copyText, FlatList, Icon, useToast } from "@getpaseo/plugin/client/react-native";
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
    const muted = theme.colors.foregroundMuted;
    return (
      <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding, paddingBottom: 8 }}>
          <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 17, fontWeight: "600" }} accessibilityRole="header">{t("downloads")}</Text>
          {historyCount > 0 ? (
            <Pressable
              accessibilityRole="button"
              onPress={clearFinishedRecords}
              testID="downloads-clear-history" style={{ minHeight: layout.compact ? 44 : 32, justifyContent: "center", paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{t("clear")}</Text>
            </Pressable>
          ) : null}
        </View>
        {records.length === 0 ? (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 10, padding: 32 }}>
            <Icon name="Download" size={24} color={muted} />
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500", textAlign: "center" }}>{t("empty")}</Text>
            <Text style={{ color: muted, fontSize: 12, textAlign: "center", maxWidth: 360 }}>
              {t(isWeb ? "desktopHint" : "nativeHint")}
            </Text>
          </View>
        ) : (
          <FlatList
            data={ordered}
            keyExtractor={(record) => record.id}
            contentContainerStyle={{ paddingHorizontal: 6, paddingBottom: 24 }}
            renderItem={({ item, index }) => {
              const section = index === 0 && activeCount ? "active" : index === activeCount ? "history" : null;
              return <View>
                {section && <Text accessibilityRole="header" testID={`downloads-${section}`}
                  style={{ marginHorizontal: 8, marginTop: 8, marginBottom: 3, color: muted, fontSize: 12, fontWeight: "600" }}>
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
  const muted = theme.colors.foregroundMuted;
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
      style={{ flexDirection: "row", alignItems: "center", gap: compact ? 3 : 8, minHeight: 56, paddingHorizontal: compact ? 4 : 10, paddingVertical: 7 }}
    >
      {!compact && <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: theme.colors.surface2,
        alignItems: "center", justifyContent: "center", marginRight: 4 }}>
        {record.status === "downloading" ? <ActivityIndicator size="small" color={theme.colors.accent} /> :
          <Icon name={record.status === "failed" ? "CircleAlert" : record.status === "canceled" ? "CircleMinus" : "FileCheck"}
            size={17} color={record.status === "failed" ? theme.colors.statusDanger :
              record.status === "canceled" ? muted : theme.colors.statusSuccess} />}
      </View>}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {record.name}
        </Text>
        <Text numberOfLines={1} style={{ color: muted, fontSize: 11 }}>
          {[directory, workspaceName].filter(Boolean).join(" · ")}
        </Text>
        <Text
          numberOfLines={2}
          selectable
          style={{ color: record.status === "failed" ? theme.colors.statusDanger : muted, fontSize: 11 }}
        >
          {status}
        </Text>
        {record.status === "downloading" && record.total > 0 && <View accessible accessibilityRole="progressbar" accessibilityLabel={record.name}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(progress)}
          accessibilityValue={{ min: 0, max: 100, now: Math.floor(progress) }}
          style={{ height: 3, borderRadius: 2, backgroundColor: theme.colors.surface2, overflow: "hidden", marginTop: 3 }}>
          <View style={{ height: 3, width: `${progress}%`, backgroundColor: theme.colors.accent }} />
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
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={(state) => ({
        width: 44, minHeight: 44, alignItems: "center", justifyContent: "center",
        borderRadius: 6,
        backgroundColor: (state as { hovered?: boolean }).hovered || state.pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={16} color={theme.colors.foregroundMuted} />
    </Pressable>
  );
}
