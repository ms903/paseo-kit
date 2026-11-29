import { useState } from "react";
import { Text, View } from "react-native";
import { useSettings, type PluginHostProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { agyPricing, rateTable, type AgyRates } from "../shared/agy-analysis";

const fields = [
  ["input", "Input"], ["cached", "Cached input"], ["output", "Output"],
  ["longContextThreshold", "Long-context threshold (tokens)"], ["longInput", "Long-context input"],
  ["longCached", "Long-context cached input"], ["longOutput", "Long-context output"],
] as const;

export function AgyPricingEditor({ theme, models, onSaved }: Pick<PluginHostProps, "theme"> & {
  models: readonly string[]; onSaved(): void;
}) {
  const settings = useSettings(agyPricing);
  const [open, show] = useState(false);
  const [model, setModel] = useState("");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  if (settings.status !== "ready") return null;
  const stored = settings.values.overrides ?? {};
  const options = [...new Set([...Object.keys(stored), ...models])].sort();
  const select = (name: string) => {
    setModel(name);
    setInputs(Object.fromEntries(Object.entries(stored[name] ?? {}).map(([key, value]) => [key, String(value)])));
    setError(undefined);
  };
  async function commit(overrides: AgyRates) {
    if (settings.status !== "ready") return;
    setError(undefined);
    try {
      await settings.save({ overrides }, settings.revision);
      onSaved();
    } catch {
      setError("Could not save pricing. Reload the current values and retry.");
    }
  }
  return <SettingsCard>
    <SettingsAction label="API pricing" hint="USD per million tokens" actionLabel={open ? "Close" : "Edit"}
      onPress={() => show(!open)} />
    {open && <View style={{ padding: 12, gap: 9 }}>
      <SettingsSelect label="Model" value={options.includes(model) ? model : ""}
        options={[{ label: "New model", value: "" }, ...options.map((value) => ({ value, label: value }))]} onValueChange={select} />
      <TextInput accessibilityLabel="Model ID" placeholder="Model ID" autoCapitalize="none"
        value={model} onChangeText={setModel} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {fields.map(([key, label]) => <View key={key} style={{ flexBasis: "44%", flexGrow: 1, minWidth: 112, gap: 4 }}>
          <Text style={{ fontSize: 12, color: theme.colors.foregroundMuted }}>{label}</Text>
          <TextInput accessibilityLabel={label} keyboardType="decimal-pad" value={inputs[key] ?? ""}
            onChangeText={(input) => setInputs({ ...inputs, [key]: input })} />
        </View>)}
      </View>
      <SettingsAction label="Custom rates" actionLabel="Save" disabled={settings.saving || !model.trim()} onPress={() => {
        const result = rateTable.safeParse({ [model.trim()]: Object.fromEntries(fields.flatMap(([key]) => {
          const raw = inputs[key]?.trim();
          return raw ? [[key, Number(raw)]] : [];
        })) });
        if (result.success) void commit({ ...stored, ...result.data });
        else setError("Enter a model ID and valid USD rates for input, cached input, and output.");
      }} />
      {!!stored[model] && <SettingsAction label="Reset this model" actionLabel="Use defaults" disabled={settings.saving}
        onPress={() => {
          const next = { ...stored };
          delete next[model];
          setInputs({});
          void commit(next);
        }} />}
      {error && <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.statusDanger }}>{error}</Text>}
    </View>}
  </SettingsCard>;
}
