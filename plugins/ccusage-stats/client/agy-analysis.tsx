import { useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRpc, useSettings, type PluginScreenProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { agyAnalysis, agyPricing, rateTable, type AgyFilters, type AgyMetrics } from "../shared/agy-analysis";
import { ActivityCalendar } from "./dashboard";
import { formatCost, formatPercent, formatTokens } from "./format";

type Metric = "tokens" | "cost" | "requests" | "cache" | "speed" | "first";
const names: Record<Metric, string> = {
  tokens: "Tokens", cost: "Estimated cost", requests: "Requests",
  cache: "Cache hit rate", speed: "Output speed", first: "Time to first token",
};

function value(row: AgyMetrics, metric: Metric): number | null {
  switch (metric) {
    case "tokens": return row.input + row.cached + row.output;
    case "cost": return row.cost;
    case "requests": return row.requests;
    case "cache": return row.cached + row.input ? row.cached / (row.cached + row.input) : null;
    case "speed": return row.decodeSeconds ? row.decodedTokens / row.decodeSeconds : null;
    case "first": return row.firstSamples ? row.firstSeconds / row.firstSamples : null;
  }
}

function reading(amount: number | null, metric: Metric) {
  if (amount === null) return "—";
  switch (metric) {
    case "cost": return formatCost(amount);
    case "cache": return formatPercent(amount);
    case "speed": return amount.toFixed(1) + " tok/s";
    case "first": return amount.toFixed(2) + " s";
    case "requests": return amount.toLocaleString();
    default: return formatTokens(amount);
  }
}

const ranges = [{ value: "24h", label: "24 hours" }, { value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }];
const scopes = [{ value: "all", label: "All" }, { value: "main", label: "Main" }, { value: "subagent", label: "Subagents" }];

export function AntigravityAnalysis({ theme, host, navigation }: PluginScreenProps) {
  const [filters, setFilters] = useState<AgyFilters>({ range: "30d", scope: "all" });
  const [metric, setMetric] = useState<Metric>("tokens");
  const [sort, setSort] = useState<Metric>("cost");
  const [selected, setSelected] = useState<string>();
  const [width, setWidth] = useState(300);
  const request = useRpc(agyAnalysis);
  const pricing = useSettings(agyPricing);
  const [priceText, setPriceText] = useState<string>();
  const [priceError, setPriceError] = useState<string>();
  const analysis = useQuery({ queryKey: ["agy-analysis", host.id, filters], queryFn: () => request(filters),
    staleTime: 2 * 60_000, placeholderData: (old) => old });
  const results = analysis.data;
  const maximum = Math.max(1, ...results?.intervals.map((row) => value(row, metric) ?? 0) ?? []);
  const focused = results?.intervals.find((row) => row.key === selected) ?? results?.intervals.at(-1);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  const heading = { color: theme.colors.foreground, fontSize: 15, fontWeight: "600" as const };
  return <View style={{ gap: 12 }}>
    <SettingsCard>
      <SettingsSelect label="Time range" value={filters.range} options={ranges}
        onValueChange={(range) => setFilters({ ...filters, range: range as AgyFilters["range"] })} />
      <SettingsSelect label="Conversation scope" value={filters.scope} options={scopes}
        onValueChange={(scope) => setFilters({ ...filters, scope: scope as AgyFilters["scope"] })} />
      <SettingsSelect label="Account" value={filters.account ?? ""} options={[
        { label: "All accounts", value: "" }, ...results?.accounts.map(({ id, label }) => ({ label, value: id })) ?? [],
      ]} onValueChange={(account) => setFilters({ ...filters, account: account || undefined })} />
      <SettingsSelect label="Model" value={filters.model ?? ""} options={[
        { label: "All models", value: "" }, ...results?.models.map(({ key }) => ({ label: key, value: key })) ?? [],
      ]} onValueChange={(model) => setFilters({ ...filters, model: model || undefined })} />
    </SettingsCard>
    {pricing.status === "ready" && <SettingsCard>
      <SettingsAction label="Custom prices per million tokens" actionLabel={priceText === undefined ? "Edit" : "Close"}
        onPress={() => setPriceText(priceText === undefined ? JSON.stringify(pricing.values.overrides ?? {}, null, 2) : undefined)} />
      {priceText !== undefined && <View style={{ gap: 6, padding: 10 }}>
        <Text style={muted}>Use the model ID and its input, cached, and output rates in USD.</Text>
        <TextInput multiline value={priceText} onChangeText={setPriceText} accessibilityLabel="Custom price JSON"
          placeholder={'{"gemini-4-neon":{"input":3,"cached":0.15,"output":15}}'} />
        <SettingsAction label="Apply price overrides" actionLabel="Save" disabled={pricing.saving} onPress={() => {
          try {
            const overrides = rateTable.parse(JSON.parse(priceText));
            setPriceError(undefined);
            void pricing.save({ overrides }, pricing.revision).then(() => void analysis.refetch());
          } catch {
            setPriceError("Enter a price table with model IDs and valid USD rates.");
          }
        }} />
        {priceError && <Text style={{ color: theme.colors.statusDanger }}>{priceError}</Text>}
      </View>}
    </SettingsCard>}
    {analysis.isFetching && <ActivityIndicator color={theme.colors.accent} />}
    {analysis.error && <Text style={{ color: theme.colors.statusDanger }} onPress={() => void analysis.refetch()}>
      {analysis.error.message}
    </Text>}
    {results && <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 7 }}>
        {(Object.keys(names) as Metric[]).map((item) => <Pressable key={item} accessibilityRole="button"
          accessibilityState={{ selected: metric === item }} onPress={() => setMetric(item)}
          style={{ borderRadius: 9, backgroundColor: theme.colors.surface1, minHeight: 56, minWidth: 108,
            flexGrow: 1, padding: 9, borderWidth: 1, borderColor: metric === item ? theme.colors.accent : theme.colors.border }}>
          <Text style={muted}>{names[item]}</Text>
          <Text style={heading}>{reading(value(results.totals, item), item)}</Text>
        </Pressable>)}
      </View>
      {results.intervals.length > 0 && <SettingsCard>
        <View style={{ gap: 6, padding: 12 }}>
          <Text style={heading}>{names[metric]}</Text>
          <View style={{ height: 88, flexDirection: "row", gap: 2, alignItems: "flex-end" }}>
            {results.intervals.map((row) => {
              const amount = value(row, metric);
              return <Pressable key={row.key} accessibilityRole="button"
                accessibilityLabel={row.key + " " + reading(amount, metric)} onPress={() => setSelected(row.key)}
                onHoverIn={() => setSelected(row.key)}
                style={{ flex: 1, minWidth: 2, borderTopLeftRadius: 3, borderTopRightRadius: 3,
                  height: Math.max(2, (amount ?? 0) / maximum * 84),
                  backgroundColor: theme.colors.accent, opacity: focused === row ? 1 : 0.65 }} />;
            })}
          </View>
          {focused && <Text style={muted}>{focused.key} · {reading(value(focused, metric), metric)}</Text>}
        </View>
      </SettingsCard>}
      <SettingsCard>
        <View style={{ gap: 9, padding: 12 }} onLayout={(event) => setWidth(event.nativeEvent.layout.width - 24)}>
          <Text style={heading}>Daily activity</Text>
          <ActivityCalendar theme={theme} report={{ activity: results.daily, daily: [] }} width={width} />
        </View>
      </SettingsCard>
      <SettingsCard>
        <SettingsSelect label="Sort by" value={sort}
          options={Object.entries(names).map(([value, label]) => ({ value, label }))}
          onValueChange={(key) => setSort(key as Metric)} />
        <View style={{ gap: 5, padding: 12 }}>
          <Text style={heading}>Models</Text>
          {[...results.models].sort((a, b) => (value(b, sort) ?? -1) - (value(a, sort) ?? -1)).map((row) =>
            <Pressable key={row.key} accessibilityRole="button" onPress={() => setFilters({
              ...filters, model: filters.model === row.key ? undefined : row.key,
            })} style={{ flexDirection: "row", alignItems: "center", minHeight: 34, gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, flex: 1 }}>{row.key}</Text>
              <Text style={muted}>{reading(value(row, sort), sort)}</Text>
            </Pressable>)}
        </View>
      </SettingsCard>
      <SettingsCard>
        <View style={{ gap: 5, padding: 12 }}>
          <Text style={heading}>Top conversations</Text>
          {[...results.sessions].sort((a, b) => (value(b, sort) ?? -1) - (value(a, sort) ?? -1)).slice(0, 20).map((row) =>
            <Pressable key={row.id} disabled={!row.agentId} accessibilityRole="button"
              onPress={() => row.agentId && navigation?.openAgent({ agentId: row.agentId, serverId: host.id })}
              style={{ flexDirection: "row", alignItems: "center", minHeight: 36, gap: 5 }}>
              <View style={{ flex: 1 }}><Text numberOfLines={1} style={{ color: theme.colors.foreground }}>
                {row.title || row.id}
              </Text><Text style={muted}>{row.key}</Text></View>
              <Text style={muted}>{reading(value(row, sort), sort)}</Text>
            </Pressable>)}
        </View>
      </SettingsCard>
    </>}
  </View>;
}
