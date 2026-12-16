import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import type { ReportResponse, ScanProgress } from "../shared/usage";
import { USAGE_REPORT_KEY, useReadUsage } from "./data";
import { formatScanProgress } from "./format";
import { useUsageMessages } from "./messages";
import { font, kit, motion } from "./ui-kit";

export function UsageRefreshStatus({ theme, progress, surface = "raised" }: {
  theme: PluginTheme;
  progress?: ScanProgress;
  surface?: "raised" | "inset";
}) {
  const { t, locale } = useUsageMessages();
  const k = kit(theme);
  const inset = surface === "inset";
  return (
    <View style={{
      alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 6,
      paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, borderWidth: inset ? 0 : 1,
      borderColor: inset ? "transparent" : k.c.lineSoft, backgroundColor: inset ? k.c.inset : k.c.raised,
    }}>
      <Icon name="Hourglass" size={12} color={k.c.muted} />
      <Text style={[font.caption, { flexShrink: 1, color: k.c.fg }]}>
        {progress ? formatScanProgress(progress, locale) : t("readingUsageLogs")}
      </Text>
    </View>
  );
}

export function RefreshUsageButton({ theme, hostId, refreshing, compact = false, iconOnly = false, onRefresh }: {
  theme: PluginTheme;
  hostId: string;
  refreshing: boolean;
  compact?: boolean;
  iconOnly?: boolean;
  onRefresh?: () => void;
}) {
  const { t } = useUsageMessages();
  const read = useReadUsage(hostId);
  const client = useQueryClient();
  const toast = useToast();
  const k = kit(theme);
  const mutationKey = [...USAGE_REPORT_KEY, hostId, "refresh"];
  const request = useMutation({
    mutationKey,
    mutationFn: (target: { hostId: string; read: typeof read }) => target.read(true),
    retry: false,
    onSuccess: async (report, target) => {
      const queryKey = [...USAGE_REPORT_KEY, target.hostId];
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData<ReportResponse>(queryKey, (current) => {
        if (current && !("status" in current) && ("status" in report || current.generatedAt > report.generatedAt)) return current;
        return report;
      });
    },
    onError: () => toast.error(t("refreshErrorToast")),
  });
  const requesting = useIsMutating({ mutationKey, exact: true }) > 0;
  const busy = refreshing || requesting;
  return (
    <Pressable
      testID="ccusage-refresh-button"
      accessibilityRole="button"
      accessibilityLabel={t("refreshUsage")}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      onPress={() => (onRefresh ? onRefresh() : request.mutate({ hostId, read }))}
      style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: compact ? 5 : 6,
        minHeight: compact ? 26 : 36,
        height: compact ? undefined : 36,
        paddingHorizontal: compact ? 5 : 12,
        borderWidth: compact ? 0 : 1,
        borderRadius: compact ? 7 : 9,
        borderColor: k.c.line,
        opacity: busy ? 0.65 : 1,
        backgroundColor: compact
          ? (!busy && (pressed || hovered) ? k.c.hover : "transparent")
          : (!busy && pressed ? k.c.press : !busy && hovered ? k.c.hover : k.c.raised),
      }, motion()]}
    >
      <Icon name="RefreshCw" size={compact ? 12 : 14} color={compact ? k.c.muted : k.c.fg} />
      {!iconOnly ? (
        <Text numberOfLines={1} style={compact ? { fontSize: 12, color: k.c.fg } : [font.small, { fontWeight: "600", color: k.c.fg }]}>
          {busy ? t("refreshing") : compact ? t("refreshShort") : t("refreshUsage")}
        </Text>
      ) : null}
    </Pressable>
  );
}
