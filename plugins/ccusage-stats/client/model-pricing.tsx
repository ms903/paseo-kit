import type { PluginTheme } from "@getpaseo/plugin";
import { useSettings } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsSection, SettingsSelect, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View, type PressableStateCallbackType } from "react-native";
import { agyPricing, rateTable, type AgyRates } from "../shared/pricing";
import { invalidateUsagePricingQueries, USAGE_REPORT_KEY, useReadUsage } from "./data";
import { formatTokens } from "./format";
import { useUsageMessages, type UsageMessageKey } from "./messages";
import { toneColors } from "./tremor/blocks";
import { kit } from "./ui-kit";

type HoverState = PressableStateCallbackType & { hovered?: boolean };

const baseFields = [
  ["input", "rateInput"],
  ["cached", "rateCached"],
  ["cacheWrite", "rateCacheWrite"],
  ["output", "rateOutput"],
] as const satisfies readonly (readonly [string, UsageMessageKey])[];

const longFields = [
  ["longContextThreshold", "longThreshold"],
  ["longInput", "longInput"],
  ["longCached", "longCached"],
  ["longCacheWrite", "longCacheWrite"],
  ["longOutput", "longOutput"],
] as const satisfies readonly (readonly [string, UsageMessageKey])[];

const allFieldKeys = [...baseFields, ...longFields].map(([key]) => key);

function hasLongTier(entry: AgyRates[string] | undefined): boolean {
  if (!entry) return false;
  return (
    entry.longContextThreshold !== undefined ||
    entry.longInput !== undefined ||
    entry.longCached !== undefined ||
    entry.longCacheWrite !== undefined ||
    entry.longOutput !== undefined
  );
}

