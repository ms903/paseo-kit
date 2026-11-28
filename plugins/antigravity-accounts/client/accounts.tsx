import { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useComposer, useRpc, useSettings, useTranslation, type PluginHostProps, type PluginPopoverProps,
  type PluginScreenProps, type PluginSidebarItemProps, type PluginSurfaceProps,
  type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, Select, SettingsAction, SettingsCard, SettingsSelect,
  SettingsSwitch, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { ACCOUNT, assigned, cancelLogin, display, edit, finishLogin, isAgy, list, login, migrate, quota, recover, sessionAccount, sessionSwitch, startLogin, SYSTEM,
  type LoginProblem } from "../shared/accounts";
import { OrchestratorEditor } from "./orchestrator";
import { messages } from "./messages";

type Entry = RpcOutput<typeof list>["entries"][number];
type Theme = PluginHostProps["theme"];
const queryKey = (host: string) => ["kit-agy-accounts", host] as const;
const selectable = (account: Entry) => account.availability === "ready" || account.availability === "system";
const loginMessages = {
  "invalid-code": "loginInvalidCode",
  "different-attempt": "loginDifferentAttempt",
  "code-rejected": "loginCodeRejected",
  "google-rejected": "loginGoogleRejected",
  dns: "loginDns",
  proxy: "loginProxy",
  tls: "loginTls",
  connection: "loginConnection",
  "timed-out": "loginTimeout",
  "credentials-not-saved": "loginCredentials",
  "cli-failed": "loginCliFailed",
} as const satisfies Record<LoginProblem["issue"], string>;

function useAccounts(hostId: string) {
  const rpc = useRpc(list);
  return useQuery({ queryKey: queryKey(hostId), queryFn: () => rpc({}), staleTime: 10_000 });
}

function Action({ text, onPress, theme, disabled = false }: {
  text: string; onPress(): void; theme: Theme; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 36, paddingHorizontal: 12, paddingVertical: 8, justifyContent: "center",
      borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border,
      backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1, opacity: disabled ? 0.45 : 1 })}>
    <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{text}</Text>
  </Pressable>;
}

