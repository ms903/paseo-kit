import { contributeArtifacts } from "./client/artifacts/module";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountPopover, AccountsScreen, AccountsSettingsScreen, DraftAccount, QuotaShortcut } from "./client/accounts";
import { SubagentPillIcon, SubagentPopover, subagentPanelParams, SubagentsPanel } from "./client/subagents";
import { contributeTools, TaskPopover } from "./client/tools";
import { messages } from "./client/messages";
import { ACCOUNT, accountId, INITIAL_ROUTE, isAgy, list, refreshQuotas, sessionAccount, sessionSwitch } from "./shared/accounts";

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const pills = new Map<string, ReturnType<PluginClientContext["addComposerPill"]>[]>();
  let revision = 0;
  let aliases: readonly string[] = [];

  function remove(id: string) {
    pills.get(id)?.forEach((pill) => pill.remove());
    pills.delete(id);
  }

  function add(agent: { id: string; provider: string; model?: string | null; workspaceId?: string | null; archivedAt?: string | null; metadata?: Readonly<Record<string, unknown>> | null }) {
    const managed = isAgy(agent.provider, aliases) || accountId.safeParse(agent.metadata?.[ACCOUNT]).success || !!agent.metadata?.[INITIAL_ROUTE];
    if (!managed || !agent.workspaceId || agent.archivedAt) {
      remove(agent.id);
      return;
    }
    if (pills.has(agent.id)) return;
    let prevTaskDone = -1;
    let prevTaskTotal = -1;
    const taskPill = client.addComposerPill({
      id: "agy-tasks", agentId: agent.id, workspaceId: agent.workspaceId,
      button: { title: messages.message("tasks"), icon: "ListChecks",
        behavior: { kind: "popover", Content: (props) => <TaskPopover {...props} report={reportTasks} /> } },
    });
    function reportTasks(done: number, total: number) {
      if (done === prevTaskDone && total === prevTaskTotal) return;
      prevTaskDone = done;
      prevTaskTotal = total;
      taskPill.update({ label: total ? messages.message("taskCount", { done, total }) : messages.message("tasks") });
    }
    let prevSubRunning = -1;
    let prevSubTotal = -1;
    const subagentPill = client.addComposerPill({
      id: "agy-subagents", agentId: agent.id, workspaceId: agent.workspaceId,
      button: {
        title: messages.message("subagents"),
        icon: (props) => <SubagentPillIcon {...props} report={reportSubagents} />,
        behavior: { kind: "popover", Content: (props) => <SubagentPopover {...props} client={client} report={reportSubagents} /> },
      },
    });
    function reportSubagents(running: number, total: number) {
      if (running === prevSubRunning && total === prevSubTotal) return;
      prevSubRunning = running;
      prevSubTotal = total;
      subagentPill.update({
        label: total === 0
          ? messages.message("subagents")
          : running > 0
            ? messages.message("subagentsRunning", { running, total })
            : messages.message("subagentsTotal", { total }),
      });
    }
    pills.set(agent.id, [client.addComposerPill({
      id: "agy-account",
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      button: {
        title: messages.message("title"), icon: "UserRound", label: messages.message("choose"),
        behavior: { kind: "popover", Content: AccountPopover },
      },
    }), taskPill, subagentPill]);
  }

  let unsubscribeAgents: (() => void) | undefined;
  let agentSubscription: { release?: () => Promise<unknown> | void } | undefined;

  void Promise.all([client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }),
    client.rpc(list, {}).then(state => state.providers ?? []).catch(() => []),
  ]).then(([{ subscription }, providers]) => {
    aliases = providers;
    if (lifetime.signal.aborted) {
      void Promise.resolve(subscription.release?.()).catch(() => {});
      return;
    }
    agentSubscription = subscription;
    let updated: Set<string> | undefined;
    unsubscribeAgents = subscription.subscribe({
      snapshot: ({ entries, pageInfo }) => {
        for (const id of pills.keys()) remove(id);
        for (const { agent } of entries) add(agent);
        const epoch = ++revision;
        const cursor = pageInfo.nextCursor;
        updated = cursor ? new Set() : undefined;
        if (cursor && updated) void page(cursor, epoch, updated);
      },
      update: (message) => {
        if (message.type !== "agent_update") return;
        const event = message.payload;
        if (event.kind === "upsert") {
          updated?.add(event.agent.id);
          add(event.agent);
        } else {
          updated?.add(event.agentId);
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

  const title = messages.message("title");
  const cleanup = [
    contributeTools(client),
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
      onSelect({ agent, workspaceLayout }) {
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
    if (typeof unsubscribeAgents === "function") unsubscribeAgents();
    unsubscribeAgents = undefined;
    void Promise.resolve(agentSubscription?.release?.()).catch(() => {});
    agentSubscription = undefined;
    for (const id of pills.keys()) remove(id);
    for (const stop of cleanup) stop();
  };
}
