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
import { Button, Card, EmptyState, FOOTER, FooterItem, font, IconButton, IconTile, kit, Meter, mix, mono, motion, Notice, PanelHeader, PopoverShell, Skeleton, tabular,
  type PressState, type Tone } from "./ui-kit";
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

function Action({ text, onPress, theme, disabled = false, primary = false, danger = false, icon, ghost = false }: {
  text: string; onPress(): void; theme: Theme; disabled?: boolean; primary?: boolean; danger?: boolean; icon?: string; ghost?: boolean;
}) {
  return <Button theme={theme} label={text} icon={icon} disabled={disabled} onPress={onPress}
    variant={primary ? "primary" : danger ? "danger" : ghost ? "ghost" : "secondary"} />;
}

const actionRow = { flexDirection: "row", flexWrap: "wrap", gap: 8 } as const;

/** Inline step panel used for sign-in, confirmations and editors inside an account card. */
function Step({ theme, tone, icon, title, children }: { theme: Theme; tone?: Tone; icon?: string; title?: string; children: React.ReactNode }) {
  const k = kit(theme);
  const t = tone ? k.tone(tone) : null;
  return <View style={{ padding: 12, gap: 10, borderRadius: 10, borderWidth: 1, borderColor: t ? t.line : k.c.lineSoft, backgroundColor: t ? t.soft : k.c.well }}>
    {title ? <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      {icon ? <Icon name={icon} size={14} color={t ? t.fg : k.c.muted} /> : null}
      <Text style={[font.small, { flex: 1, fontWeight: "600", color: t ? t.fg : k.c.fg }]}>{title}</Text>
    </View> : null}
    {children}
  </View>;
}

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
  const k = kit(theme);
  const caption = { color: k.c.muted, fontSize: 13, lineHeight: 19 };
  const twoColumns = !layout.compact && width >= 780;
  const readyCount = state?.entries.filter(selectable).length ?? 0;
  return <ScrollView keyboardShouldPersistTaps="handled" style={{ backgroundColor: k.c.bg }}
    contentContainerStyle={{ padding: layout.compact ? 12 : 28, alignItems: "center" }}>
    <View style={{ width: "100%", maxWidth: 1040, gap: 16 }}>
      <View style={{ flexDirection: layout.compact ? "column" : "row", justifyContent: "space-between", alignItems: layout.compact ? "stretch" : "center", gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 }}>
          <IconTile theme={theme} icon="UsersRound" tone="accent" size={34} />
          <View style={{ flexShrink: 1 }}>
            <Text accessibilityRole="header" style={[font.heading, { color: k.c.fg }]}>{t("accountsHeading")}</Text>
            {state ? <Text style={[font.caption, tabular, { color: k.c.muted }]}>{readyCount} / {state.entries.length} · {t("ready")}</Text> : null}
          </View>
        </View>
        <View style={{ ...actionRow, justifyContent: layout.compact ? "flex-start" : "flex-end" }}>
          <RefreshButton theme={theme} busy={quotaPanel.checking} onPress={() => quotaPanel.refresh()} />
          <Action theme={theme} primary icon="Plus" text={t("add")} onPress={() => setEdited("new")} />
        </View>
      </View>
      {params?.agentId && <Card theme={theme} padding={0}><SwitchOptions key={params.agentId ?? "global"} host={host} theme={theme} layout={layout} agentId={params.agentId} /></Card>}
      {(data.error ?? quotaPanel.error) && <Notice theme={theme} tone="danger" body={(data.error ?? quotaPanel.error)?.message} />}
      {edited === "new" && <Card theme={theme}>
        <EditEntry theme={theme} initial={null} busy={mutation.isPending} onCancel={() => setEdited(null)}
          onSave={(label) => mutation.mutate({ action: "add", label })} />
      </Card>}
      {state && !state.canPrepareLogin && <Notice theme={theme} tone="warning" icon="Terminal" body={t("setup")} />}
      {!state && data.isPending && <View style={{ flexDirection: twoColumns ? "row" : "column", gap: 12 }}>
        {[0, 1].map(i => <Card key={i} theme={theme} style={{ flex: 1 }}><Skeleton theme={theme} width="45%" height={16} /><Skeleton theme={theme} height={64} /></Card>)}
      </View>}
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
          const isDefault = state.defaultId === account.id;
          return <View key={account.id} style={twoColumns ? { flexBasis: "48%", flexGrow: 1, minWidth: 320 } : { width: "100%" }}>
            <View style={{ borderRadius: 14, borderWidth: 1, overflow: "hidden", backgroundColor: k.c.raised,
              borderColor: isDefault ? mix(k.c.accent, k.c.raised, 0.55) : k.c.lineSoft }}>
              {isDefault ? <View style={{ height: 2, backgroundColor: k.c.accent }} /> : null}
              <View style={{ padding: layout.compact ? 14 : 16, gap: 14 }}>
                <AccountHeader theme={theme} entry={account} current={state.defaultId === account.id}>
                  <RefreshButton theme={theme} busy={quotaPanel.checkingAccount(account.id)} iconOnly onPress={() => quotaPanel.refresh(account.id)} />
                  <IconButton theme={theme} icon="Ellipsis" label={t("manageAccount", { name: account.label })} variant="outline" size={34}
                    selected={menu === account.id} onPress={() => setMenu(menu === account.id ? undefined : account.id)} />
                </AccountHeader>
                <Quotas theme={theme} entry={account} checking={quotaPanel.checkingAccount(account.id)} />
                <View style={actionRow}>
                  {canSignIn && !selectable(account) && <Action theme={theme} primary icon="LogIn" text={t("guiLogin")}
                    disabled={signingIn || !!pendingLogin} onPress={openLogin} />}
                  <Action theme={theme} ghost icon={expanded === account.id ? "ChevronUp" : "MessagesSquare"} text={t("sessions")} onPress={() => {
                    setExpanded(expanded === account.id ? null : account.id);
                    setTransfer(undefined);
                  }} />
                </View>
            {pendingLogin?.accountId === account.id && <Step theme={theme} tone="accent" icon="LogIn" title={t("guiLogin")}>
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
                  <Action theme={theme} primary text={t("completeLogin")} disabled={signingIn || !loginCode.trim()} onPress={() => {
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
            </Step>}
            {command?.accountId === account.id && <Step theme={theme} icon="Terminal" title={t("login")}>
                <Text style={caption}>{t("loginHint")}</Text>
                <Text selectable numberOfLines={3} style={[mono(), { fontSize: 12, color: k.c.fg, padding: 8, borderRadius: 6, backgroundColor: k.c.raised }]}>{command.value}</Text>
                <View style={actionRow}>
                  <Action theme={theme} icon="Copy" text={t("copy")} onPress={() => copy(command.value)} />
                  <Action theme={theme} ghost text={t("cancel")} onPress={() => setCommand(undefined)} />
                </View>
            </Step>}
                {edited === account.id && <EditEntry theme={theme} initial={account} busy={mutation.isPending}
                  onCancel={() => setEdited(null)} onSave={(label, note) => mutation.mutate({ action: "rename", accountId: account.id, label, note })} />}
                {snapshotId === account.id && <Step theme={theme} icon="FileJson" title={t("snapshot")}>
                  <Text style={caption}>{t("snapshotHint")}</Text>
                  <TextInput multiline accessibilityLabel={t("snapshot")} value={snapshotText} onChangeText={setSnapshotText} />
                  <View style={actionRow}>
                    <Action theme={theme} text={t("save")} disabled={mutation.isPending} onPress={() => saveQuota(account.id)} />
                    <Action theme={theme} text={t("snapshotCopy")} onPress={() => copy(JSON.stringify(SAMPLE_QUOTA, null, 2))} />
                    <Action theme={theme} ghost text={t("cancel")} onPress={() => setSnapshotId(null)} />
                  </View>
                </Step>}
                {remove === account.id && <Step theme={theme} tone="danger" icon="Trash2" title={t("remove")}>
                  <Text style={caption}>{t("removeHint")}</Text>
                  <View style={actionRow}>
                    <Action theme={theme} danger icon="Trash2" text={t("remove")} disabled={mutation.isPending} onPress={() => mutation.mutate({ action: "remove", accountId: account.id })} />
                    <Action theme={theme} ghost text={t("cancel")} onPress={() => setRemove(null)} />
                  </View>
                </Step>}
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
                    {account.id !== SYSTEM && <Action theme={theme} danger text={t("remove")} onPress={() => setRemove(account.id)} />}
                  </View>
                </SettingsCard>}
                {confirmSignOut === account.id && <Step theme={theme} tone="warning" icon="LogOut" title={t("signOut")}>
                  <Text style={caption}>{t("signOutHint")}</Text>
                  <View style={actionRow}>
                    <Action theme={theme} danger text={t("signOut")} disabled={signingIn} onPress={() => {
                      setSigningIn(true);
                      void endLogin({ accountId: account.id }).then((value) => {
                        query.setQueryData(queryKey(host.id), value);
                        setConfirmSignOut(undefined);
                      }, (error) => toast.error(String(error))).finally(() => setSigningIn(false));
                    }} />
                    <Action theme={theme} ghost text={t("cancel")} disabled={signingIn} onPress={() => setConfirmSignOut(undefined)} />
                  </View>
                </Step>}
                {files?.accountId === account.id && <Step theme={theme} icon="FolderArchive" title={t("savedFiles")}>
                  <Text style={caption}>{files.items.length ? t("savedFileCount", { count: files.items.length }) : t("nothingToRecover")}</Text>
                  {files.items.slice(0, 12).map((path) => <Text key={path} numberOfLines={2} style={[mono(), { fontSize: 11, color: k.c.muted }]}>{path}</Text>)}
                  <View style={actionRow}>
                    {!!files.items.length && <Action theme={theme} text={t("recover")} disabled={recoverFrom !== undefined} onPress={() => {
                      setRecoverFrom(account.id);
                      void recoverRpc({ accountId: account.id }).then(({ folder }) => {
                        if (folder) copy(folder);
                      }, (error) => toast.error(String(error))).finally(() => setRecoverFrom(undefined));
                    }} />}
                    <Action theme={theme} ghost text={t("close")} onPress={() => setFiles(undefined)} />
                  </View>
                </Step>}
                {expanded === account.id && <View style={{ gap: 8 }}>
                  {!!sessions.data?.entries.length && <View style={{ borderRadius: 10, borderWidth: 1, borderColor: k.c.lineSoft, overflow: "hidden" }}>
                    {sessions.data.entries.map((session, i) => <Pressable key={session.id} accessibilityRole="button"
                      onPress={() => navigation?.openAgent({ agentId: session.id, serverId: host.id })}
                      style={({ pressed, hovered }: PressState) => [{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: layout.compact ? 46 : 40,
                        paddingHorizontal: 12, borderTopWidth: i ? 1 : 0, borderColor: k.c.lineSoft,
                        backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : k.c.well }, motion()]}>
                      <Icon name="MessagesSquare" size={14} color={k.c.muted} />
                      <Text numberOfLines={1} style={[font.small, { flex: 1, color: k.c.fg }]}>{session.title || session.id}</Text>
                      <Icon name="ArrowUpRight" size={14} color={k.c.faint} />
                    </Pressable>)}
                  </View>}
                  {sessions.isPending && <Skeleton theme={theme} height={40} />}
                  {sessions.data?.entries.length === 0 && <EmptyState theme={theme} compact icon="MessagesSquare" title={t("noSessions")} />}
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
                  {sessions.error && <Notice theme={theme} tone="danger" body={sessions.error.message} />}
                </View>}
              </View>
            </View>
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
    return <View style={{ gap: 8, padding: 12 }}><Skeleton theme={theme} width="40%" /><Skeleton theme={theme} height={44} /></View>;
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
  const selected = composer.agent.metadata[ACCOUNT];
  const provider = composer.agent.provider;
  const shouldClearStaleAccount =
    composer.context !== "agent" &&
    !!state &&
    !!provider &&
    !isAgy(provider, state.providers) &&
    selected !== undefined &&
    selected !== null;
  const setMetadataRef = useRef(composer.setMetadata);
  setMetadataRef.current = composer.setMetadata;

  useEffect(() => {
    if (!shouldClearStaleAccount) return;
    void Promise.resolve(setMetadataRef.current({ [ACCOUNT]: null })).catch(() => {});
  }, [shouldClearStaleAccount, provider, selected]);

  if (composer.context === "agent" || !state || !isAgy(provider, state.providers)) return null;
  const options = [{ label: t("auto"), value: "auto" }, ...state.entries.filter(selectable).map((entry) => ({
    label: entry.label, value: entry.id, description: [entry.note, quotaChoiceLabel(entry.quota?.windows ?? [], composer.agent.model, locale)].filter(Boolean).join(" · ") || t(entry.availability),
  }))];
  return <Select title={t("choose")} icon="UserRound"
    value={typeof selected === "string" ? selected : state.defaultId} options={options}
    onValueChange={({ value }) => composer.setMetadata({ [ACCOUNT]: value })} />;
}

