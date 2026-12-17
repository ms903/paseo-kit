import { contributeArtifacts } from "./client/artifacts/module";
import type { PluginClientContext, PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { AccountPopover, AccountsScreen, AccountsSettingsScreen, DraftAccount, QuotaShortcut } from "./client/accounts";
import {
  isManagedAgyAgent,
  notifyAccountsAliasesRecovered,
  SubagentComposerPill,
  subagentPanelParams,
  SubagentsPanel,
} from "./client/subagents";
import { contributeTools, TaskComposerPill } from "./client/tools";
import { messages } from "./client/messages";
import { isAgy, list, refreshQuotas, sessionAccount, sessionSwitch } from "./shared/accounts";

type AgentEntry = {
  id: string;
  provider: string;
  model?: string | null;
  workspaceId?: string | null;
  archivedAt?: string | null;
  metadata?: Readonly<Record<string, unknown>> | null;
};

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const pills = new Map<string, { workspaceId: string; handle: ReturnType<PluginClientContext["addComposerPill"]> }>();
  const knownAgents = new Map<string, AgentEntry>();
  let revision = 0;
  let aliases: readonly string[] = [];
  let aliasesLoaded = false;
  let aliasRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let aliasRequest: Promise<boolean> | undefined;

  function remove(id: string) {
    pills.get(id)?.handle.remove();
    pills.delete(id);
  }

  function isManagedAgent(agent: AgentEntry): boolean {
    return isManagedAgyAgent(
      { provider: agent.provider, archivedAt: agent.archivedAt },
      { aliases, aliasesLoaded },
    );
  }

  function add(agent: AgentEntry) {
    knownAgents.set(agent.id, agent);
    const managed = isManagedAgent(agent);
    if (!managed || !agent.workspaceId || agent.archivedAt) {
      remove(agent.id);
      return;
    }
    const existing = pills.get(agent.id);
    if (existing) {
      if (existing.workspaceId === agent.workspaceId) return;
      remove(agent.id);
    }
    pills.set(agent.id, {
      workspaceId: agent.workspaceId,
      handle: client.addComposerPill({
        id: "agy-account",
        agentId: agent.id,
        workspaceId: agent.workspaceId,
        button: {
          title: messages.message("title"), icon: "UserRound", label: messages.message("choose"),
          behavior: { kind: "popover", Content: AccountPopover },
        },
      }),
    });
  }

  function reconcileAll() {
    for (const agent of knownAgents.values()) add(agent);
  }

  function clearAliasRetry() {
    if (aliasRetryTimer !== undefined) {
      clearTimeout(aliasRetryTimer);
      aliasRetryTimer = undefined;
    }
  }

  function loadAliases(scheduleRetry = true): Promise<boolean> {
    if (aliasRequest) return aliasRequest;
    aliasRequest = client.rpc(list, {}).then(
      (state) => {
        if (lifetime.signal.aborted) return false;
        aliases = state.providers ?? [];
        aliasesLoaded = true;
        clearAliasRetry();
        reconcileAll();
        if (typeof notifyAccountsAliasesRecovered === "function") {
          notifyAccountsAliasesRecovered();
        }
        return true;
      },
      () => {
        if (!lifetime.signal.aborted && scheduleRetry && !aliasesLoaded && aliasRetryTimer === undefined) {
          aliasRetryTimer = setTimeout(() => {
            aliasRetryTimer = undefined;
            if (!lifetime.signal.aborted && !aliasesLoaded) {
              void loadAliases(true);
            }
          }, 10_000);
        }
        return false;
      },
    ).finally(() => {
      aliasRequest = undefined;
    });
    return aliasRequest;
  }

  let unsubscribeAgents: (() => void) | undefined;
  let agentSubscription: { release?: () => Promise<unknown> | void } | undefined;

  void Promise.all([
    client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }),
    loadAliases(true),
  ]).then(([{ subscription }]) => {
    if (lifetime.signal.aborted) {
      void Promise.resolve(subscription.release?.()).catch(() => {});
      return;
    }
    agentSubscription = subscription;
    let updated: Set<string> | undefined;
    unsubscribeAgents = subscription.subscribe({
      snapshot: ({ entries, pageInfo }) => {
        knownAgents.clear();
        for (const id of [...pills.keys()]) remove(id);
        for (const { agent } of entries) add(agent);
        const epoch = ++revision;
        const cursor = pageInfo.nextCursor;
        updated = cursor ? new Set() : undefined;
        if (cursor && updated) void page(cursor, epoch, updated);
        if (!aliasesLoaded) void loadAliases(true);
      },
      update: (message) => {
        if (message.type !== "agent_update") return;
        const event = message.payload;
        if (event.kind === "upsert") {
          updated?.add(event.agent.id);
          add(event.agent);
        } else {
          updated?.add(event.agentId);
          knownAgents.delete(event.agentId);
          remove(event.agentId);
        }
      },
    });
    async function page(cursor: string | null, epoch: number, changed: Set<string>) {
      const seen = new Set<string>();
      try {
        while (cursor && !seen.has(cursor) && !lifetime.signal.aborted && epoch === revision) {
          seen.add(cursor);
          const result = await client.paseo.agents.list({ page: { cursor, limit: 100 }, signal: lifetime.signal });
          if (lifetime.signal.aborted || epoch !== revision) return;
          for (const { agent } of result.entries) if (!changed.has(agent.id)) add(agent);
          cursor = result.pageInfo.nextCursor;
        }
      } catch (error) {
        if (!lifetime.signal.aborted) console.warn("Could not load Antigravity sessions", error);
      } finally {
        if (epoch === revision) updated = undefined;
      }
    }
  }).catch((error) => {
    if (!lifetime.signal.aborted) console.warn("Could not attach Antigravity account controls", error);
  });

  function BoundSubagentComposerPill(props: PluginComposerPillItemProps) {
    return <SubagentComposerPill {...props} client={client} />;
  }

  const title = messages.message("title");
  const cleanup = [
    contributeTools(client),
    ...(typeof client.addComposerPillItem === "function"
      ? [
          client.addComposerPillItem({
            id: "agy-tasks",
            title: messages.message("tasks"),
            Component: TaskComposerPill,
          }),
          client.addComposerPillItem({
            id: "agy-subagents",
            title: messages.message("subagents"),
            Component: BoundSubagentComposerPill,
          }),
        ]
      : []),
    client.addAgentPanel({
      id: "subagents",
      title: messages.message("subagents"),
      icon: "GitFork",
      locations: ["workspace", "explorer"],
      minWidth: 380,
      params: subagentPanelParams,
      Component: SubagentsPanel,
    }),
    client.addCommandCenterItem({
      id: "open-subagents",
      context: "agent",
      title: messages.message("subagentOpenCommand"),
      icon: "GitFork",
      keywords: ["subagents", "swarm", "agent", "trace", "beside", "split", "子代理", "轨迹", "分屏"],
      async onSelect({ agent, workspaceLayout }) {
        if (!aliasesLoaded && !isAgy(agent.provider, aliases)) {
          await loadAliases(false);
        }
        if (!isAgy(agent.provider, aliases)) {
          throw new Error(client.i18n.t(messages, "subagentUnavailable"));
        }
        workspaceLayout.open(
          { panelId: "subagents", params: { agentId: agent.id } },
          { placement: { type: "beside" } },
        );
      },
    }),
    client.addSettingsScreen({ id: "accounts", title, icon: "UserRound", Component: AccountsSettingsScreen }),
    client.addScreen({ id: "accounts", title, Component: AccountsScreen }),
    contributeArtifacts(client),
    client.addComposerItem({ id: "account-draft", Component: DraftAccount }),
    client.addSidebarFooterItem({ id: "agy-quotas", title: messages.message("quotaTitle"), Component: QuotaShortcut }),
    client.addCommandCenterItem({
      id: "accounts", context: "global", title, icon: "UserRound",
      onSelect: ({ openScreen }) => openScreen({ screenId: "accounts" }),
    }),
    client.addCommandCenterItem({
      id: "refresh-quotas", context: "global", title: messages.message("refreshQuota"), icon: "RefreshCw",
      async onSelect({ openScreen }) {
        openScreen({ screenId: "accounts" });
        await client.rpc(refreshQuotas, { force: true });
      },
    }),
    client.addSlashCommand({
      name: "account", context: "agent", description: messages.message("slash"), argumentHint: messages.message("slashHint"),
      async onSubmit({ agent, args }) {
        const current = await client.rpc(sessionAccount, { agentId: agent.id });
        const name = args.trim().toLocaleLowerCase(client.i18n.locale);
        if (name) {
          const { entries } = await client.rpc(list, {});
          const index = /^\d+$/.test(name) ? Number(name) - 1 : -1;
          const matches = index >= 0 ? entries.slice(index, index + 1) :
            entries.filter((entry) => entry.label.toLocaleLowerCase(client.i18n.locale) === name);
          if (matches.length !== 1) throw new Error(client.i18n.t(messages, "slashAmbiguous"));
          await client.rpc(sessionSwitch, {
            agentId: agent.id, next: matches[0].id,
            when: current.busy ? "on-open" : "now",
          });
        }
        client.openScreen({ screenId: "accounts", params: { agentId: agent.id } });
      },
    }),
  ];
  return () => {
    lifetime.abort();
    clearAliasRetry();
    if (typeof unsubscribeAgents === "function") unsubscribeAgents();
    unsubscribeAgents = undefined;
    void Promise.resolve(agentSubscription?.release?.()).catch(() => {});
    agentSubscription = undefined;
    knownAgents.clear();
    for (const id of [...pills.keys()]) remove(id);
    for (const stop of cleanup) stop();
  };
}
