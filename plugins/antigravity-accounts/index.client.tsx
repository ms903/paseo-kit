import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AccountPopover, AccountsScreen, DraftAccount, QuotaShortcut } from "./client/accounts";
import { contributeTools, TaskPopover } from "./client/tools";
import { messages } from "./client/messages";
import { modelCatalog, orchestratorEdit, selectPreset } from "./shared/orchestrator";
import { isAgy, list, sessionSwitch } from "./shared/accounts";

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const pills = new Map<string, ReturnType<PluginClientContext["addComposerPill"]>[]>();
  let revision = 0;

  function remove(id: string) {
    pills.get(id)?.forEach((pill) => pill.remove());
    pills.delete(id);
  }

  function add(agent: { id: string; provider: string; workspaceId?: string | null; archivedAt?: string | null }) {
    if (!isAgy(agent.provider) || !agent.workspaceId || agent.archivedAt) {
      remove(agent.id);
      return;
    }
    if (pills.has(agent.id)) return;
    pills.set(agent.id, [client.addComposerPill({
      id: "agy-account",
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      button: {
        title: messages.message("title"), icon: "UserRound", label: messages.message("choose"),
        behavior: { kind: "popover", Content: AccountPopover },
      },
    }), client.addComposerPill({
      id: "agy-tasks", agentId: agent.id, workspaceId: agent.workspaceId,
      button: { title: messages.message("tasks"), icon: "ListChecks",
        behavior: { kind: "popover", Content: TaskPopover } },
    })]);
  }

  void client.paseo.agents.list({ subscribe: {}, signal: lifetime.signal }).then(({ subscription }) => {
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
    client.addComposerItem({ id: "account-draft", Component: DraftAccount }),
    client.addSidebarFooterItem({ id: "agy-quotas", title: messages.message("quotaTitle"), Component: QuotaShortcut }),
    client.addCommandCenterItem({
      id: "accounts", context: "global", title, icon: "UserRound",
      onSelect: ({ openScreen }) => openScreen({ screenId: "accounts" }),
    }),
    client.addSlashCommand({
      name: "orchestrator", context: "agent", description: messages.message("orchestrator"),
      argumentHint: "planner | executor | quality | balanced | default",
      async onSubmit({ agent, args }) {
        if (!isAgy(agent.provider)) throw new Error("Open an Antigravity session.");
        const [role, variant] = args.trim().split(/\s+/, 2);
        if (role === "default") await client.rpc(orchestratorEdit, { choice: { planner: null, executor: null } });
        else if (role === "quality" || role === "balanced") {
          const { models } = await client.rpc(modelCatalog, {});
          const choice = selectPreset(models.map(({ id }) => id), role);
          if (!choice) throw new Error("agy does not list model variants for that preset.");
          await client.rpc(orchestratorEdit, { choice });
        }
        else if ((role === "planner" || role === "executor") && variant) {
          await client.rpc(orchestratorEdit, { choice: { [role]: variant } });
        }
        client.openScreen({ screenId: "accounts", params: { agentId: agent.id } });
      },
    }),
    client.addSlashCommand({
      name: "account", context: "agent", description: messages.message("slash"), argumentHint: messages.message("slashHint"),
      async onSubmit({ agent, args }) {
        if (!isAgy(agent.provider)) throw new Error("Select an Antigravity session to change its account.");
        const name = args.trim().toLocaleLowerCase(client.i18n.locale);
        if (name) {
          const { entries } = await client.rpc(list, {});
          const index = /^\d+$/.test(name) ? Number(name) - 1 : -1;
          const matches = index >= 0 ? entries.slice(index, index + 1) :
            entries.filter((entry) => entry.label.toLocaleLowerCase(client.i18n.locale) === name);
          if (matches.length !== 1) throw new Error("Select one Antigravity account by its full name or number.");
          await client.rpc(sessionSwitch, {
            agentId: agent.id, next: matches[0].id,
            when: agent.status === "idle" ? "now" : "on-open",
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