export function SwitchOptions({ host, theme, agentId, inPopover = false }: PluginHostProps & { agentId: string; inPopover?: boolean }) {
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
  const k = kit(theme);
  return <View style={{ gap: 12, padding: inPopover ? 0 : 14, minWidth: inPopover ? 0 : 280 }}>
    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
      <View style={{ flex: 1, minWidth: 120, padding: 11, borderRadius: 10, backgroundColor: k.tone("accent").soft, borderWidth: 1, borderColor: k.tone("accent").line, gap: 2 }}>
        <Text style={[font.micro, { color: k.tone("accent").fg }]}>{t("active")}</Text>
        <Text numberOfLines={1} style={[font.label, { color: k.c.fg }]}>{active?.label ?? "…"}</Text>
      </View>
      {next && <View style={{ flex: 1, minWidth: 120, padding: 11, borderRadius: 10, backgroundColor: k.c.inset, gap: 2 }}>
        <Text style={[font.micro, { color: k.c.muted }]}>{t("next")}</Text>
        <Text numberOfLines={1} style={[font.label, { color: k.c.fg }]}>{next.label}</Text>
      </View>}
    </View>
    {current.error && <Notice theme={theme} tone="danger" body={current.error.message} />}
    <SettingsCard>
      <SettingsSelect label={t("choose")} value={choice} disabled={update.isPending} options={accounts.data?.entries.filter(selectable).map((entry) => ({
        label: [entry.label, quotaChoiceLabel(entry.quota?.windows ?? [], current.data?.model, locale)].filter(Boolean).join(" · "), value: entry.id,
      })) ?? []} onValueChange={setTarget} />
    </SettingsCard>
    {!compatible && <Notice theme={theme} tone="warning" body={t("incompatibleModel")} />}
    <Quotas theme={theme} entry={selected} model={current.data?.model} surface={inPopover ? "inset" : "raised"} />
    <View style={actionRow}>
      <Action text={t("now")} theme={theme} primary icon="ArrowRightLeft" disabled={update.isPending || choice === active?.id || !compatible || current.data?.busy}
        onPress={() => update.mutate({ next: choice, when: "now" })} />
      <Action text={t("queue")} theme={theme} icon="Clock" disabled={update.isPending || choice === active?.id || !compatible}
        onPress={() => update.mutate({ next: choice, when: "on-open" })} />
      {next && <Action text={t("clear")} theme={theme} ghost disabled={update.isPending} onPress={() => update.mutate({ next: null, when: "on-open" })} />}
    </View>
  </View>;
}