function Quotas({ value, theme }: { value: Entry["quota"]; theme: Theme }) {
  const { t, locale } = useTranslation(messages);
  if (!value) return <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t("noQuota")}</Text>;
  return <View style={{ gap: 9 }}>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
      {[value.plan, t("history", { time: new Date(value.observedAt).toLocaleString(locale) })].filter(Boolean).join(" · ")}
    </Text>
    {value.windows.map((bucket) => (
      <View key={bucket.pool + "." + bucket.id} style={{ gap: 4 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 5 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{bucket.pool} · {bucket.label}</Text>
          <Text style={{ color: theme.colors.foreground, fontVariant: ["tabular-nums"], fontSize: 13 }}>
            {bucket.remaining === null ? "—" : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(bucket.remaining)}
          </Text>
        </View>
        <View style={{ height: 4, borderRadius: 3, backgroundColor: theme.colors.surface2 }}>
          <View style={{ height: 4, borderRadius: 3, backgroundColor: theme.colors.accent,
            width: `${(bucket.remaining ?? 0) * 100}%` }} />
        </View>
        {bucket.resetAt && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          {new Date(bucket.resetAt).toLocaleString(locale)}
        </Text>}
      </View>
    ))}
  </View>;
}

const actionRow = { flexDirection: "row", flexWrap: "wrap", gap: 6 } as const;
const SAMPLE_QUOTA = { observedAt: "2026-01-01T00:00:00Z", plan: null,
  windows: [{ id: "gemini-5h", pool: "Gemini", label: "5H", period: "5h", remaining: null, resetAt: null }] };

function EditEntry({ theme, initial, onSave, onCancel, busy }: {
  theme: Theme; initial: Entry | null; onSave(label: string, note: string): void; onCancel(): void; busy: boolean;
}) {
  const { t } = useTranslation(messages);
  const [label, setLabel] = useState(initial?.label ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  return <View style={{ gap: 8 }}>
    <TextInput value={label} onChangeText={setLabel} accessibilityLabel={t("name")} placeholder={t("name")} maxLength={40} />
    {initial && <TextInput value={note} onChangeText={setNote} accessibilityLabel={t("note")} placeholder={t("note")} maxLength={80} />}
    <View style={actionRow}>
      <Action theme={theme} text={t("save")} disabled={busy || !label.trim()} onPress={() => onSave(label, note)} />
      <Action theme={theme} text={t("cancel")} onPress={onCancel} />
    </View>
  </View>;
}

export function AccountsScreen({ theme, host, layout, navigation, params }: PluginSurfaceProps & { params?: PluginScreenProps["params"] }) {
  const { t } = useTranslation(messages);
  const data = useAccounts(host.id);
  const settings = useSettings(display);
  const save = useRpc(edit);
  const loginRpc = useRpc(login);
  const start = useRpc(startLogin);
  const finish = useRpc(finishLogin);
  const cancel = useRpc(cancelLogin);
  const [pendingLogin, setPendingLogin] = useState<RpcOutput<typeof startLogin>>();
  const [loginCode, setLoginCode] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const lookup = useRpc(assigned);
  const moveSessions = useRpc(migrate);
  const recoverRpc = useRpc(recover);
  const [transfer, setTransfer] = useState<string>();
  const [recoverFrom, setRecoverFrom] = useState<string>();
  const query = useQueryClient();
  const toast = useToast();
  const [edited, setEdited] = useState<string | null>(null);
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [snapshotText, setSnapshotText] = useState("");
  const [command, setCommand] = useState<string | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const state = data.data;
  const sessions = useQuery({
    queryKey: ["kit-agy-sessions", host.id, expanded],
    queryFn: () => lookup({ accountId: expanded! }),
    enabled: !!expanded,
  });
  const mutation = useMutation({
    mutationFn: (input: RpcInput<typeof edit>) => save(input),
    onSuccess: (result) => {
      query.setQueryData(queryKey(host.id), result);
      setEdited(null);
      setSnapshotId(null);
      setRemove(null);
    },
    onError: (error) => toast.error(String(error.message)),
  });
  const copy = (value: string) => void copyText(value).then(() => toast.show(t("copied"), { variant: "success" }), (error) => toast.error(String(error)));
  const saveQuota = (accountId: string) => {
    try {
      mutation.mutate({ action: "quota", accountId, snapshot: quota.parse(JSON.parse(snapshotText)) });
    } catch (error) {
      toast.error(error instanceof SyntaxError ? error.message : t("snapshotHint"));
    }
  };
  const options = state?.entries.filter(selectable).map((entry) => ({ label: entry.label, value: entry.id })) ?? [];
  const caption = { color: theme.colors.foregroundMuted, fontSize: 13 };
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: layout.compact ? 14 : 24, alignItems: "center" }}>
    <View style={{ width: "100%", maxWidth: 740, gap: 14 }}>
      <View style={actionRow}>
        <Action theme={theme} text={t("add")} onPress={() => setEdited("new")} />
        <Action theme={theme} text={t("refresh")} onPress={() => void data.refetch()} disabled={data.isFetching} />
      </View>
      {params?.agentId && <SwitchOptions host={host} theme={theme} layout={layout} agentId={params.agentId} />}
      {data.error && <Text style={caption}>{data.error.message}</Text>}
      {edited === "new" && <EditEntry theme={theme} initial={null} busy={mutation.isPending} onCancel={() => setEdited(null)}
        onSave={(label) => mutation.mutate({ action: "add", label })} />}
      {state && <SettingsCard>
        <SettingsSelect label={t("default")} value={state.defaultId} options={[{ label: t("auto"), value: "auto" }, ...options]}
          onValueChange={(accountId) => mutation.mutate({ action: "default", accountId })} disabled={mutation.isPending} />
        {settings.status === "ready" && <SettingsSwitch label={t("showShortcut")} value={settings.values.showQuotaShortcut}
          disabled={settings.saving} onValueChange={(showQuotaShortcut) => void settings.save({ showQuotaShortcut }, settings.revision)} />}
      </SettingsCard>}
      <OrchestratorEditor host={host} theme={theme} layout={layout} />
      {pendingLogin && <SettingsCard>
        <View style={{ padding: 12, gap: 9 }}>
          <Action theme={theme} text={t("openGoogle")} onPress={() => void Linking.openURL(pendingLogin.url)
            .catch((error) => toast.error(String(error)))} />
          <TextInput autoCapitalize="none" autoCorrect={false} secureTextEntry value={loginCode} onChangeText={setLoginCode}
            maxLength={4096} accessibilityLabel={t("loginCode")} placeholder={t("loginCode")} />
          <View style={actionRow}>
            <Action theme={theme} text={t("completeLogin")} disabled={signingIn || !loginCode.trim()} onPress={() => {
              setSigningIn(true);
              setLoginCode("");
              void finish({ id: pendingLogin.id, code: loginCode.trim() }).then((result) => {
                if (!result.ok) {
                  if (result.issue !== "different-attempt" && result.issue !== "invalid-code") setPendingLogin(undefined);
                  toast.error(t(loginMessages[result.issue]));
                  return;
                }
                setPendingLogin(undefined);
                void data.refetch();
              }, (error) => {
                setPendingLogin(undefined);
                toast.error(error instanceof Error ? error.message : t("loginRestart"));
              }).finally(() => setSigningIn(false));
            }} />
            <Action theme={theme} text={t("cancel")} disabled={signingIn} onPress={() => {
              void cancel({ id: pendingLogin.id }).catch(() => {});
              setPendingLogin(undefined);
              setLoginCode("");
            }} />
          </View>
        </View>
      </SettingsCard>}
      {command && <SettingsCard>
        <View style={{ padding: 12, gap: 9 }}>
          <Text style={caption}>{t("loginHint")}</Text>
          <View style={actionRow}>
            <Action theme={theme} text={t("copy")} onPress={() => copy(command)} />
            <Action theme={theme} text={t("cancel")} onPress={() => setCommand(null)} />
          </View>
        </View>
      </SettingsCard>}
      {state?.entries.map((account, index) => <SettingsCard key={account.id}>
        <View style={{ padding: 14, gap: 10 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "600" }}>{account.label}</Text>
          <Text style={caption}>{[account.note, t(account.availability)].filter(Boolean).join(" · ")}</Text>
          <Quotas theme={theme} value={account.quota} />
          {edited === account.id && <EditEntry theme={theme} initial={account} busy={mutation.isPending}
            onCancel={() => setEdited(null)} onSave={(label, note) => mutation.mutate({ action: "rename", accountId: account.id, label, note })} />}
          {snapshotId === account.id && <View style={{ gap: 6 }}>
            <Text style={caption}>{t("snapshotHint")}</Text>
            <TextInput multiline accessibilityLabel={t("snapshot")} value={snapshotText} onChangeText={setSnapshotText} />
            <View style={actionRow}>
              <Action theme={theme} text={t("save")} disabled={mutation.isPending} onPress={() => saveQuota(account.id)} />
              <Action theme={theme} text={t("snapshotCopy")} onPress={() => copy(JSON.stringify(SAMPLE_QUOTA, null, 2))} />
              <Action theme={theme} text={t("cancel")} onPress={() => setSnapshotId(null)} />
            </View>
          </View>}
          {remove === account.id && <View style={{ gap: 6 }}>
            <Text style={caption}>{t("removeHint")}</Text>
            <View style={actionRow}>
              <Action theme={theme} text={t("remove")} disabled={mutation.isPending} onPress={() => mutation.mutate({ action: "remove", accountId: account.id })} />
              <Action theme={theme} text={t("cancel")} onPress={() => setRemove(null)} />
            </View>
          </View>}
          <View style={actionRow}>
            <Action theme={theme} text={t("edit")} onPress={() => setEdited(account.id)} />
            {account.id !== SYSTEM && state.canPrepareLogin && <Action theme={theme} text={t("guiLogin")}
              disabled={signingIn || !!pendingLogin} onPress={() => {
                setSigningIn(true);
                setLoginCode("");
                setCommand(null);
                void start({ accountId: account.id }).then(setPendingLogin, (error) =>
                  toast.error(String(error))).finally(() => setSigningIn(false));
              }} />}
            <Action theme={theme} text={t("login")} disabled={signingIn || !!pendingLogin}
              onPress={() => void loginRpc({ accountId: account.id }).then(
                ({ command }) => setCommand(command), (error) => toast.error(String(error)))} />
            <Action theme={theme} text={t("snapshot")} onPress={() => {
              setSnapshotText(JSON.stringify(account.quota ?? SAMPLE_QUOTA, null, 2));
              setSnapshotId(account.id);
            }} />
            <Action theme={theme} text={t("sessions")} onPress={() => setExpanded(expanded === account.id ? null : account.id)} />
            <Action theme={theme} text={t("moveUp")} disabled={index === 0} onPress={() =>
              mutation.mutate({ action: "move", accountId: account.id, by: -1 })} />
            <Action theme={theme} text={t("moveDown")} disabled={index === state.entries.length - 1} onPress={() =>
              mutation.mutate({ action: "move", accountId: account.id, by: 1 })} />
            {account.id !== SYSTEM && <Action theme={theme} text={t("remove")} onPress={() => setRemove(account.id)} />}
          </View>
          {account.availability === "ready" && <OrchestratorEditor host={host} theme={theme} layout={layout} accountId={account.id} />}
          {account.id !== SYSTEM && <View style={actionRow}>
            <Action theme={theme} text={t("recover")} disabled={recoverFrom !== undefined} onPress={() => {
              setRecoverFrom(account.id);
              void recoverRpc({ accountId: account.id }).then(
                ({ folder }) => folder ? copy(folder) : toast.show(t("nothingToRecover")),
                (error) => toast.error(String(error)),
              ).finally(() => setRecoverFrom(undefined));
            }} />
          </View>}
          {expanded === account.id && <View style={{ gap: 6 }}>
            {sessions.data?.entries.map((session) => <Action theme={theme} key={session.id} text={session.title || session.id}
              onPress={() => navigation?.openAgent({ agentId: session.id, serverId: host.id })} />)}
            {sessions.data?.entries.length === 0 && <Text style={caption}>{t("noSessions")}</Text>}
            {!!sessions.data?.entries.length && <SettingsCard>
              <SettingsSelect label={t("moveSessions")} value={transfer ?? ""} options={[
                { label: t("choose"), value: "" }, ...options.filter((option) => option.value !== account.id),
              ]} onValueChange={setTransfer} />
              {transfer && <View style={{ ...actionRow, padding: 8 }}>
                {(["on-open", "closed", "now"] as const).map((mode) => <Action theme={theme} key={mode}
                  text={t(mode === "on-open" ? "queue" : mode === "closed" ? "moveClosed" : "now")}
                  onPress={() => void moveSessions({ from: account.id, to: transfer, mode }).then(
                    ({ changed, skipped }) => toast.show(t("transferResult", { changed, skipped })),
                    (error) => toast.error(String(error)),
                  ).finally(() => void sessions.refetch())} />)}
              </View>}
            </SettingsCard>}
            {sessions.error && <Text style={caption}>{sessions.error.message}</Text>}
          </View>}
        </View>
      </SettingsCard>)}
    </View>
  </ScrollView>;
}

