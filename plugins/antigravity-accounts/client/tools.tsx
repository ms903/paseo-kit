import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginButtonContentProps, type PluginClientContext,
  type PluginHostProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { compactTool, tasks, toolCard, toolKind, type Step } from "../shared/tools";
import { messages } from "./messages";
import { EmptyState, font, kit, Meter, Notice, Skeleton, tabular } from "./ui-kit";
import { routingNote, routingNoteKind } from "../shared/routing";

type Theme = PluginHostProps["theme"];

function StepList({ entries, theme }: { entries: Step[]; theme: Theme }) {
  const k = kit(theme);
  const done = entries.filter(entry => entry.status === "done").length;
  return <View style={{ gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Meter theme={theme} value={entries.length ? done / entries.length : 0} tone="success" height={4} style={{ flex: 1 }} />
      <Text style={[font.caption, tabular, { color: k.c.muted }]}>{done}/{entries.length}</Text>
    </View>
    {entries.map((entry, index) => {
      const active = entry.status === "in_progress";
      const finished = entry.status === "done" || entry.status === "skipped";
      return <View key={index} style={{ flexDirection: "row", alignItems: "flex-start", gap: 9, paddingVertical: 2 }}>
        <View style={{ paddingTop: 1 }}>
          <Icon name={entry.status === "done" ? "CircleCheck" : entry.status === "skipped" ? "CircleMinus" : entry.status === "failed" ? "CircleX" : active ? "CircleDot" : "Circle"}
            size={15} color={entry.status === "done" ? theme.colors.statusSuccess : entry.status === "failed" ? theme.colors.statusDanger : active ? k.c.accent : k.c.faint} />
        </View>
        <Text style={[font.body, { flex: 1, color: finished ? k.c.muted : k.c.fg, fontWeight: active ? "600" : "400",
          textDecorationLine: entry.status === "done" ? "line-through" : "none" }]}>{entry.title}</Text>
      </View>;
    })}
  </View>;
}

function ToolCard({ theme, item }: PluginTimelineItemProps<z.infer<typeof toolCard>>) {
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);
  const { steps, name, detail } = item.data;
  const label = steps ? t("taskCount", { done: steps.filter((step) => step.status === "done").length,
    total: steps.length }) : t(name === "update_steps" ? "tasks" : name);
  return <View style={{ gap: 6 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded((value) => !value)}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 31 }}>
      <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted }}>{label}</Text>
    </Pressable>
    {expanded && (steps ? <StepList entries={steps} theme={theme} /> :
      <Text selectable style={{ color: theme.colors.foregroundMuted }}>{detail || item.data.status}</Text>)}
  </View>;
}

export function TaskPopover(props: PluginButtonContentProps & { report(done: number, total: number): void }) {
  if (props.context !== "agent") return null;
  return <TaskSnapshot {...props} />;
}

function TaskSnapshot({ theme, agentId, host, report }: PluginHostProps & { agentId: string; report(done: number, total: number): void }) {
  const { t } = useTranslation(messages);
  const read = useRpc(tasks);
  const result = useQuery({ queryKey: ["kit-agy-tasks", host.id, agentId], queryFn: () => read({ agentId }),
    staleTime: 1_000, refetchInterval: 4_000 });
  const entries = result.data?.steps;
  useEffect(() => {
    if (entries) report(entries.filter(({ status }) => status === "done").length, entries.length);
  }, [entries, report]);
  if (result.data?.steps.length) return <View style={{ padding: 12, minWidth: 260 }}><StepList entries={result.data.steps} theme={theme} /></View>;
  if (result.error) return <View style={{ padding: 10 }}><Notice theme={theme} tone="danger" body={result.error.message} /></View>;
  return result.isPending
    ? <View style={{ padding: 12, gap: 8, minWidth: 240 }}><Skeleton theme={theme} height={4} round /><Skeleton theme={theme} width="80%" /><Skeleton theme={theme} width="60%" /></View>
    : <EmptyState theme={theme} compact icon="ListChecks" title={t("noTasks")} />;
}

export function contributeTools(client: PluginClientContext) {
  const stop = [
    client.addTimelineTransformer({ id: "kit-agy-tools", query: { itemType: "tool_call" }, transform({ item }) {
      const tool = compactTool(item);
      if (tool) return { items: [{ type: "plugin", kind: toolKind, version: 1, data: tool }] };
    } }),
    client.addTimelineRenderer({ kind: toolKind, version: 1, schema: toolCard, Component: ToolCard }),
    client.addTimelineRenderer({ kind: routingNoteKind, version: 1, schema: routingNote, Component: ({ theme, item }) => {
      const { t } = useTranslation(messages);
      const data = item.data;
      const reasons = { quota: "routeQuota", auth: "routeAuth", transient: "routeTransient", "low-quota": "routeLow" } as const;
      return <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 4 }}>
        <Icon name="RefreshCw" size={13} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, flex: 1 }}>
          {data.action === "retry" ? t("retried", { attempt: data.attempt, account: data.from }) :
            t("routed", { from: data.from, to: data.to })} · {t(reasons[data.reason])}
        </Text>
      </View>;
    } }),
  ];
  return () => stop.forEach((off) => off());
}