export function AccountPopover(props: PluginButtonContentProps) {
  if (props.context !== "agent") return null;
  return (
    <PopoverShell theme={props.theme} compact={props.layout.compact} width={364} gap={12}>
      <SwitchOptions key={props.agentId ?? "global"} {...props} inPopover />
    </PopoverShell>
  );
}

function QuotaPopover({ theme, host, layout, close, openScreen }: PluginPopoverProps) {
  const { t } = useTranslation(messages);
  const state = useAccounts(host.id).data;
  const write = useRpc(edit);
  const query = useQueryClient();
  const toast = useToast();
  const panel = useQuotaPanel(host.id, state?.entries);
  const k = kit(theme);
  return <PopoverShell theme={theme} compact={layout.compact} width={372} gap={12}>
    <PanelHeader theme={theme} icon="Gauge" title={t("quotaTitle")}
      trailing={<RefreshButton theme={theme} iconOnly busy={panel.checking} onPress={() => panel.refresh()} />} />
    {panel.error && <Notice theme={theme} tone="warning" body={panel.error.message} />}
    {!state && <Card theme={theme} variant="inset" padding={14}><Skeleton theme={theme} width="50%" height={14} /><Skeleton theme={theme} height={48} /></Card>}
    {state?.entries.map((account) => {
      const isDefault = state.defaultId === account.id;
      return <Card key={account.id} theme={theme} variant="inset" padding={14} style={{
        gap: 12,
        ...(isDefault ? { backgroundColor: mix(k.c.accent, k.c.inset, k.dark ? 0.1 : 0.06) } : null),
      }}>
        <AccountHeader entry={account} theme={theme} current={isDefault} surface="inset" />
        <Quotas entry={account} theme={theme} checking={panel.checkingAccount(account.id)} surface="inset" />
      </Card>;
    })}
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
  </PopoverShell>;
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
