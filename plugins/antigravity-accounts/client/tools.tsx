import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginButtonContentProps, type PluginClientContext,
  type PluginHostProps, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { answer, answerText, compactTool, questionCard, questionKind, questionOf, recommended, skipped,
  tasks, toolCard, toolKind, type Step } from "../shared/tools";
import { messages } from "./messages";
import { routingNote, routingNoteKind } from "../shared/routing";

type Theme = PluginHostProps["theme"];
const choices = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

function Button({ children, onPress, theme, disabled, selected, role = "button" }: {
  children: string; onPress(): void; theme: Theme; disabled?: boolean; selected?: boolean;
  role?: "button" | "radio" | "checkbox" | "tab";
}) {
  return <Pressable accessibilityRole={role} accessibilityState={{ disabled, selected,
    checked: role === "radio" || role === "checkbox" ? selected : undefined }}
    disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ padding: 9, minHeight: 36, borderRadius: 7, borderWidth: 1,
      borderColor: selected ? theme.colors.accent : theme.colors.border,
      backgroundColor: pressed || selected ? theme.colors.surface2 : theme.colors.surface1,
      opacity: disabled ? 0.45 : 1 })}>
    <Text style={{ color: selected ? theme.colors.accent : theme.colors.foreground }}>{children}</Text>
  </Pressable>;
}

function QuestionCard({ theme, agentId, item, editInComposer }: PluginTimelineItemProps<z.infer<typeof questionCard>> & {
  editInComposer(value: string): void;
}) {
  const { t } = useTranslation(messages);
  const card = item.data;
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<number[][]>([]);
  const [other, setOther] = useState<string[]>([]);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);
  const send = useRpc(answer);
  const index = Math.min(page, card.questions.length - 1);
  const question = card.questions[index];
  const selected = picked[index] ?? [];
  const payload = answerText(card.questions, picked, other);
  const unavailable = card.status === "failed" || card.status === "canceled";
  const result = saved ?? card.result;

  async function submit(response: string) {
    if (inFlight.current || result || unavailable || !response) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await send({ agentId, callId: card.callId, response });
      setSaved(response);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const isOpen = !result && !unavailable;
  return <View style={{ borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1,
    padding: 12, borderRadius: 10, gap: 9 }}>
    {isOpen && card.questions.length > 1 && <View style={choices}>
      {card.questions.map((_, offset) => <Button theme={theme} key={offset} selected={index === offset}
        role="tab" onPress={() => setPage(offset)}>{String(offset + 1)}</Button>)}
    </View>}
    <Markdown>{isOpen ? question.question : card.questions.map((entry) => entry.question).join("\n\n")}</Markdown>
    {isOpen ? <>
      <View style={{ gap: 6 }}>
        {question.options.map((option, offset) => <Button key={offset} theme={theme}
          selected={selected.includes(offset)} role={question.multi ? "checkbox" : "radio"} disabled={busy}
          onPress={() => {
            setPicked((previous) => {
              const next = [...previous];
              next[index] = selected.includes(offset) ? selected.filter((pick) => pick !== offset) :
                question.multi ? [...selected, offset] : [offset];
              return next;
            });
            if (!question.multi) setOther((previous) => Object.assign([...previous], { [index]: "" }));
          }}>{option.replace(recommended, "") + (recommended.test(option) ? " · " + t("recommended") : "")}</Button>)}
      </View>
      <TextInput accessibilityLabel={t("other")} placeholder={t("other")} value={other[index] ?? ""} maxLength={4000}
        onChangeText={(value) => {
          setOther((previous) => Object.assign([...previous], { [index]: value }));
          if (value.trim() && !question.multi) setPicked((previous) => Object.assign([...previous], { [index]: [] }));
        }} />
      <View style={choices}>
        <Button theme={theme} disabled={busy || !payload} onPress={() => void submit(payload)}>{t("answer")}</Button>
        <Button theme={theme} disabled={busy} onPress={() => void submit(skipped)}>{t("skip")}</Button>
        <Button theme={theme} disabled={busy} onPress={() => editInComposer(payload)}>{t("editAnswer")}</Button>
      </View>
    </> : <Text style={{ color: theme.colors.foregroundMuted }}>
      {result === skipped ? t("skipped") : result ?? t("questionClosed")}
    </Text>}
    {error && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger }}>{error}</Text>}
  </View>;
}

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
    client.addTimelineRenderer({ kind: questionKind, version: 1, schema: questionCard,
      Component: (props) => <QuestionCard key={props.item.data.callId} {...props} editInComposer={(value) => {
        const composer = client.composers({ agentId: props.agentId })[0];
        if (!composer) return;
        if (value) composer.insertText(value);
        void composer.focus();
      }} /> }),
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
