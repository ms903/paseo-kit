// Question card layout adapted from Kel077/paseo-antigravity-console.
// Distributed with the MIT notice in ../licenses/antigravity-console.txt.
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useComposers, useRpc, useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import { answer, answerText, isSkippedReply, questionAnswers, questionOption, resolveQuestionOutput, skipped,
  type Question, type QuestionResult, type questionCard, type questionReply } from "../shared/tools";
import { messages } from "./messages";

type QuestionProps = PluginTimelineItemProps<z.infer<typeof questionCard>>;
type Colors = QuestionProps["theme"]["colors"];
const row = { flexDirection: "row", alignItems: "center" } as const;
const wrap = { ...row, flexWrap: "wrap" } as const;
const caption = { fontSize: 12, lineHeight: 16 };
const small = { fontSize: 13, lineHeight: 18 };
const body = { fontSize: 14, lineHeight: 20 };

function tint(color: string, opacity: number) {
  const hex = /^#([\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.exec(color)?.[1];
  const full = hex && (hex.length < 5 ? [...hex].map((digit) => digit.repeat(2)).join("") : hex);
  if (full) {
    const alpha = full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1;
    const channels = [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16));
    return `rgba(${channels.join(", ")}, ${alpha * opacity})`;
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color)?.[1]?.trim().split(/[\s,/]+/).map(Number);
  if (rgb && rgb.length >= 3 && rgb.every(Number.isFinite)) {
    return `rgba(${rgb.slice(0, 3).join(", ")}, ${(rgb[3] ?? 1) * opacity})`;
  }
  return color;
}

function hovered(state: { pressed: boolean; hovered?: boolean }) {
  return state.pressed || state.hovered;
}

function cardStyle(colors: Colors) {
  return { padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.surface1 };
}

function Badge({ colors, label }: { colors: Colors; label: string }) {
  return <View style={{ ...row, height: 22, paddingHorizontal: 8, borderRadius: 999, backgroundColor: tint(colors.accent, 0.13) }}>
    <Text numberOfLines={1} style={{ ...caption, fontWeight: "500", color: colors.accent }}>{label}</Text>
  </View>;
}

function SelectionMark({ selected, multi, colors }: { selected: boolean; multi: boolean; colors: Colors }) {
  return <View style={{ width: 18, height: 18, marginTop: 1, borderRadius: multi ? 5 : 999, borderWidth: 1.5,
    borderColor: selected ? colors.accent : tint(colors.foreground, 0.3), alignItems: "center", justifyContent: "center",
    backgroundColor: selected && multi ? colors.accent : "transparent" }}>
    {selected && (multi ? <Icon name="Check" size={12} color={colors.accentForeground} /> :
      <View style={{ width: 8, height: 8, borderRadius: 999, backgroundColor: colors.accent }} />)}
  </View>;
}

function Action({ colors, label, icon, variant = "outline", disabled, busy, onPress }: {
  colors: Colors; label: string; icon: string; variant?: "outline" | "plain" | "primary";
  disabled: boolean; busy?: boolean; onPress(): void;
}) {
  const primary = variant === "primary";
  const color = primary ? colors.accentForeground : colors.foregroundMuted;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} style={(state) => ({ ...row, justifyContent: "center", gap: 6, height: 34,
      paddingHorizontal: primary ? 16 : 12, borderRadius: 8, borderWidth: variant === "outline" ? 1 : 0,
      borderColor: colors.border, backgroundColor: primary ? colors.accent : variant === "plain" ?
        (hovered(state) && !disabled ? tint(colors.foreground, 0.06) : "transparent") :
        (hovered(state) && !disabled ? colors.surface2 : colors.surface1),
      opacity: disabled && (primary || !busy) ? 0.45 : primary && state.pressed ? 0.88 : 1,
    })}>
    {busy ? <ActivityIndicator size="small" color={color} /> : <Icon name={icon} size={14} color={color} />}
    <Text style={{ ...small, fontWeight: primary ? "600" : "500", color }}>{label}</Text>
  </Pressable>;
}