export function ModelPricingSettings({
  theme,
  hostId,
  compact,
}: {
  theme: PluginTheme;
  hostId: string;
  compact: boolean;
}) {
  const { t } = useUsageMessages();
  const settings = useSettings(agyPricing);
  const queryClient = useQueryClient();
  const toast = useToast();
  const readUsage = useReadUsage(hostId);
  const reportQuery = useQuery({
    queryKey: [...USAGE_REPORT_KEY, hostId],
    queryFn: () => readUsage(false),
    staleTime: 2 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const report = reportQuery.data && !("status" in reportQuery.data) ? reportQuery.data : undefined;

  const [model, setModel] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [showLongTier, setShowLongTier] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stored = settings.status === "ready" ? (settings.values.overrides ?? {}) : {};
  const unpricedModels = useMemo(
    () => (report?.unpricedModels ?? []).filter((name) => !stored[name]),
    [report?.unpricedModels, stored],
  );
  const knownOptions = useMemo(
    () => [...new Set([...Object.keys(stored), ...(report?.unpricedModels ?? []), ...(report?.knownModels ?? [])])].sort(),
    [stored, report?.unpricedModels, report?.knownModels],
  );
  const configuredEntries = useMemo(
    () => Object.entries(stored).sort(([a], [b]) => a.localeCompare(b)),
    [stored],
  );

  if (settings.status === "loading") return null;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title={t("customPricingSection")} testID="usage-custom-model-pricing">
        <SettingsCard>
          <SettingsAction
            label={t("pricingSaveError")}
            hint={settings.error}
            actionLabel={t("tryAgain")}
            onPress={() => void settings.reload()}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const selectModel = (name: string) => {
    setModel(name);
    const existing = stored[name];
    setInputs(
      existing
        ? Object.fromEntries(Object.entries(existing).map(([key, value]) => [key, String(value)]))
        : {},
    );
    if (hasLongTier(existing)) setShowLongTier(true);
    setError(null);
  };

  const commitOverrides = async (overrides: AgyRates, toastMessage?: string) => {
    setError(null);
    const ok = await settings.save({ overrides }, settings.revision);
    if (!ok) {
      setError(settings.saveError ?? t("pricingSaveError"));
      return;
    }
    invalidateUsagePricingQueries(queryClient);
    if (toastMessage) toast.show(toastMessage);
  };

  const handleSave = () => {
    const trimmed = model.trim();
    if (!trimmed) {
      setError(t("pricingInvalidError"));
      return;
    }
    const candidate: Record<string, number> = {};
    for (const key of allFieldKeys) {
      const raw = inputs[key]?.trim() ?? "";
      if (!raw) continue;
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        setError(t("pricingInvalidError"));
        return;
      }
      candidate[key] = value;
    }
    const parsed = rateTable.safeParse({ [trimmed]: candidate });
    if (!parsed.success) {
      setError(t("pricingInvalidError"));
      return;
    }
    void commitOverrides(
      { ...stored, ...parsed.data },
      t("pricingSavedToast", { model: trimmed }),
    );
  };

  const handleReset = (targetModel: string) => {
    const next = { ...stored };
    delete next[targetModel];
    if (model.trim() === targetModel) {
      setInputs({});
    }
    void commitOverrides(next, t("pricingResetToast", { model: targetModel }));
  };

  const [amberInk, amberTint] = toneColors(theme, "amber");
  const inputStyle = {
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: kit(theme).c.lineSoft,
    backgroundColor: kit(theme).c.well,
    color: theme.colors.foreground,
    fontSize: compact ? 16 : 13,
    fontVariant: ["tabular-nums" as const],
  };
  const trimmedModel = model.trim();

  return (
    <SettingsSection title={t("customPricingSection")} testID="usage-custom-model-pricing">
      <View style={{ gap: 12 }}>
        <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.foregroundMuted }}>
          {t("customPricingHint")}
        </Text>

        {unpricedModels.length > 0 ? (
          <View
            testID="usage-unpriced-models-callout"
            style={{
              gap: 8,
              padding: 12,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: kit(theme).tone("warning").line,
              backgroundColor: kit(theme).tone("warning").soft,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon name="Tags" size={14} color={amberInk} />
              <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.foreground, flexShrink: 1 }}>
                {t("unpricedModelsCallout")}
              </Text>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {unpricedModels.map((name) => {
                const active = trimmedModel === name;
                return (
                  <Pressable
                    key={name}
                    testID={`usage-unpriced-pill-${name}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => selectModel(name)}
                    style={({ hovered, pressed }: HoverState) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      minHeight: 30,
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: active ? theme.colors.accent : kit(theme).tone("warning").line,
                      backgroundColor: active
                        ? kit(theme).tone("accent").soft
                        : pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : kit(theme).c.raised,
                    })}
                  >
                    <Text style={{ fontSize: 12, fontWeight: "500", color: active ? theme.colors.foreground : amberInk }}>
                      {name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}

        <SettingsCard>
          <SettingsSelect
            label={t("selectKnownModel")}
            value={knownOptions.includes(trimmedModel) ? trimmedModel : ""}
            options={[
              { label: t("customModelOption"), value: "" },
              ...knownOptions.map((value) => ({ label: value, value })),
            ]}
            disabled={settings.saving}
            onValueChange={selectModel}
          />
          <View style={{ padding: 14, gap: 12 }}>
            <View style={{ gap: 5 }}>
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foregroundMuted }}>
                {t("modelIdLabel")}
              </Text>
              <TextInput
                testID="usage-pricing-model-id"
                accessibilityLabel={t("modelIdLabel")}
                placeholder={t("modelIdPlaceholder")}
                placeholderTextColor={kit(theme).c.faint}
                autoCapitalize="none"
                autoCorrect={false}
                value={model}
                onChangeText={(next) => {
                  setModel(next);
                  setError(null);
                }}
                style={inputStyle}
              />
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
              {baseFields.map(([key, labelKey]) => {
                const label = t(labelKey);
                return (
                  <View key={key} style={{ flexBasis: compact ? "100%" : "46%", flexGrow: 1, minWidth: 132, gap: 5 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>{label}</Text>
                    <TextInput
                      testID={`usage-pricing-${key}`}
                      accessibilityLabel={label}
                      placeholder="0.00"
                      placeholderTextColor={kit(theme).c.faint}
                      keyboardType="decimal-pad"
                      value={inputs[key] ?? ""}
                      onChangeText={(value) => {
                        setInputs((prev) => ({ ...prev, [key]: value }));
                        setError(null);
                      }}
                      style={inputStyle}
                    />
                  </View>
                );
              })}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showLongTier }}
              onPress={() => setShowLongTier((open) => !open)}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 32 }}
            >
              <Text style={{ fontSize: 12, fontWeight: "500", color: theme.colors.foregroundMuted }}>
                {t("longContextToggle")}
              </Text>
              <Icon name={showLongTier ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
            </Pressable>

            {showLongTier ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {longFields.map(([key, labelKey]) => {
                  const label = t(labelKey);
                  const isThreshold = key === "longContextThreshold";
                  return (
                    <View key={key} style={{ flexBasis: compact ? "100%" : "46%", flexGrow: 1, minWidth: 132, gap: 5 }}>
                      <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>{label}</Text>
                      <TextInput
                        testID={`usage-pricing-${key}`}
                        accessibilityLabel={label}
                        placeholder={isThreshold ? "200000" : "0.00"}
                        placeholderTextColor={kit(theme).c.faint}
                        keyboardType={isThreshold ? "number-pad" : "decimal-pad"}
                        value={inputs[key] ?? ""}
                        onChangeText={(value) => {
                          setInputs((prev) => ({ ...prev, [key]: value }));
                          setError(null);
                        }}
                        style={inputStyle}
                      />
                    </View>
                  );
                })}
              </View>
            ) : null}

            {error ? (
              <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: kit(theme).tone("danger").fg }}>
                {error}
              </Text>
            ) : null}

            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Pressable
                testID="usage-pricing-save"
                accessibilityRole="button"
                accessibilityState={{ busy: settings.saving, disabled: settings.saving || !trimmedModel }}
                disabled={settings.saving || !trimmedModel}
                onPress={handleSave}
                style={({ hovered, pressed }: HoverState) => ({
                  minHeight: 34,
                  paddingHorizontal: 14,
                  borderRadius: 7,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: theme.colors.accent,
                  opacity: settings.saving || !trimmedModel ? 0.45 : hovered || pressed ? 0.9 : 1,
                })}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.accentForeground }}>
                  {settings.saving ? t("savingModelRate") : t("saveModelRate")}
                </Text>
              </Pressable>

              {trimmedModel && stored[trimmedModel] ? (
                <Pressable
                  testID="usage-pricing-reset-current"
                  accessibilityRole="button"
                  disabled={settings.saving}
                  onPress={() => handleReset(trimmedModel)}
                  style={({ hovered, pressed }: HoverState) => ({
                    minHeight: 34,
                    paddingHorizontal: 12,
                    borderRadius: 7,
                    borderWidth: 1,
                    borderColor: kit(theme).c.lineSoft,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : kit(theme).c.well,
                    opacity: settings.saving ? 0.45 : 1,
                  })}
                >
                  <Text style={{ fontSize: 12, color: theme.colors.foreground }}>{t("resetModelRate")}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </SettingsCard>

        {configuredEntries.length > 0 ? (
          <SettingsCard testID="usage-configured-overrides">
            <View style={{ padding: 14, gap: 10 }}>
              <Text style={{ fontSize: 13, fontWeight: "600", color: theme.colors.foreground }}>
                {t("configuredOverrides")}
              </Text>
              {configuredEntries.map(([name, rates], index) => {
                const summaryParts = [
                  t("overrideSummary", {
                    input: rates.input,
                    cached: rates.cached,
                    output: rates.output,
                  }),
                  rates.cacheWrite !== undefined ? `${t("cacheWrite")} $${rates.cacheWrite}` : null,
                  rates.longContextThreshold !== undefined ? `>${formatTokens(rates.longContextThreshold)}` : null,
                ].filter(Boolean);
                return (
                  <View
                    key={name}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      paddingTop: index > 0 ? 10 : 0,
                      borderTopWidth: index > 0 ? 1 : 0,
                      borderTopColor: kit(theme).c.lineSoft,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                      <Text style={{ fontSize: 12, fontWeight: "600", color: theme.colors.foreground }}>{name}</Text>
                      <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"] }}>
                        {summaryParts.join(" · ")}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Pressable
                        accessibilityRole="button"
                        disabled={settings.saving}
                        onPress={() => selectModel(name)}
                        style={({ hovered, pressed }: HoverState) => ({
                          minHeight: 30,
                          paddingHorizontal: 10,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: kit(theme).c.lineSoft,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : kit(theme).c.well,
                        })}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "500", color: theme.colors.foreground }}>
                          {t("editOverride")}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        disabled={settings.saving}
                        onPress={() => handleReset(name)}
                        style={({ hovered, pressed }: HoverState) => ({
                          minHeight: 30,
                          paddingHorizontal: 10,
                          borderRadius: 6,
                          borderWidth: 1,
                          borderColor: kit(theme).c.lineSoft,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: pressed ? kit(theme).c.press : hovered ? kit(theme).c.hover : kit(theme).c.well,
                        })}
                      >
                        <Text style={{ fontSize: 11, color: theme.colors.foregroundMuted }}>
                          {t("removeOverride")}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          </SettingsCard>
        ) : null}
      </View>
    </SettingsSection>
  );
}
