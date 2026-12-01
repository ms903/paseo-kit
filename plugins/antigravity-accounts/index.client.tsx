import { contributeArtifacts } from "./client/artifacts/module";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountPopover, AccountsScreen, DraftAccount, QuotaShortcut } from "./client/accounts";
import { contributeTools, TaskPopover } from "./client/tools";
import { messages } from "./client/messages";
import { OrchestratorPopover } from "./client/orchestrator";
import { modelCatalog, orchestratorEdit, selectPreset } from "./shared/orchestrator";
import { ACCOUNT, accountId, INITIAL_ROUTE, isAgy, list, refreshQuotas, sessionAccount, sessionSwitch } from "./shared/accounts";

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const pills = new Map<string, ReturnType<PluginClientContext["addComposerPill"]>[]>();
  const modelPills = new Map<string, ReturnType<PluginClientContext["addComposerPill"]>>();
  let revision = 0;
  let aliases: readonly string[] = [];

  function remove(id: string) {
    pills.get(id)?.forEach((pill) => pill.remove());
    pills.delete(id);
    modelPills.get(id)?.remove();
    modelPills.delete(id);
  }

  function add(agent: { id: string; provider: string; model?: string | null; workspaceId?: string | null; archivedAt?: string | null; metadata?: Readonly<Record<string, unknown>> | null }) {
    const managed = isAgy(agent.provider, aliases) || accountId.safeParse(agent.metadata?.[ACCOUNT]).success || !!agent.metadata?.[INITIAL_ROUTE];
    if (!managed || !agent.workspaceId || agent.archivedAt) {
      remove(agent.id);
      return;
    }
    if (/orchestrator/i.test(agent.model ?? "") && !modelPills.has(agent.id)) {
      modelPills.set(agent.id, client.addComposerPill({
        id: "agy-orchestrator", agentId: agent.id, workspaceId: agent.workspaceId,
        button: { title: messages.message("orchestrator"), icon: "SlidersHorizontal",
          behavior: { kind: "popover", Content: OrchestratorPopover } },
      }));
    } else if (!/orchestrator/i.test(agent.model ?? "")) {
      modelPills.get(agent.id)?.remove();
      modelPills.delete(agent.id);
    }
    if (pills.has(agent.id)) return;
    const taskPill = client.addComposerPill({
      id: "agy-tasks", agentId: agent.id, workspaceId: agent.workspaceId,
      button: { title: messages.message("tasks"), icon: "ListChecks",
        behavior: { kind: "popover", Content: (props) => <TaskPopover {...props} report={reportTasks} /> } },
    });
    function reportTasks(done: number, total: number) {
      taskPill.update({ label: total ? messages.message("taskCount", { done, total }) : messages.message("tasks") });
    }
    pills.set(agent.id, [client.addComposerPill({
      id: "agy-account",
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      button: {
        title: messages.message("title"), icon: "UserRound", label: messages.message("choose"),
        behavior: { kind: "popover", Content: AccountPopover },
      },
    }), taskPill]);
  }

  void Promise.all([client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }),
    client.rpc(list, {}).then(state => state.providers ?? []).catch(() => []),
  ]).then(([{ subscription }, providers]) => {
    aliases = providers;
    if (lifetime.signal.aborted) return;
    let updated: Set<string> | undefined;
    subscription.subscribe({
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
    client.addSettingsScreen({ id: "accounts", title, icon: "UserRound", Component: AccountsScreen }),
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
      name: "orchestrator", context: "agent", description: messages.message("orchestrator"),
      argumentHint: "planner | executor | quality | balanced | default | inherit",
      async onSubmit({ agent, args }) {
        const [role, variant] = args.trim().split(/\s+/, 2);
        const { effective: accountId } = await client.rpc(sessionAccount, { agentId: agent.id });
        if (role === "default") await client.rpc(orchestratorEdit, { accountId, choice: { planner: null, executor: null } });
        else if (role === "inherit") await client.rpc(orchestratorEdit, { accountId, inherit: true });
        else if (role === "quality" || role === "balanced") {
          const { models } = await client.rpc(modelCatalog, { accountId });
          const choice = selectPreset(models.map(({ id }) => id), role);
          if (!choice) throw new Error("agy does not list model variants for that preset.");
          await client.rpc(orchestratorEdit, { accountId, choice });
        }
        else if ((role === "planner" || role === "executor") && variant) {
          await client.rpc(orchestratorEdit, { accountId, choice: { [role]: variant } });
        }
        client.openScreen({ screenId: "accounts", params: { agentId: agent.id } });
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
          if (matches.length !== 1) throw new Error("Select one Antigravity account by its full name or number.");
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
    for (const id of pills.keys()) remove(id);
    for (const stop of cleanup) stop();
  };
}
