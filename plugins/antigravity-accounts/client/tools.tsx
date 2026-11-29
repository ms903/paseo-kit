import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginButtonContentProps, type PluginClientContext,
  type PluginHostProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { compactTool, questionCard, questionKind, questionOf, questionReply, questionReplyKind, questionReplyPrefix,
  tasks, toolCard, toolKind, type Step } from "../shared/tools";
import { messages } from "./messages";
import { routingNote, routingNoteKind } from "../shared/routing";
import { QuestionCard, QuestionReply } from "./questions";

type Theme = PluginHostProps["theme"];

function StepList({ entries, theme }: { entries: Step[]; theme: Theme }) {
  return <View style={{ gap: 6 }}>{entries.map((entry, index) => <View key={index} style={{ flexDirection: "row", gap: 8 }}>
    <Icon name={entry.status === "done" ? "CheckCircle2" : entry.status === "failed" ? "CircleAlert" : "Circle"}
      size={15} color={entry.status === "done" ? theme.colors.statusSuccess : theme.colors.foregroundMuted} />
    <Text style={{ flex: 1, color: theme.colors.foreground }}>{entry.title}</Text>
  </View>)}</View>;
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
  if (result.data?.steps.length) return <StepList entries={result.data.steps} theme={theme} />;
  return <Text style={{ color: theme.colors.foregroundMuted, padding: 8 }}>
    {result.error?.message ?? (result.isPending ? t("loading") : t("noTasks"))}
  </Text>;
}

export function contributeTools(client: PluginClientContext) {
  const echoes = new Set<string>();
  const clean = (text: string) => text.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join("\n");
  const stop = [
    client.addTimelineTransformer({ id: "kit-agy-tools", query: { itemType: "tool_call" }, transform({ item }) {
      const data = questionOf(item);
      if (data) {
        if (data.questions.some((entry) => entry.options.length)) {
          const echo = clean(data.questions.map((entry) => [entry.question,
            ...entry.options.map((option, index) => `- [${index + 1}] ${option}`)].join("\n")).join("\n\n"));
          echoes.add(echo);
          if (echoes.size > 160) echoes.delete(echoes.values().next().value!);
        }
        return { items: [{ type: "plugin", kind: questionKind, version: 1, data }] };
      }
      const tool = compactTool(item);
      if (tool) return { items: [{ type: "plugin", kind: toolKind, version: 1, data: tool }] };
    } }),
    client.addTimelineTransformer({ id: "kit-agy-choice-echo", query: { itemType: "assistant_message" }, transform({ item }) {
      if (echoes.has(clean(item.text))) return { items: [] };
    } }),
    client.addTimelineTransformer({ id: "kit-agy-question-reply", query: { itemType: "user_message" }, transform({ item }) {
      if (!item.clientMessageId?.startsWith(questionReplyPrefix) && !item.messageId?.startsWith(questionReplyPrefix)) return;
      const data = questionReply.safeParse({ response: item.text });
      if (data.success) return { items: [{ type: "plugin", kind: questionReplyKind, version: 1, data: data.data }] };
    } }),
    client.addTimelineRenderer({ kind: questionKind, version: 1, schema: questionCard,
      Component: (props) => <QuestionCard key={props.item.data.callId} {...props} /> }),
    client.addTimelineRenderer({ kind: questionReplyKind, version: 1, schema: questionReply, Component: QuestionReply }),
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