function AnswerInput({ colors, value, label, editable, next, onChangeText, onSubmit }: {
  colors: Colors; value: string; label: string; editable: boolean; next: boolean;
  onChangeText(value: string): void; onSubmit(): void;
}) {
  const [focused, setFocused] = useState(false);
  return <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={colors.foregroundMuted}
    value={value} editable={editable} maxLength={4000} returnKeyType={next ? "next" : "done"}
    onChangeText={onChangeText} onSubmitEditing={onSubmit} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    underlineColorAndroid="transparent"
    style={{ ...body, borderWidth: 1, outlineWidth: 0, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10,
      borderColor: focused || value.trim() ? colors.accent : colors.border, backgroundColor: colors.surface2,
      color: colors.foreground }} />;
}

function AnswerLine({ colors, value }: { colors: Colors; value: string }) {
  return <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, paddingLeft: 2 }}>
    <View style={{ paddingTop: 3 }}><Icon name="CornerDownRight" size={12} color={colors.accent} /></View>
    <Text selectable style={{ ...small, color: colors.foregroundMuted, flex: 1 }}>{value}</Text>
  </View>;
}

function QuestionSummary({ questions, result, colors }: { questions: Question[]; result: QuestionResult; colors: Colors }) {
  const { t } = useTranslation(messages);
  const answered = result.state === "answered";
  const icon = answered ? "CircleCheck" : result.state === "skipped" ? "CircleSlash" : "CircleHelp";
  const title = answered ? t("questions.answered") : result.state === "skipped" ? t("questions.skipped") :
    questions.length === 1 ? t("questions.closedSingle") : t("questions.closedMultiple", { total: questions.length });
  return <View testID="agy-question-summary" style={{ ...cardStyle(colors), paddingVertical: 10, gap: 8 }}>
    <View style={{ ...row, gap: 6 }}>
      <Icon name={icon} size={15} color={answered ? colors.statusSuccess : colors.foregroundMuted} />
      <Text style={{ ...caption, fontWeight: "600", color: colors.foregroundMuted }}>{title}</Text>
    </View>
    <View style={{ gap: 8 }}>
      {questions.map((entry, index) => {
        const value = answered ? result.answers[index] : undefined;
        return <View key={index} style={{ gap: 3 }}>
          <Text style={{ ...small, fontWeight: "500", color: colors.foreground }}>
            {questions.length > 1 ? `${index + 1}. ${entry.question}` : entry.question}
          </Text>
          {value ? <AnswerLine colors={colors} value={value} /> : null}
        </View>;
      })}
      {answered && result.fallback ? <AnswerLine colors={colors} value={result.fallback} /> : null}
    </View>
  </View>;
}

export function QuestionCard(props: QuestionProps) {
  const { theme: { colors }, item: { data } } = props;
  const [saved, setSaved] = useState<QuestionResult>();
  const unavailable = data.status === "failed" || data.status === "canceled";
  const result = saved ?? resolveQuestionOutput(data.questions, data.result) ?? (unavailable ? { state: "closed" as const } : null);
  if (result) return <QuestionSummary colors={colors} questions={data.questions} result={result} />;
  return <QuestionForm {...props} onDone={setSaved} />;
}

