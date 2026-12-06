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
import { Button, font, IconButton, kit, mix, motion, tabular } from "./ui-kit";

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
  const k = kit(theme);
  const caption = { color: k.c.muted, fontSize: FONT.caption };
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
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
            style={({ hovered, pressed }: HoverState) => [{
              ...cardSurface(theme), flexBasis: narrow ? "45%" : 150, flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 8,
              padding: narrow ? 12 : 14, borderColor: active ? mix(ink, k.c.raised, 0.55) : k.c.lineSoft,
              backgroundColor: pressed ? k.c.press : active ? mix(tint, k.c.raised, 0.55) : hovered ? mix(k.c.fg, k.c.raised, 0.03) : k.c.raised,
            }, motion()]}>
            {active ? <View pointerEvents="none" style={{ position: "absolute", left: 14, right: 14, top: -1, height: 2, borderRadius: 1, backgroundColor: ink }} /> : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <View style={{ borderRadius: 6, width: 22, height: 22, alignItems: "center", justifyContent: "center", backgroundColor: tint }}>
                <Icon name={metricIcons[metric]} size={12} color={ink} />
              </View>
              <Text numberOfLines={1} style={[font.micro, { color: active ? k.c.fg : k.c.muted, flexShrink: 1 }]}>{label}</Text>
            </View>
            <Text adjustsFontSizeToFit numberOfLines={1} style={[tabular, {
              fontSize: narrow ? 24 : 28, lineHeight: narrow ? 29 : 33, letterSpacing: -0.8, fontWeight: "600", color: k.c.fg,
            }]}>{value}</Text>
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
                  <Text style={{ fontSize: FONT.caption, color: k.tone("warning").fg }}>{unpricedHint}</Text>
                  <Text style={{ fontSize: FONT.caption, fontWeight: "600", color: k.c.accent }}>{t("setCustomPrice")} →</Text>
                </Pressable>
              ) : (
                <Text style={{ fontSize: FONT.caption, color: k.tone("warning").fg }}>{unpricedHint}</Text>
              )
            ) : metric === "cost" && perMillion !== null ? (
              <Text style={caption}>{t("perMillionTokens", { cost: formatCost(perMillion) })}</Text>
            ) : null}
            {trend.some((entry) => entry !== null && entry > 0) ? (
              <View accessible={false} style={{ marginTop: "auto", paddingTop: 6, height: 24, flexDirection: "row", alignItems: "flex-end", gap: 2 }}>
                {trend.map((point, index) => (
                  <View key={cardPeriods[index].period} style={{
                    flex: 1, minWidth: 0, height: Math.max(2, 18 * ((point ?? 0) / peak)), borderRadius: 1.5,
                    backgroundColor: point === null ? "transparent" : point ? ink : k.c.track,
                    opacity: (active ? 0.5 : 0.3) + (active ? 0.45 : 0.35) * ((index + 1) / trend.length),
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

// Five-step heat ramp blended from the accent into the sunken well (see design-system §7).
const intensities = [0.2, 0.4, 0.64, 0.9];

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
  const k = kit(theme);
  const heat = (level: number) => mix(k.c.accent, k.c.well, intensities[level] ?? 1);
  const caption = { color: k.c.muted, fontSize: FONT.caption };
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
            <IconButton key={title} theme={theme} icon={icon} label={title} disabled={disabled} variant="outline" size={30}
              onPress={() => { setPage(next); setHovered(null); }} />
          );
        }) : null}
      </View>
      <View style={{ flexDirection: "row", gap: 7, alignItems: "flex-end" }}>
        <View style={{ gap: 3 }}>
          {weekdayLabels.map((label, index) => (
            <Text key={index} style={{ height: cellSize, lineHeight: cellSize, fontSize: 9, color: k.c.faint }}>{label}</Text>
          ))}
        </View>
        <View style={{ gap: 3 }}>
          <View style={{ height: 12 }}>
            {visibleWeeks.slice(0, -2).map((week, index) => {
              const monthStart = week.find(({ day, tokens }) => tokens !== null && day.endsWith("-01"));
              return monthStart ? (
                <Text key={monthStart.day} pointerEvents="none" style={{
                  position: "absolute", top: 0, left: index * (cellSize + 3), fontSize: 9, color: k.c.faint,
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
                      style={{ height: cellSize, borderRadius: 3, borderWidth: detail?.day === day ? 1.5 : 0,
                        borderColor: k.c.fg, justifyContent: "center", alignItems: "center" }}>
                      <View style={{ width: "100%", height: "100%", borderRadius: 2.5,
                        backgroundColor: tokens ? heat(intensity) : k.c.track }} />
                    </Pressable>
                  );
                })}
              </View>
            ))}
          </View>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, justifyContent: "space-between" }}>
        {detail ? <Text style={[caption, tabular]}>{formatPeriodLong("daily", detail.day, undefined, locale)} · <Text style={{ color: k.c.fg, fontWeight: "600" }}>{t("tokensUnit", { value: formatTokens(detail.tokens ?? 0) })}</Text></Text> : null}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
          <Text style={caption}>{t("less")}</Text>
          <View style={{ width: 10, height: 10, borderRadius: 2.5, backgroundColor: k.c.track }} />
          {intensities.map((level, index) => <View key={level} style={{ width: 10, height: 10, borderRadius: 2.5, backgroundColor: heat(index) }} />)}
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
  const k = kit(theme);
  const caption = { fontSize: FONT.caption, color: k.c.muted };
  if (!models.length) return <Text style={caption}>{t("noModelBreakdown")}</Text>;
  const knownPeriodCost = periodMetricValue(period, "cost").value;
  const sharePeriod = period.usage.cost === null && knownPeriodCost !== null
    ? { ...period.usage, cost: knownPeriodCost }
    : period.usage;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36,
          flexBasis: 160, flexGrow: 1, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1,
          borderColor: k.c.lineSoft, backgroundColor: k.c.well }}>
          <Icon name="Search" size={14} color={k.c.muted} />
          <TextInput accessibilityLabel={t("filterModels")} placeholder={t("filterModels")} placeholderTextColor={k.c.faint}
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
            style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 38 }}>
            <View style={{ flex: 1, minWidth: 0, justifyContent: "center", paddingVertical: 7, paddingHorizontal: 10 }}>
              {share !== null && share > 0 ? (
                <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: 6,
                  width: `${Math.min(share, 1) * 100}%`, backgroundColor: mix(barColor, k.c.raised, k.dark ? 0.2 : 0.13),
                  borderLeftWidth: 2, borderLeftColor: barColor }} />
              ) : null}
              <Text numberOfLines={1} style={{ fontSize: FONT.body, fontWeight: "500", color: k.c.fg }}>{model}</Text>
            </View>
            <View style={{ alignItems: "flex-end", gap: 2, minWidth: 84 }}>
              <Text style={{ fontSize: FONT.body, fontWeight: "600", color: k.c.fg, fontVariant: ["tabular-nums"] }}>
                {primary}{shareLabel ? <Text style={caption}> · {shareLabel}</Text> : null}
              </Text>
              <Text style={[caption, tabular]}>{alternate}</Text>
            </View>
          </View>
        );
      })}
      {matches.length === 0 ? <Text style={caption}>{t("noMatchingModels")}</Text> : null}
      {matches.length > 6 ? (
        <View style={{ alignSelf: "flex-start" }}>
          <Button theme={theme} size="sm" variant="ghost" trailingIcon={expanded ? "ChevronUp" : "ChevronDown"}
            label={expanded ? t("showFewerModels") : t("showAllModels", { count: matches.length })} onPress={() => setExpanded(!expanded)} />
        </View>
      ) : null}
    </View>
  );
}