export function DraftAccount({ host }: PluginHostProps) {
  const { t } = useTranslation(messages);
  const composer = useComposer();
  const eligible = composer.context !== "agent" && isAgy(composer.agent.provider);
  const rpc = useRpc(list);
  const state = useQuery({ queryKey: queryKey(host.id), queryFn: () => rpc({}), enabled: eligible, staleTime: 10_000 }).data;
  if (!eligible || !state) return null;
  const selected = composer.agent.metadata[ACCOUNT];
  const options = [{ label: t("auto"), value: "auto" }, ...state.entries.filter(selectable).map((entry) => ({
    label: entry.label, value: entry.id, description: entry.note || t(entry.availability),
  }))];
  return <Select title={t("choose")} icon="UserRound"
    value={typeof selected === "string" ? selected : state.defaultId} options={options}
    onValueChange={({ value }) => composer.setMetadata({ [ACCOUNT]: value })} />;
}

export function SwitchOptions({ host, theme, agentId }: PluginHostProps & { agentId: string }) {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const read = useRpc(sessionAccount);
  const change = useRpc(sessionSwitch);
  const accounts = useAccounts(host.id);
  const current = useQuery({ queryKey: ["kit-agy-account", host.id, agentId], queryFn: () => read({ agentId }), staleTime: 0 });
  const [target, setTarget] = useState<string>();
  const update = useMutation({
    mutationFn: ({ next, when }: Pick<RpcInput<typeof sessionSwitch>, "next" | "when">) => change({ agentId, next, when }),
    onSuccess: () => void current.refetch(),
    onError: (error) => toast.error(error.message),
  });
  const lookup = (id: string | null | undefined) => accounts.data?.entries.find((entry) => entry.id === id);
  const active = lookup(current.data?.effective);
  const next = lookup(current.data?.next);
  const choice = target ?? next?.id ?? active?.id ?? SYSTEM;
  return <View style={{ gap: 8, padding: 10 }}>
    <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{t("active")} · {active?.label ?? "…"}</Text>
    {next && <Text style={{ color: theme.colors.foregroundMuted }}>{t("next")} · {next.label}</Text>}
    {current.error && <Text style={{ color: theme.colors.statusDanger }}>{current.error.message}</Text>}
    <SettingsCard>
      <SettingsSelect label={t("choose")} value={choice} options={accounts.data?.entries.filter(selectable).map((entry) => ({
        label: entry.label, value: entry.id,
      })) ?? []} onValueChange={setTarget} />
    </SettingsCard>
    <Quotas theme={theme} value={lookup(choice)?.quota ?? null} />
    <View style={actionRow}>
      <Action text={t("queue")} theme={theme} disabled={update.isPending || choice === active?.id}
        onPress={() => update.mutate({ next: choice, when: "on-open" })} />
      <Action text={t("now")} theme={theme} disabled={update.isPending || choice === active?.id}
        onPress={() => update.mutate({ next: choice, when: "now" })} />
      {next && <Action text={t("clear")} theme={theme} onPress={() => update.mutate({ next: null, when: "on-open" })} />}
    </View>
  </View>;
}

