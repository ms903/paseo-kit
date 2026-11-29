import { useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginButtonContentProps, type PluginHostProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSelect, TextInput } from "@getpaseo/plugin/client/ui";
import { modelCatalog, orchestratorEdit, selectPreset } from "../shared/orchestrator";
import { sessionAccount, SYSTEM } from "../shared/accounts";
import { messages } from "./messages";

export function OrchestratorEditor({ host, theme, accountId, initiallyOpen = false }: PluginHostProps & {
  accountId?: string; initiallyOpen?: boolean;
}) {
  const { t } = useTranslation(messages);
  const rpc = useRpc(orchestratorEdit);
  const readModels = useRpc(modelCatalog);
  const [open, setOpen] = useState(initiallyOpen);
  const [planner, setPlanner] = useState<string>();
  const [executor, setExecutor] = useState<string>();
  const selected = useQuery({
    queryKey: ["kit-agy-orchestrator", host.id, accountId],
    queryFn: () => rpc({ accountId }),
    enabled: open,
  });
  const catalog = useQuery({
    queryKey: ["kit-agy-models", host.id, accountId], queryFn: () => readModels({ accountId }), enabled: open, staleTime: 10 * 60_000, retry: false,
  });
  const ids = catalog.data?.models.map(({ id }) => id) ?? [];
  const presets = (["balanced", "quality"] as const).flatMap((name) => {
    const value = selectPreset(ids, name);
    return value ? [{ name, value }] : [];
  });
  const change = useMutation({
    mutationFn: (patch: { choice?: { planner: string | null; executor: string | null }; inherit?: boolean }) => rpc({ accountId, ...patch }),
    onSuccess: () => { setPlanner(undefined); setExecutor(undefined); void selected.refetch(); },
  });
  return <SettingsCard>
    <SettingsAction label={t("orchestrator")} actionLabel={open ? t("cancel") : t("settings")} onPress={() => setOpen(!open)} />
    {open && <View style={{ padding: 10, gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{t("orchestratorHint")}</Text>
      <SettingsAction label={t("checkModels")} actionLabel={t("refresh")} disabled={catalog.isFetching}
        onPress={() => void catalog.refetch()} />
      {catalog.error && <Text style={{ color: theme.colors.statusDanger }}>{catalog.error.message}</Text>}
      {selected.data && <>
        {presets.length > 0 && <SettingsSelect label={t("preset")} value="" options={[
          { value: "", label: t("choosePreset") }, ...presets.map(({ name }) => ({ value: name, label: t(name) })),
        ]} onValueChange={(name) => {
          const match = presets.find((entry) => entry.name === name);
          if (match) {
            setPlanner(match.value.planner ?? "");
            setExecutor(match.value.executor ?? "");
          }
        }} />}

        {(["planner", "executor"] as const).map((role) => {
          const value = (role === "planner" ? planner : executor) ?? selected.data[role] ?? "";
          const set = role === "planner" ? setPlanner : setExecutor;
          return catalog.data ? <SettingsSelect key={role} label={t(role)} value={value} options={[
            { label: t("orchestratorDefault"), value: "" },
            ...(value && !ids.includes(value) ? [{ label: value + " · " + t("incompatibleModel"), value }] : []),
            ...catalog.data.models.map(({ id, label }) => ({ value: id, label })),
          ]} onValueChange={set} /> : <TextInput key={role} value={value} accessibilityLabel={t(role)}
            placeholder={t(role)} onChangeText={set} />;
        })}
        <SettingsAction label={t("orchestrator")} actionLabel={t("save")} onPress={() => change.mutate({ choice: {
          planner: (planner ?? selected.data?.planner ?? "").trim() || null,
          executor: (executor ?? selected.data?.executor ?? "").trim() || null,
        } })} disabled={change.isPending} />
        <SettingsAction label={t("orchestratorDefault")} actionLabel={t("orchestratorDefault")} disabled={change.isPending}
          onPress={() => change.mutate({ choice: { planner: null, executor: null } })} />
        {accountId && accountId !== SYSTEM && <SettingsAction label={t("inheritGlobal")} actionLabel={t("apply")}
          disabled={change.isPending || selected.data.inherited} onPress={() => change.mutate({ inherit: true })} />}
      </>}
      {(selected.error || change.error) && <Text style={{ color: theme.colors.statusDanger }}>{(selected.error ?? change.error)?.message}</Text>}
    </View>}
  </SettingsCard>;
}

export function OrchestratorPopover(props: PluginButtonContentProps) {
  const status = useRpc(sessionAccount);
  const agentId = props.context === "agent" ? props.agentId : undefined;
  const session = useQuery({
    queryKey: ["kit-agy-account", props.host.id, agentId], enabled: !!agentId,
    queryFn: () => status({ agentId: agentId! }),
  });
  if (session.error) return <Text style={{ color: props.theme.colors.statusDanger }}>{session.error.message}</Text>;
  return session.data ? <OrchestratorEditor key={props.host.id + ":" + session.data.effective}
    {...props} accountId={session.data.effective} initiallyOpen /> : null;
}