function QuestionForm({ theme: { colors }, layout, agentId, item: { data }, onDone }: QuestionProps & {
  onDone(result: QuestionResult): void;
}) {
  const { t } = useTranslation(messages);
  const send = useRpc(answer);
  const toast = useToast();
  const [composer] = useComposers({ agentId });
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<number[][]>([]);
  const [custom, setCustom] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState<"answer" | "skip">();
  const [error, setError] = useState<string>();
  const inFlight = useRef(false);

  const { questions, callId } = data;
  const index = Math.min(page, questions.length - 1);
  const question = questions[index];
  const answers = questionAnswers(questions, picked, custom);
  const firstUnanswered = answers.findIndex((value) => !value);
  const allAnswered = firstUnanswered < 0;
  const currentAnswered = !!answers[index];
  const shouldSubmit = index === questions.length - 1 && (allAnswered || !currentAnswered);
  const busy = !!submitting;
  const primaryDisabled = busy || (shouldSubmit ? !allAnswered : !currentAnswered);
  const fieldLabel = t(question.options.length ? "questions.other" : "questions.freeAnswer");

  function pick(option: number) {
    setError(undefined);
    setPicked((previous) => {
      const next = [...previous];
      const selected = previous[index] ?? [];
      next[index] = selected.includes(option) ? selected.filter((value) => value !== option) :
        question.multi ? [...selected, option] : [option];
      return next;
    });
    if (!question.multi) setCustom((previous) => Object.assign([...previous], { [index]: "" }));
  }

  function write(value: string) {
    setError(undefined);
    setCustom((previous) => Object.assign([...previous], { [index]: value }));
    if (!question.multi && value.trim()) setPicked((previous) => Object.assign([...previous], { [index]: [] }));
  }

  async function submit(action: "answer" | "skip") {
    const response = action === "skip" ? skipped : answerText(answers);
    if (inFlight.current || !response) return;
    inFlight.current = true;
    setSubmitting(action);
    setError(undefined);
    try {
      await send({ agentId, callId, response });
      onDone(action === "skip" ? { state: "skipped" } : { state: "answered", answers });
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current = false;
      setSubmitting(undefined);
    }
  }

  function primaryAction() {
    if (primaryDisabled) return;
    if (shouldSubmit) {
      void submit("answer");
      return;
    }
    const nextUnanswered = answers.findIndex((value, offset) => offset > index && !value);
    setPage(nextUnanswered >= 0 ? nextUnanswered : firstUnanswered >= 0 ? firstUnanswered : index + 1);
  }

  function editInComposer() {
    const response = answerText(answers);
    if (!composer || !response) return;
    const existing = composer.prompt;
    const prompt = existing.trim() ? `${existing}\n\n${response}` : response;
    composer.setPrompt(prompt);
    void composer.focus({ selection: { start: prompt.length, end: prompt.length } }).catch(() => {});
    toast.show(t("questions.inserted"), { variant: "success" });
  }

  return <View testID="agy-question-card" style={{ ...cardStyle(colors), gap: 12 }}>
    {questions.length > 1 && <View accessibilityRole="tablist" style={{ ...wrap, gap: 6 }}>
      {questions.map((_, offset) => {
        const active = offset === index;
        return <Pressable key={offset} accessibilityRole="tab"
          accessibilityLabel={t("questions.step", { current: offset + 1, total: questions.length })}
          aria-selected={active} disabled={busy} onPress={() => setPage(offset)}
          style={(state) => ({ ...row, gap: 5, minHeight: 28, paddingHorizontal: 10, paddingVertical: 4,
            borderRadius: 8, borderWidth: 1, borderColor: active ? colors.foregroundMuted : colors.border,
            backgroundColor: active || hovered(state) ? colors.surface2 : colors.surface1 })}>
          {!!answers[offset] && <Icon name="Check" size={12} color={active ? colors.foreground : colors.statusSuccess} />}
          <Text numberOfLines={1} style={{ ...caption, fontWeight: active ? "600" : "500",
            color: active ? colors.foreground : colors.foregroundMuted }}>{t("questions.tab", { index: offset + 1 })}</Text>
        </Pressable>;
      })}
    </View>}
    <View style={{ gap: 4 }}>
      <View style={{ ...row, justifyContent: "space-between", gap: 8 }}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="CircleHelp" size={14} color={colors.accent} />
          <Text style={{ ...caption, fontWeight: "600", color: colors.foregroundMuted }}>
            {questions.length > 1 ? t("questions.step", { current: index + 1, total: questions.length }) : t("questions.heading")}
          </Text>
        </View>
        {question.multi && <Badge colors={colors} label={t("questions.multi")} />}
      </View>
      <View style={{ paddingHorizontal: 2 }}><Markdown>{question.question}</Markdown></View>
    </View>
    {question.options.length > 0 && <View accessibilityRole={question.multi ? undefined : "radiogroup"}
      accessibilityLabel={question.question} style={{ gap: 4 }}>
      {question.options.map((raw, offset) => {
        const option = questionOption(raw);
        const selected = picked[index]?.includes(offset) ?? false;
        return <Pressable key={offset} accessibilityRole={question.multi ? "checkbox" : "radio"}
          accessibilityLabel={raw} aria-checked={selected} disabled={busy} onPress={() => pick(offset)}
          style={(state) => ({ flexDirection: "row", alignItems: "flex-start", gap: 10, paddingHorizontal: 12, paddingVertical: 10,
            borderWidth: 1, borderRadius: 8, borderColor: selected ? tint(colors.accent, 0.55) : colors.border,
            backgroundColor: selected ? tint(colors.accent, 0.1) : hovered(state) ? colors.surface2 : colors.surface0,
            opacity: state.pressed && !busy ? 0.88 : 1 })}>
          <SelectionMark colors={colors} multi={question.multi} selected={selected} />
          <View style={{ ...wrap, flex: 1, minWidth: 0, gap: 6 }}>
            {option.recommended && <Badge colors={colors} label={t("questions.recommended")} />}
            <Text style={{ ...body, flexShrink: 1, color: selected ? colors.foreground : tint(colors.foreground, 0.88),
              fontWeight: selected ? "500" : "400" }}>{option.label}</Text>
          </View>
        </Pressable>;
      })}
    </View>}
    <AnswerInput key={index} colors={colors} value={custom[index] ?? ""} label={fieldLabel} editable={!busy}
      next={!shouldSubmit} onChangeText={write} onSubmit={primaryAction} />
    {error && <View accessibilityLiveRegion="polite" style={{ ...row, gap: 8, paddingHorizontal: 10, paddingVertical: 6,
      borderRadius: 8, backgroundColor: tint(colors.statusDanger, 0.1) }}>
      <Icon name="CircleAlert" size={14} color={colors.statusDanger} />
      <Text selectable style={{ ...caption, color: colors.statusDanger, flex: 1 }}>{error}</Text>
    </View>}
    <View style={{ flexDirection: layout.compact ? "column" : "row", alignItems: layout.compact ? "stretch" : "center",
      justifyContent: "space-between", gap: 8 }}>
      <View style={{ ...wrap, flexShrink: 1, gap: 8 }}>
        <Action colors={colors} label={t("questions.skip")} icon="X" disabled={busy} busy={submitting === "skip"}
          onPress={() => void submit("skip")} />
        {allAnswered && composer && <Action colors={colors} label={t("questions.editInComposer")} icon="PenLine"
          variant="plain" disabled={busy} onPress={editInComposer} />}
      </View>
      <Action colors={colors} label={t(shouldSubmit ? "questions.submit" : "questions.next")} icon={shouldSubmit ? "Check" : "ArrowRight"}
        variant="primary" disabled={primaryDisabled} busy={submitting === "answer"} onPress={primaryAction} />
    </View>
  </View>;
}

export function QuestionReply({ theme: { colors }, item: { data } }: PluginTimelineItemProps<z.infer<typeof questionReply>>) {
  const { t } = useTranslation(messages);
  const [expanded, setExpanded] = useState(false);
  return <View style={{ alignSelf: "flex-end", maxWidth: "100%", gap: 4 }}>
    <Pressable accessibilityRole="button" aria-expanded={expanded} onPress={() => setExpanded((value) => !value)}
      style={(state) => ({ ...row, alignSelf: "flex-end", minHeight: 32, paddingHorizontal: 8, gap: 5, borderRadius: 8,
        backgroundColor: hovered(state) ? colors.surface2 : "transparent" })}>
      <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={13} color={colors.foregroundMuted} />
      <Text style={{ ...caption, color: colors.foregroundMuted }}>{t("questions.sentReply")}</Text>
    </Pressable>
    {expanded && <Text selectable style={{ ...small, color: colors.foreground, backgroundColor: colors.surface2,
      padding: 10, borderRadius: 8 }}>{isSkippedReply(data.response) ? t("questions.skipped") : data.response}</Text>}
  </View>;
}
