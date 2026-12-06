import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useComposer, useRpc, useSettings, useTranslation, type PluginHostProps, type PluginPopoverProps,
  type PluginScreenProps, type PluginSidebarItemProps, type PluginSurfaceProps,
  type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, Select, SettingsAction, SettingsCard, SettingsSection, SettingsSelect,
  SettingsSwitch, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { ACCOUNT, assigned, cancelLogin, display, edit, finishLogin, isAgy, login, migrate, quota, recover, resumeAccount,
  sessionAccount, sessionSwitch, signOut, startLogin, SYSTEM,
  type LoginProblem } from "../shared/accounts";
import { quotaChoiceLabel } from "./quota-windows";
import { supportsVariant } from "../shared/models";
import { messages } from "./messages";
import { AccountHeader, Quotas, RefreshButton, quotaColor, queryKey, selectable, useAccounts, useQuotaPanel, type Entry, type Theme } from "./quotas";
import { FOOTER, FooterItem, kit, Meter, mix, tabular } from "./ui-kit";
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
const strategies = { order: "strategyOrder", quota: "strategyQuota", reset: "strategyReset" } as const;

function Action({ text, onPress, theme, disabled = false, primary = false }: {
  text: string; onPress(): void; theme: Theme; disabled?: boolean; primary?: boolean;
}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ minHeight: 38, paddingHorizontal: 12, paddingVertical: 8, justifyContent: "center",
      borderRadius: 8, borderWidth: primary ? 1 : 0, borderColor: theme.colors.accent,
      backgroundColor: pressed || primary ? theme.colors.surface2 : theme.colors.surface1, opacity: disabled ? 0.45 : 1 })}>
    <Text style={{ color: primary ? theme.colors.accent : theme.colors.foreground, fontSize: 13, fontWeight: primary ? "600" : "500" }}>{text}</Text>
  </Pressable>;
}

const actionRow = { flexDirection: "row", flexWrap: "wrap", gap: 6 } as const;

function isHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}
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

type AccountsProps = PluginSurfaceProps & { params?: PluginScreenProps["params"] };

export function AccountsScreen(props: AccountsProps) {
  return <HostAccounts key={props.host.id} {...props} />;
}

