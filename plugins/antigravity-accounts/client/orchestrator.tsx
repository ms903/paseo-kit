import { useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRpc, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, TextInput } from "@getpaseo/plugin/client/ui";
import { orchestratorEdit } from "../shared/orchestrator";
import { messages } from "./messages";

export function OrchestratorEditor({ host, theme, accountId }: PluginHostProps & { accountId?: string }) {
  const { t } = useTranslation(messages);
  const rpc = useRpc(orchestratorEdit);
  const [open, setOpen] = useState(false);
  const [planner, setPlanner] = useState<string>();
  const [executor, setExecutor] = useState<string>();
  const selected = useQuery({
    queryKey: ["kit-agy-orchestrator", host.id, accountId],
    queryFn: () => rpc({ accountId }),
    enabled: open,
  });
  const change = useMutation({
    mutationFn: (choice: { planner: string | null; executor: string | null }) => rpc({ accountId, choice }),
    onSuccess: () => { setPlanner(undefined); setExecutor(undefined); void selected.refetch(); },
  });
  return <SettingsCard>
    <SettingsAction label={t("orchestrator")} actionLabel={open ? t("cancel") : t("settings")} onPress={() => setOpen(!open)} />
    {open && <View style={{ padding: 10, gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted }}>{t("orchestratorHint")}</Text>
      {selected.data && <>
        <TextInput value={planner ?? selected.data.planner ?? ""} accessibilityLabel={t("planner")}
          placeholder={t("planner")} onChangeText={setPlanner} />
        <TextInput value={executor ?? selected.data.executor ?? ""} accessibilityLabel={t("executor")}
          placeholder={t("executor")} onChangeText={setExecutor} />
        <SettingsAction label={t("orchestrator")} actionLabel={t("save")} onPress={() => change.mutate({
          planner: (planner ?? selected.data?.planner ?? "").trim() || null,
          executor: (executor ?? selected.data?.executor ?? "").trim() || null,
        })} disabled={change.isPending} />
        <SettingsAction label={t("orchestratorDefault")} actionLabel={t("orchestratorDefault")} disabled={change.isPending}
          onPress={() => change.mutate({ planner: null, executor: null })} />
      </>}
      {(selected.error || change.error) && <Text style={{ color: theme.colors.statusDanger }}>{(selected.error ?? change.error)?.message}</Text>}
    </View>}
  </SettingsCard>;
}
