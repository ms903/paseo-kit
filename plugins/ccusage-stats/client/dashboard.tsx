import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/react-native";
import { useMemo, useState } from "react";
import { Pressable, Text, TextInput, View, type PressableStateCallbackType } from "react-native";
import { isCostPartial, type UsagePeriod, type UsageReport, type UsageView } from "../shared/usage";
import { cardSurface, toneColors } from "./tremor/blocks";
import { Segmented } from "./charts";
import {
  activityWeeks,
  cardHistory,
  formatUsageMetric,
  METRIC_LABEL_KEYS,
  modelShare,
  modelUsage,
  periodMetricValue,
  type UsageMetric,
} from "./dashboard-data";
import { formatCost, formatPercent, formatPeriodLong, formatPeriodShort, formatTokens, formatUsageCost } from "./format";
import { useUsageMessages } from "./messages";
import { FONT, TokenChange } from "./summary";

type HoverState = PressableStateCallbackType & { hovered?: boolean };
const metricTones = { tokens: "blue", cost: "green", output: "violet", cache: "amber" } as const;
const metrics = ["tokens", "cost", "output", "cache"] as const;
const metricIcons = { tokens: "Layers", cost: "Coins", output: "ArrowUpRight", cache: "Database" };

export function MetricCards({ theme, period, previous, history, kind, narrow, selected, onSelect, onOpenSettings }: {
  theme: PluginTheme;
  period: UsagePeriod;
  previous?: UsagePeriod;
  history: readonly UsagePeriod[];
  kind: UsageView;
  narrow: boolean;
  selected: UsageMetric;
  onSelect(metric: UsageMetric): void;
  onOpenSettings?(): void;
}) {
  const { t } = useUsageMessages();
  const { usage } = period;
  const { colors } = theme;
  const cardPeriods = cardHistory(history, kind, period.period);
  const partialCost = isCostPartial(usage);
  const allUnpriced = !usage.costPending && usage.cost === null && (usage.unpricedTokens ?? 0) > 0;
  const hasUnpriced = partialCost || allUnpriced;
  const perMillion = !hasUnpriced && usage.cost !== null && usage.totalTokens > 0
    ? usage.cost / (usage.totalTokens / 1_000_000)
    : null;
  const unpricedModelCount = usage.unpricedModels?.length ?? 0;
  const unpricedTokenText = formatTokens(usage.unpricedTokens ?? 0);
  const unpricedHint = hasUnpriced
    ? (unpricedModelCount === 1
      ? t("excludesOneModel", { tokens: unpricedTokenText })
      : unpricedModelCount > 1
        ? t("excludesManyModels", { count: unpricedModelCount, tokens: unpricedTokenText })
        : t("excludesUnpricedTokens", { tokens: unpricedTokenText }))
    : null;
  const caption = { color: colors.foregroundMuted, fontSize: FONT.caption };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {metrics.map((metric) => {
        const active = selected === metric;
        const [ink, tint] = toneColors(theme, metricTones[metric]);
        const label = t(METRIC_LABEL_KEYS[metric]);
        const value = formatUsageMetric(usage, metric);
        const trend = cardPeriods.map((point) => periodMetricValue(point, metric).value);
        const peak = Math.max(metric === "cache" ? 1 : Number.EPSILON, ...trend.map((entry) => entry ?? 0));
        return (
          <Pressable key={metric} accessibilityRole="button" accessibilityState={{ selected: active }}
            accessibilityLabel={t("showHistoryA11y", { metric: label, value })}
            onPress={() => onSelect(metric)}
            style={({ hovered, pressed }: HoverState) => ({
              ...cardSurface(theme), flexBasis: narrow ? "45%" : 125, flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 7,
              padding: narrow ? 10 : 13, borderColor: active ? ink : colors.border,
              backgroundColor: hovered || pressed ? colors.surface1 : colors.surface0,
            })}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <View style={{ borderRadius: 6, padding: 5, backgroundColor: tint }}>
                <Icon name={metricIcons[metric]} size={14} color={ink} />
              </View>
              <Text style={[caption, { flexShrink: 1 }]}>{label}</Text>
            </View>
            <Text adjustsFontSizeToFit numberOfLines={1} style={{
              fontSize: narrow ? 24 : 28, fontWeight: "600", color: colors.foreground, fontVariant: ["tabular-nums"],
            }}>{value}</Text>
            {metric === "tokens" ? <TokenChange theme={theme} kind={kind} current={usage.totalTokens} previous={previous} /> : null}
            {metric === "cost" && unpricedHint ? (
              onOpenSettings ? (
                <Pressable
                  testID="usage-open-pricing-settings"
                  accessibilityRole="button"
                  accessibilityLabel={`${unpricedHint}. ${t("setCustomPrice")}`}
                  onPress={(event) => {
                    event.stopPropagation?.();
                    onOpenSettings();
                  }}
                  style={{ gap: 2 }}
                >
                  <Text style={{ fontSize: FONT.caption, color: colors.statusWarning }}>{unpricedHint}</Text>
                  <Text style={{ fontSize: FONT.caption, fontWeight: "500", color: colors.accent }}>{t("setCustomPrice")}</Text>
                </Pressable>
              ) : (
                <Text style={{ fontSize: FONT.caption, color: colors.statusWarning }}>{unpricedHint}</Text>
              )
            ) : metric === "cost" && perMillion !== null ? (
              <Text style={caption}>{t("perMillionTokens", { cost: formatCost(perMillion) })}</Text>
            ) : null}
            {trend.some((entry) => entry !== null && entry > 0) ? (
              <View accessible={false} style={{ marginTop: "auto", paddingTop: 4, flexDirection: "row", alignItems: "flex-end", gap: 2 }}>
                {trend.map((point, index) => (
                  <View key={cardPeriods[index].period} style={{
                    flex: 1, minWidth: 0, height: Math.max(1, 14 * ((point ?? 0) / peak)), borderRadius: 1,
                    backgroundColor: point === null ? "transparent" : point ? ink : colors.border, opacity: active ? 0.88 : 0.62,
                  }} />
                ))}
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const intensities = [0.24, 0.43, 0.65, 1];

export function ActivityCalendar({ theme, report, width }: { theme: PluginTheme; report: Pick<UsageReport, "activity" | "daily">; width: number }) {
  const { t, locale } = useUsageMessages();
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const { colors } = theme;
  const weeks = useMemo(() => activityWeeks(report), [report.activity, report.daily]);
  const days = useMemo(() => weeks.flat(), [weeks]);
  const monthName = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
    } catch {
      return new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
    }
  }, [locale]);
  if (!days.length) return null;

  const gridWidth = Math.max(130, width - 63);
  const perPage = Math.floor(gridWidth / 14);
  const lastPage = Math.ceil(weeks.length / perPage) - 1;
  const current = Math.min(page, lastPage);
  const end = weeks.length - current * perPage;
  const visibleWeeks = weeks.slice(Math.max(0, end - perPage), end);
  const visibleDays = visibleWeeks.flat().filter((day) => day.tokens !== null);
  const peak = Math.max(1, ...days.map((day) => day.tokens ?? 0));
  const detail = visibleDays.find(({ day }) => day === (hovered ?? selected)) ?? visibleDays.at(-1);
  const caption = { color: colors.foregroundMuted, fontSize: FONT.caption };
  const cellSize = Math.min(14, Math.floor(gridWidth / visibleWeeks.length) - 3);
  const firstDay = visibleDays[0]?.day ?? visibleWeeks[0][0].day;
  const lastDay = visibleDays.at(-1)?.day ?? visibleWeeks.at(-1)![6].day;
  const weekdayLabels = [t("weekdayMon"), "", t("weekdayWed"), "", t("weekdayFri"), "", ""];
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <Text style={[caption, { flex: 1 }]}>
          {formatPeriodShort("daily", firstDay, locale)} – {formatPeriodShort("daily", lastDay, locale)}
        </Text>
        {lastPage > 0 ? [
          { delta: 1, icon: "ChevronLeft", title: t("olderActivity") },
          { delta: -1, icon: "ChevronRight", title: t("newerActivity") },
        ].map(({ delta, icon, title }) => {
          const next = current + delta;
          const disabled = next < 0 || next > lastPage;
          return (
            <Pressable key={title} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }}
              disabled={disabled} onPress={() => { setPage(next); setHovered(null); }}
              style={{ width: 34, height: 33, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.35 : 1,
                borderWidth: 1, borderColor: colors.border, borderRadius: 6, backgroundColor: colors.surface0 }}>
              <Icon name={icon} size={15} color={colors.foreground} />
            </Pressable>
          );
        }) : null}
      </View>
      <View style={{ flexDirection: "row", gap: 7, alignItems: "flex-end" }}>
        <View style={{ gap: 3 }}>
          {weekdayLabels.map((label, index) => (
            <Text key={index} style={{ height: cellSize, lineHeight: cellSize, fontSize: 9, color: colors.foregroundMuted }}>{label}</Text>
          ))}
        </View>
        <View style={{ gap: 3 }}>
          <View style={{ height: 12 }}>
            {visibleWeeks.slice(0, -2).map((week, index) => {
              const monthStart = week.find(({ day, tokens }) => tokens !== null && day.endsWith("-01"));
              return monthStart ? (
                <Text key={monthStart.day} pointerEvents="none" style={{
                  position: "absolute", top: 0, left: index * (cellSize + 3), fontSize: 9, color: colors.foregroundMuted,
                }}>{monthName.format(new Date(monthStart.day))}</Text>
              ) : null;
            })}
          </View>
          <View style={{ flexDirection: "row", gap: 3 }}>
            {visibleWeeks.map((week) => (
              <View key={week[0].day} style={{ width: cellSize, gap: 3 }}>
                {week.map(({ day, tokens }) => {
                  if (tokens === null) return <View key={day} style={{ height: cellSize }} />;
                  const intensity = Math.min(3, Math.floor(4 * Math.sqrt(tokens / peak)));
                  return (
                    <Pressable key={day} accessibilityRole="button" accessibilityState={{ selected: selected === day }}
                      accessibilityLabel={`${formatPeriodLong("daily", day, undefined, locale)}, ${t("tokensUnit", { value: formatTokens(tokens) })}`}
                      onPress={() => setSelected(day)} onHoverIn={() => setHovered(day)} onHoverOut={() => setHovered(null)}
                      onFocus={() => setHovered(day)} onBlur={() => setHovered(null)}
                      style={{ height: cellSize, borderRadius: 2, borderWidth: detail?.day === day ? 1 : 0,
                        borderColor: colors.foreground, justifyContent: "center", alignItems: "center" }}>
                      <View style={{ width: "100%", height: "100%", borderRadius: 2,
                        backgroundColor: tokens ? colors.accent : colors.surface2, opacity: tokens ? intensities[intensity] : 1 }} />
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, justifyContent: "space-between" }}>
        {detail ? <Text style={caption}>{formatPeriodLong("daily", detail.day, undefined, locale)} · {t("tokensUnit", { value: formatTokens(detail.tokens ?? 0) })}</Text> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Text style={caption}>{t("less")}</Text>
          {intensities.map((opacity) => <View key={opacity} style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: colors.accent, opacity }} />)}
          <Text style={caption}>{t("more")}</Text>
        </View>
      </View>
    </View>
  );
}

// Label-over-fill layout adapted from Tremor BarList, MIT. See client/tremor/LICENSE and the README.
export function ModelBreakdown({ theme, period, narrow }: { theme: PluginTheme; period: UsagePeriod; narrow: boolean }) {
  const { t } = useUsageMessages();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"tokens" | "cost">("tokens");
  const [expanded, setExpanded] = useState(false);
  const { colors } = theme;
  const [barColor] = toneColors(theme, sort === "cost" ? "green" : "blue");
  const models = useMemo(() => modelUsage(period), [period]);
  const sortOptions = useMemo(() => [
    { value: "tokens" as const, label: t("sortTokens") },
    { value: "cost" as const, label: t("sortCost") },
  ], [t]);
  const query = search.trim().toLowerCase();
  const matches = models.filter(({ model }) => model.toLowerCase().includes(query)).sort((a, b) => {
    if (sort === "cost") {
      const cost = (b.usage.cost ?? -1) - (a.usage.cost ?? -1);
      if (cost !== 0) return cost;
    }
    return b.usage.totalTokens - a.usage.totalTokens || a.model.localeCompare(b.model);
  });
  const visible = expanded ? matches : matches.slice(0, 6);
  const caption = { fontSize: FONT.caption, color: colors.foregroundMuted };
  if (!models.length) return <Text style={caption}>{t("noModelBreakdown")}</Text>;
  const knownPeriodCost = periodMetricValue(period, "cost").value;
  const sharePeriod = period.usage.cost === null && knownPeriodCost !== null
    ? { ...period.usage, cost: knownPeriodCost }
    : period.usage;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36,
          flexBasis: 160, flexGrow: 1, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1,
          borderColor: colors.border, backgroundColor: colors.surface0 }}>
          <Icon name="Search" size={14} color={colors.foregroundMuted} />
          <TextInput accessibilityLabel={t("filterModels")} placeholder={t("filterModels")} placeholderTextColor={colors.foregroundMuted}
            value={search} onChangeText={(value) => { setSearch(value); setExpanded(false); }} maxLength={120}
            autoCorrect={false} autoCapitalize="none" style={{ flex: 1, minWidth: 0, minHeight: 36,
              fontSize: narrow ? 16 : FONT.body, color: colors.foreground }} />
        </View>
        <Segmented theme={theme} accessibilityLabel={t("sortModelsBy")} options={sortOptions} value={sort} onChange={(next) => setSort(next)} />
      </View>
      {visible.map(({ model, usage }) => {
        const share = modelShare(usage, sharePeriod, sort);
        const primary = formatUsageMetric(usage, sort);
        const alternate = sort === "tokens" ? formatUsageCost(usage) : t("tokensUnit", { value: formatTokens(usage.totalTokens) });
        const shareLabel = share === null ? null : formatPercent(share);
        const shareA11y = shareLabel
          ? ", " + t(sort === "tokens" ? "shareOfTokens" : "shareOfCost", { share: shareLabel })
          : "";
        return (
          <View key={model} accessible accessibilityLabel={`${model}, ${t(METRIC_LABEL_KEYS[sort])} ${primary}, ${alternate}${shareA11y}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36 }}>
            <View style={{ flex: 1, minWidth: 0, justifyContent: "center", paddingVertical: 6, paddingHorizontal: 8 }}>
              {share !== null && share > 0 ? (
                <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: 4,
                  width: `${Math.min(share, 1) * 100}%`, backgroundColor: barColor,
                  opacity: 0.16 }} />
              ) : null}
              <Text style={{ fontSize: FONT.body, fontWeight: "500", color: colors.foreground }}>{model}</Text>
            </View>
            <View style={{ alignItems: "flex-end", gap: 2 }}>
              <Text style={{ fontSize: FONT.body, fontWeight: "600", color: colors.foreground, fontVariant: ["tabular-nums"] }}>
                {primary}{shareLabel ? <Text style={caption}> · {shareLabel}</Text> : null}
              </Text>
              <Text style={caption}>{alternate}</Text>
            </View>
          </View>
        );
      })}
      {matches.length === 0 ? <Text style={caption}>{t("noMatchingModels")}</Text> : null}
      {matches.length > 6 ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
          style={{ alignSelf: "flex-start", justifyContent: "center", minHeight: 34 }}>
          <Text style={{ fontSize: FONT.body, fontWeight: "500", color: colors.accent }}>
            {expanded ? t("showFewerModels") : t("showAllModels", { count: matches.length })}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}