export function AccountPopover(props: PluginButtonContentProps) {
  return props.context === "agent" ? <SwitchOptions {...props} /> : null;
}

function QuotaPopover({ theme, host, close, openScreen }: PluginPopoverProps) {
  const { t } = useTranslation(messages);
  const state = useAccounts(host.id).data;
  const write = useRpc(edit);
  const query = useQueryClient();
  const toast = useToast();
  return <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }}>
    {state?.entries.map((account) => <View key={account.id} style={{ gap: 5 }}>
      <Text style={{ fontWeight: "600", color: theme.colors.foreground }}>{account.label}</Text>
      <Quotas value={account.quota} theme={theme} />
    </View>)}
    {state && <SettingsCard>
      <SettingsSelect label={t("default")} value={state.defaultId} options={[
        { value: "auto", label: t("auto") }, ...state.entries.filter(selectable).map(({ id, label }) => ({ label, value: id })),
      ]} onValueChange={(accountId) => void write({ action: "default", accountId }).then((result) =>
        query.setQueryData(queryKey(host.id), result), (error) => toast.error(String(error)))} />
      <SettingsAction label={t("title")} actionLabel={t("settings")} onPress={() => {
        close();
        openScreen({ screenId: "accounts" });
      }} />
    </SettingsCard>}
  </ScrollView>;
}

export function QuotaShortcut({ theme, openPopover }: PluginSidebarItemProps) {
  const { t } = useTranslation(messages);
  const settings = useSettings(display);
  if (settings.status !== "ready" || !settings.values.showQuotaShortcut) return null;
  return <Pressable accessibilityRole="button" onPress={() => openPopover(QuotaPopover)}
    style={{ minHeight: 34, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10 }}>
    <Icon name="Gauge" size={15} color={theme.colors.accent} />
    <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{t("quotaTitle")}</Text>
  </Pressable>;
}