function HostAccounts({ theme, host, layout, navigation, params }: AccountsProps) {
  const { t } = useTranslation(messages);
  const data = useAccounts(host.id);
  const quotaPanel = useQuotaPanel(host.id, data.data?.entries);
  const { width } = useWindowDimensions();
  const save = useRpc(edit);
  const loginRpc = useRpc(login);
  const start = useRpc(startLogin);
  const finish = useRpc(finishLogin);
  const cancel = useRpc(cancelLogin);
  const [pendingLogin, setPendingLogin] = useState<RpcOutput<typeof startLogin> & { accountId: string }>();
  const [loginCode, setLoginCode] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const mountedRef = useRef(true);
  const pendingLoginIdRef = useRef<string | null>(null);
  pendingLoginIdRef.current = pendingLogin?.id ?? null;
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;
  useEffect(() => () => {
    mountedRef.current = false;
    const id = pendingLoginIdRef.current;
    if (id) {
      pendingLoginIdRef.current = null;
      void cancelRef.current({ id }).catch(() => {});
    }
  }, []);
  const lookup = useRpc(assigned);
  const moveSessions = useRpc(migrate);
  const recoverRpc = useRpc(recover);
  const endLogin = useRpc(signOut);
  const clearCooldowns = useRpc(resumeAccount);
  const [transfer, setTransfer] = useState<string>();
  const [recoverFrom, setRecoverFrom] = useState<string>();
  const [files, setFiles] = useState<{ accountId: string; items: string[] }>();
  const [confirmSignOut, setConfirmSignOut] = useState<string>();
  const query = useQueryClient();
  const toast = useToast();
  const [edited, setEdited] = useState<string | null>(null);
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [snapshotText, setSnapshotText] = useState("");
  const [command, setCommand] = useState<{ accountId: string; value: string }>();
  const [menu, setMenu] = useState<string>();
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
  const copy = (value: string, confirmation = t("copied")) => void copyText(value).then(
    () => toast.show(confirmation, { variant: "success" }), (error) => toast.error(String(error)),
  );
  const saveQuota = (accountId: string) => {
    try {
      mutation.mutate({ action: "quota", accountId, snapshot: quota.parse(JSON.parse(snapshotText)) });
    } catch (error) {
      toast.error(error instanceof SyntaxError ? error.message : t("snapshotHint"));
    }
  };
  const options = state?.entries.filter(selectable).map((entry) => ({ label: entry.label, value: entry.id })) ?? [];
  const caption = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const twoColumns = !layout.compact && width >= 780;
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: layout.compact ? 14 : 24, alignItems: "center" }}>
    <View style={{ width: "100%", maxWidth: 1000, gap: 14 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 19, fontWeight: "700", flexShrink: 1 }}>{t("accountsHeading")}</Text>
        <View style={{ ...actionRow, justifyContent: "flex-end" }}>
          <RefreshButton theme={theme} busy={quotaPanel.checking} onPress={() => quotaPanel.refresh()} />
          <Action theme={theme} primary text={t("add")} onPress={() => setEdited("new")} />
        </View>
      </View>
      {params?.agentId && <SwitchOptions key={params.agentId ?? "global"} host={host} theme={theme} layout={layout} agentId={params.agentId} />}
      {(data.error ?? quotaPanel.error) && <Text style={caption}>{(data.error ?? quotaPanel.error)?.message}</Text>}
      {edited === "new" && <SettingsCard>
        <View style={{ padding: 14 }}>
          <EditEntry theme={theme} initial={null} busy={mutation.isPending} onCancel={() => setEdited(null)}
            onSave={(label) => mutation.mutate({ action: "add", label })} />
        </View>
      </SettingsCard>}
      {state && !state.canPrepareLogin && <Text style={caption}>{t("setup")}</Text>}
      <View style={{ flexDirection: twoColumns ? "row" : "column", flexWrap: twoColumns ? "wrap" : "nowrap", gap: 12 }}>
        {state?.entries.map((account, index) => {
          const canSignIn = account.id !== SYSTEM && state.canPrepareLogin;
          const openLogin = () => {
            setSigningIn(true);
            setLoginCode("");
            setCommand(undefined);
            void start({ accountId: account.id }).then(
              (attempt) => {
                if (!mountedRef.current) {
                  void cancelRef.current({ id: attempt.id }).catch(() => {});
                  return;
                }
                setPendingLogin({ ...attempt, accountId: account.id });
              },
              (error) => {
                if (mountedRef.current) toast.error(String(error));
              },
            ).finally(() => {
              if (mountedRef.current) setSigningIn(false);
            });
          };
          const terminal = () => void loginRpc({ accountId: account.id }).then(
            ({ command }) => setCommand({ accountId: account.id, value: command }), (error) => toast.error(String(error)),
          );
          return <View key={account.id} style={twoColumns ? { flexBasis: "48%", flexGrow: 1, minWidth: 320 } : { width: "100%" }}>
            <SettingsCard>
              <View style={{ padding: 14, gap: 13 }}>
                <AccountHeader theme={theme} entry={account} current={state.defaultId === account.id}>
                  <RefreshButton theme={theme} busy={quotaPanel.checkingAccount(account.id)} iconOnly onPress={() => quotaPanel.refresh(account.id)} />
                  <Pressable accessibilityRole="button" accessibilityLabel={t("manageAccount", { name: account.label })}
                    accessibilityState={{ expanded: menu === account.id }} onPress={() => setMenu(menu === account.id ? undefined : account.id)}
                    style={({ pressed }) => ({ minWidth: 36, minHeight: 38, borderRadius: 8, alignItems: "center", justifyContent: "center",
                      backgroundColor: pressed || menu === account.id ? theme.colors.surface2 : theme.colors.surface1 })}>
                    <Icon name="Ellipsis" size={20} color={theme.colors.foregroundMuted} />
                  </Pressable>
                </AccountHeader>
                <View style={{ height: 1, backgroundColor: theme.colors.border }} />
                <Quotas theme={theme} entry={account} checking={quotaPanel.checkingAccount(account.id)} />
                <View style={actionRow}>
                  {canSignIn && !selectable(account) && <Action theme={theme} primary text={t("guiLogin")}
                    disabled={signingIn || !!pendingLogin} onPress={openLogin} />}
                  <Action theme={theme} text={t("sessions")} onPress={() => {
                    setExpanded(expanded === account.id ? null : account.id);
                    setTransfer(undefined);
                  }} />
                </View>
            {pendingLogin?.accountId === account.id && <View style={{ padding: 12, gap: 9, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                <View style={actionRow}>
                  <Action theme={theme} text={t("openGoogle")} onPress={() => {
                    if (!isHttpsUrl(pendingLogin.url)) {
                      toast.error(t("loginRestart"));
                      return;
                    }
                    void Linking.openURL(pendingLogin.url).catch((error) => toast.error(String(error)));
                  }} />
                  <Action theme={theme} text={t("copyLoginLink")}
                    onPress={() => copy(pendingLogin.url, t("loginLinkCopied"))} />
                </View>
                <TextInput autoCapitalize="none" autoCorrect={false} secureTextEntry value={loginCode} onChangeText={setLoginCode}
                  maxLength={4096} accessibilityLabel={t("loginCode")} placeholder={t("loginCode")} />
                <View style={actionRow}>
                  <Action theme={theme} text={t("completeLogin")} disabled={signingIn || !loginCode.trim()} onPress={() => {
                    const attempt = pendingLogin;
                    const code = loginCode.trim();
                    setSigningIn(true);
                    setLoginCode("");
                    void finish({ id: attempt.id, code }).then((result) => {
                      if (!mountedRef.current) return;
                      if (!result.ok) {
                        if (result.issue !== "different-attempt" && result.issue !== "invalid-code") {
                          pendingLoginIdRef.current = null;
                          setPendingLogin(undefined);
                        }
                        toast.error(t(loginMessages[result.issue]));
                        return;
                      }
                      pendingLoginIdRef.current = null;
                      setPendingLogin(undefined);
                      quotaPanel.refresh(attempt.accountId);
                      void data.refetch();
                    }, (error) => {
                      if (!mountedRef.current) return;
                      pendingLoginIdRef.current = null;
                      setPendingLogin(undefined);
                      toast.error(error instanceof Error ? error.message : t("loginRestart"));
                    }).finally(() => {
                      if (mountedRef.current) setSigningIn(false);
                    });
                  }} />
                  <Action theme={theme} text={t("cancel")} disabled={signingIn} onPress={() => {
                    const id = pendingLogin.id;
                    pendingLoginIdRef.current = null;
                    void cancel({ id }).catch(() => {});
                    setPendingLogin(undefined);
                    setLoginCode("");
                  }} />
                </View>
            </View>}
            {command?.accountId === account.id && <View style={{ padding: 12, gap: 9, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                <Text style={caption}>{t("loginHint")}</Text>
                <View style={actionRow}>
                  <Action theme={theme} text={t("copy")} onPress={() => copy(command.value)} />
                  <Action theme={theme} text={t("cancel")} onPress={() => setCommand(undefined)} />
                </View>
            </View>}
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
                {menu === account.id && <SettingsCard>
                  <SettingsAction label={t("name")} actionLabel={t("edit")} onPress={() => setEdited(account.id)} />
                  {canSignIn && selectable(account) && <SettingsAction label={t("ready")} actionLabel={t("signInAgain")}
                    disabled={signingIn || !!pendingLogin} onPress={openLogin} />}
                  {canSignIn && account.availability === "ready" && <SettingsAction label={t("privateSignIn")}
                    actionLabel={t("signOut")} disabled={signingIn || !!pendingLogin}
                    onPress={() => setConfirmSignOut(account.id)} />}
                  <SettingsSwitch label={t("manualOnly")} value={account.manualOnly} disabled={mutation.isPending}
                    onValueChange={(enabled) => mutation.mutate({ action: "manual", accountId: account.id, enabled })} />
                  {!!account.cooldowns?.length && <SettingsAction label={t("cooldown")}
                    hint={account.cooldowns.map(({ pool, until }) => (pool === "all" ? t("allPools") :
                      pool === "gemini" ? "Gemini" : "Claude / GPT") + " · " + new Date(until).toLocaleTimeString()).join(" / ")}
                    actionLabel={t("resumeNow")} onPress={() => void clearCooldowns({ accountId: account.id }).then(
                      (value) => query.setQueryData(queryKey(host.id), value), (error) => toast.error(String(error)))} />}
                  <SettingsAction label={t("login")} actionLabel={t("settings")} disabled={signingIn || !!pendingLogin} onPress={terminal} />
                  <SettingsAction label={t("snapshot")} actionLabel={t("edit")} onPress={() => {
                    setSnapshotText(JSON.stringify(account.quota ?? SAMPLE_QUOTA, null, 2));
                    setSnapshotId(account.id);
                  }} />
                  {account.id !== SYSTEM && <SettingsAction label={t("savedFiles")} actionLabel={t("inspectFiles")}
                    disabled={recoverFrom !== undefined} onPress={() => {
                      setRecoverFrom(account.id);
                      void recoverRpc({ accountId: account.id, preview: true }).then(
                        ({ items }) => setFiles({ accountId: account.id, items }),
                        (error) => toast.error(String(error)),
                      ).finally(() => setRecoverFrom(undefined));
                    }} />}
                  <View style={{ ...actionRow, padding: 8 }}>
                    <Action theme={theme} text={t("moveUp")} disabled={index === 0} onPress={() =>
                      mutation.mutate({ action: "move", accountId: account.id, by: -1 })} />
                    <Action theme={theme} text={t("moveDown")} disabled={index === state.entries.length - 1} onPress={() =>
                      mutation.mutate({ action: "move", accountId: account.id, by: 1 })} />
                    {account.id !== SYSTEM && <Action theme={theme} text={t("remove")} onPress={() => setRemove(account.id)} />}
                  </View>
                </SettingsCard>}
                {confirmSignOut === account.id && <View style={{ gap: 7 }}>
                  <Text style={caption}>{t("signOutHint")}</Text>
                  <View style={actionRow}>
                    <Action theme={theme} text={t("signOut")} disabled={signingIn} onPress={() => {
                      setSigningIn(true);
                      void endLogin({ accountId: account.id }).then((value) => {
                        query.setQueryData(queryKey(host.id), value);
                        setConfirmSignOut(undefined);
                      }, (error) => toast.error(String(error))).finally(() => setSigningIn(false));
                    }} />
                    <Action theme={theme} text={t("cancel")} disabled={signingIn} onPress={() => setConfirmSignOut(undefined)} />
                  </View>
                </View>}
                {files?.accountId === account.id && <View style={{ gap: 7 }}>
                  <Text style={caption}>{files.items.length ? t("savedFileCount", { count: files.items.length }) : t("nothingToRecover")}</Text>
                  {files.items.slice(0, 12).map((path) => <Text key={path} numberOfLines={2} style={caption}>{path}</Text>)}
                  <View style={actionRow}>
                    {!!files.items.length && <Action theme={theme} text={t("recover")} disabled={recoverFrom !== undefined} onPress={() => {
                      setRecoverFrom(account.id);
                      void recoverRpc({ accountId: account.id }).then(({ folder }) => {
                        if (folder) copy(folder);
                      }, (error) => toast.error(String(error))).finally(() => setRecoverFrom(undefined));
                    }} />}
                    <Action theme={theme} text={t("close")} onPress={() => setFiles(undefined)} />
                  </View>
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
            </SettingsCard>
          </View>;
        })}
      </View>
    </View>
  </ScrollView>;
}

export function AccountsSettingsScreen(props: PluginSurfaceProps) {
  return <HostAccountsSettings key={props.host.id} {...props} />;
}

function HostAccountsSettings({ theme, host }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const data = useAccounts(host.id);
  const settings = useSettings(display);
  const save = useRpc(edit);
  const query = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: (input: RpcInput<typeof edit>) => save(input),
    onSuccess: (result) => {
      query.setQueryData(queryKey(host.id), result);
    },
    onError: (error) => toast.error(String(error.message)),
  });

  if (data.isPending && settings.status === "loading") {
    return <Text style={{ color: theme.colors.foregroundMuted }}>{t("loading")}</Text>;
  }

  const state = data.data;
  const options = state?.entries.filter(selectable).map((entry) => ({ label: entry.label, value: entry.id })) ?? [];

  return (
    <View style={{ gap: 20 }}>
      {data.isError ? (
        <SettingsCard>
          <SettingsAction
            label={data.error.message}
            actionLabel={t("refresh")}
            disabled={data.isFetching}
            onPress={() => { void data.refetch(); }}
          />
        </SettingsCard>
      ) : state ? (
        <>
          <SettingsSection title={t("routingSection")}>
            <SettingsCard>
              <SettingsSelect
                label={t("default")}
                value={state.defaultId}
                options={[{ label: t("auto"), value: "auto" }, ...options]}
                disabled={mutation.isPending}
                onValueChange={(accountId) => mutation.mutate({ action: "default", accountId })}
              />
              <SettingsSelect
                label={t("strategy")}
                value={state.routing.strategy}
                options={(Object.keys(strategies) as Array<keyof typeof strategies>).map((value) => ({
                  value,
                  label: t(strategies[value]),
                }))}
                disabled={mutation.isPending}
                onValueChange={(strategy) => mutation.mutate({ action: "routing", options: { strategy } })}
              />
              <SettingsSelect
                label={t("lowQuota")}
                value={String(state.routing.threshold)}
                options={[0, 0.05, 0.1, 0.15, 0.2].map((value) => ({
                  value: String(value),
                  label: value ? t("atThreshold", { value: Math.round(value * 100) }) : t("off"),
                }))}
                disabled={mutation.isPending}
                onValueChange={(value) => mutation.mutate({ action: "routing", options: { threshold: Number(value) } })}
              />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={t("recoverySection")}>
            <SettingsCard>
              <SettingsSwitch
                label={t("autoResume")}
                hint={t("autoResumeHint")}
                value={state.routing.enabled}
                disabled={mutation.isPending}
                onValueChange={(enabled) => mutation.mutate({ action: "routing", options: { enabled } })}
              />
              {state.routing.enabled ? (
                <SettingsSelect
                  label={t("retryCount")}
                  value={String(state.routing.retries)}
                  options={[0, 1, 2, 3].map((value) => ({ value: String(value), label: String(value) }))}
                  disabled={mutation.isPending}
                  onValueChange={(value) => mutation.mutate({ action: "routing", options: { retries: Number(value) } })}
                />
              ) : null}
            </SettingsCard>
          </SettingsSection>
        </>
      ) : null}
      {settings.status === "ready" ? (
        <SettingsSection title={t("sidebarSection")}>
          <SettingsCard>
            <SettingsSwitch
              label={t("showShortcut")}
              value={settings.values.showQuotaShortcut}
              error={settings.saveError}
              disabled={settings.saving}
              onValueChange={(showQuotaShortcut) => {
                void settings.save({ showQuotaShortcut }, settings.revision);
              }}
            />
          </SettingsCard>
        </SettingsSection>
      ) : settings.status !== "loading" ? (
        <SettingsSection title={t("sidebarSection")}>
          <SettingsCard>
            <SettingsAction
              label={settings.error}
              actionLabel={t("refresh")}
              disabled={settings.saving}
              onPress={() => {
                void (settings.status === "invalid" ? settings.reset() : settings.reload());
              }}
            />
          </SettingsCard>
        </SettingsSection>
      ) : null}
    </View>
  );
}

export function DraftAccount({ host }: PluginHostProps) {
  const { t, locale } = useTranslation(messages);
  const composer = useComposer();
  const state = useAccounts(host.id, composer.context !== "agent").data;
  if (composer.context === "agent" || !state || !isAgy(composer.agent.provider, state.providers)) return null;
  const selected = composer.agent.metadata[ACCOUNT];
  const options = [{ label: t("auto"), value: "auto" }, ...state.entries.filter(selectable).map((entry) => ({
    label: entry.label, value: entry.id, description: [entry.note, quotaChoiceLabel(entry.quota?.windows ?? [], composer.agent.model, locale)].filter(Boolean).join(" · ") || t(entry.availability),
  }))];
  return <Select title={t("choose")} icon="UserRound"
    value={typeof selected === "string" ? selected : state.defaultId} options={options}
    onValueChange={({ value }) => composer.setMetadata({ [ACCOUNT]: value })} />;
}

export function SwitchOptions({ host, theme, agentId }: PluginHostProps & { agentId: string }) {
  const { t, locale } = useTranslation(messages);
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
  const selected = lookup(choice);
  const compatible = !current.data?.model || !selected?.models || supportsVariant(selected.models, current.data.model);
  return <View style={{ gap: 8, padding: 10 }}>
    <Text style={{ color: theme.colors.foreground, fontWeight: "600" }}>{t("active")} · {active?.label ?? "…"}</Text>
    {next && <Text style={{ color: theme.colors.foregroundMuted }}>{t("next")} · {next.label}</Text>}
    {current.error && <Text style={{ color: theme.colors.statusDanger }}>{current.error.message}</Text>}
    <SettingsCard>
      <SettingsSelect label={t("choose")} value={choice} disabled={update.isPending} options={accounts.data?.entries.filter(selectable).map((entry) => ({
        label: [entry.label, quotaChoiceLabel(entry.quota?.windows ?? [], current.data?.model, locale)].filter(Boolean).join(" · "), value: entry.id,
      })) ?? []} onValueChange={setTarget} />
    </SettingsCard>
    {!compatible && <Text style={{ color: theme.colors.statusWarning }}>{t("incompatibleModel")}</Text>}
    <Quotas theme={theme} entry={selected} model={current.data?.model} />
    <View style={actionRow}>
      <Action text={t("queue")} theme={theme} disabled={update.isPending || choice === active?.id || !compatible}
        onPress={() => update.mutate({ next: choice, when: "on-open" })} />
      <Action text={t("now")} theme={theme} disabled={update.isPending || choice === active?.id || !compatible || current.data?.busy}
        onPress={() => update.mutate({ next: choice, when: "now" })} />
      {next && <Action text={t("clear")} theme={theme} disabled={update.isPending} onPress={() => update.mutate({ next: null, when: "on-open" })} />}
    </View>
  </View>;
}

export function AccountPopover(props: PluginButtonContentProps) {
  return props.context === "agent" ? <SwitchOptions key={props.agentId ?? "global"} {...props} /> : null;
}

function QuotaPopover({ theme, host, close, openScreen }: PluginPopoverProps) {
  const { t } = useTranslation(messages);
  const state = useAccounts(host.id).data;
  const write = useRpc(edit);
  const query = useQueryClient();
  const toast = useToast();
  const panel = useQuotaPanel(host.id, state?.entries);
  return <ScrollView contentContainerStyle={{ padding: 14, gap: 11 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "700", flexShrink: 1 }}>{t("quotaTitle")}</Text>
      <RefreshButton theme={theme} busy={panel.checking} onPress={() => panel.refresh()} />
    </View>
    {panel.error && <Text style={{ color: theme.colors.statusWarning }}>{panel.error.message}</Text>}
    {state?.entries.map((account) => <SettingsCard key={account.id}>
      <View style={{ padding: 12, gap: 11 }}>
        <AccountHeader entry={account} theme={theme} current={state.defaultId === account.id} />
        <Quotas entry={account} theme={theme} checking={panel.checkingAccount(account.id)} />
      </View>
    </SettingsCard>)}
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

/** Least remaining known window for the account the footer represents. */
function footerReading(entries: readonly Entry[], defaultId: string) {
  const ready = entries.filter(selectable);
  const lowest = (entry: Entry) => {
    let min: number | null = null;
    for (const bucket of entry.quota?.windows ?? []) if (bucket.remaining !== null && (min === null || bucket.remaining < min)) min = bucket.remaining;
    return min;
  };
  const chosen = ready.find(entry => entry.id === defaultId)
    ?? ready.slice().sort((a, b) => (lowest(b) ?? -1) - (lowest(a) ?? -1))[0];
  return chosen ? { entry: chosen, remaining: lowest(chosen), auto: chosen.id !== defaultId } : null;
}

export function QuotaShortcut({ theme, host, openPopover }: PluginSidebarItemProps) {
  const { t, locale } = useTranslation(messages);
  const settings = useSettings(display);
  const enabled = settings.status === "ready" && settings.values.showQuotaShortcut;
  const state = useAccounts(host.id, enabled).data;
  if (!enabled) return null;
  const k = kit(theme);
  const reading = state ? footerReading(state.entries, state.defaultId) : null;
  const remaining = reading?.remaining ?? null;
  const percent = remaining === null ? "—" : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(remaining);
  const tone = remaining === null ? k.c.muted : remaining <= 0.2 ? quotaColor(theme, remaining) : k.c.fg;
  const name = reading ? (reading.auto ? t("auto") + " · " : "") + reading.entry.label : t("quotaTitle");
  return <FooterItem theme={theme} testID="agy-quota-footer" icon="Gauge" onPress={() => openPopover(QuotaPopover)}
    iconColor={remaining !== null && remaining <= 0.2 ? quotaColor(theme, remaining) : k.c.muted}
    accessibilityLabel={[t("quotaTitle"), reading?.entry.label, reading && t("remainingLabel") + " " + percent].filter(Boolean).join(", ")}>
    <Text numberOfLines={1} style={{ flexShrink: 1, maxWidth: "45%", fontSize: FOOTER.font, fontWeight: "500", color: k.c.fg }}>{name}</Text>
    {reading ? <>
      <Meter theme={theme} value={remaining} height={FOOTER.meter} style={{ flex: 1, minWidth: 16 }}
        color={remaining === null ? undefined : remaining <= 0.2 ? quotaColor(theme, remaining) : mix(k.c.muted, k.c.track, 0.75)} />
      <Text numberOfLines={1} style={[tabular, { fontSize: FOOTER.font, color: tone, minWidth: 30, textAlign: "right" }]}>{percent}</Text>
    </> : <View style={{ flex: 1 }} />}
  </FooterItem>;
}
