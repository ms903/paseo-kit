import { LoginSessions } from "./server/login";
import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import { ACCOUNT, assigned, cancelLogin, display, edit, finishLogin, isAgy, LEGACY_RUNTIME, list, login, migrate, PENDING, recover, sessionAccount, sessionSwitch, startLogin, SYSTEM } from "./shared/accounts";
import { modelCatalog, orchestratorEdit } from "./shared/orchestrator";
import { Attribution, conversation } from "./server/attribution";
import { Orchestrator } from "./server/orchestrator";
import { answer, compactTool, questionOf, tasks } from "./shared/tools";
import { AccountStore, sessionChoice } from "./server/accounts";
import { paths, Profiles, recoverFiles } from "./server/profiles";
import { quotaSource } from "./server/quota";

type Paseo = PluginHandlerContext["paseo"];

export default function contribute(server: PluginServerContext) {
  const { data, gemini } = paths();
  const profiles = new Profiles(data, gemini);
  const store = new AccountStore(profiles);
  const logins = new LoginSessions(profiles);
  const orchestrator = new Orchestrator(profiles);
  const attribution = new Attribution(data);
  const adopting = new Map<string, string>();
  const switching = new Map<string, Promise<unknown>>();
  server.registerSettings(display);
  server.registerUsageSource(quotaSource(store));
  server.handle(list, async () => store.view(await store.read()));
  server.handle(edit, async (input, { paseo }) => {
    if (input.action === "remove" && (await assignedSessions(paseo, input.accountId)).length) {
      throw new Error("Move this account's sessions before removing it from the picker.");
    }
    return store.edit(input);
  });
  server.handle(recover, async ({ accountId }) => {
    if (!(await store.read()).accounts.some((entry) => entry.id === accountId)) throw new Error("Account was removed.");
    return recoverFiles(profiles, accountId);
  });
  server.handle(modelCatalog, async ({ accountId = SYSTEM }) => {
    await store.selectable(accountId);
    return { models: await orchestrator.models(accountId) };
  });
  server.handle(orchestratorEdit, async ({ accountId = SYSTEM, choice }) => {
    await store.selectable(accountId);
    return choice === undefined ? orchestrator.read(accountId) : orchestrator.edit(accountId, choice);
  });
  server.handle(login, async ({ accountId }) => {
    if (accountId === SYSTEM) return { command: "agy" };
    if (!(await store.read()).accounts.some((account) => account.id === accountId)) throw new Error("Account was removed.");
    return { command: await profiles.loginCommand(accountId) };
  });

  server.handle(startLogin, async ({ accountId }) => {
    if (!(await store.read()).accounts.some((entry) => entry.id === accountId)) throw new Error("Account was removed.");
    return logins.start(accountId);
  });
  server.handle(finishLogin, async ({ id, code }) => {
    await logins.finish(id, code);
    return { ok: true as const };
  });
  server.handle(cancelLogin, ({ id }) => {
    logins.cancel(id);
    return { ok: true as const };
  });

  function serialize<T>(agentId: string, run: () => Promise<T>): Promise<T> {
    const next = (switching.get(agentId) ?? Promise.resolve()).catch(() => undefined).then(run);
    switching.set(agentId, next);
    return next.finally(() => {
      if (switching.get(agentId) === next) switching.delete(agentId);
    });
  }

  async function agent(paseo: Paseo, id: string) {
    const ref = paseo.agents.ref(id);
    const current = (await ref.refresh())?.agent;
    if (!current || !isAgy(current.provider) || current.archivedAt) throw new Error("This Antigravity session is unavailable.");
    return { ref, current };
  }

  server.handle(sessionAccount, async ({ agentId }, { paseo }) => sessionChoice((await agent(paseo, agentId)).current.metadata ?? {}));
  function changeAccount(paseo: Paseo, agentId: string, next: string | null, when: "on-open" | "now") {
    return serialize(agentId, async () => {
    const { ref, current } = await agent(paseo, agentId);
    if (next) {
      await store.selectable(next);
      orchestrator.check(next, current.model);
    }
    const old = sessionChoice(current.metadata ?? {});
    if (!next || old.effective === next) {
      await ref.setMetadata({ [PENDING]: null });
      return { ok: true as const };
    }
    if (when === "now" && (current.activeTurn || current.status === "running" || current.status === "initializing")) {
      throw new Error("A turn is running. Queue the account for the next session open.");
    }

    await ref.setMetadata({ [PENDING]: next });
    if (when === "now" && current.status !== "closed") {
      try {
        const latest = (await ref.refresh())?.agent;
        if (!latest || latest.status === "running" || latest.status === "initializing" || latest.activeTurn) {
          throw new Error("A turn has started. Queue the switch for the next session open.");
        }
        const refreshed = (await ref.reload())?.agent;
        if (!refreshed || refreshed.lastError || adopting.get(agentId) !== next) {
          throw new Error("The new account could not reopen the session.");
        }
        await ref.setMetadata({ [ACCOUNT]: next, [PENDING]: null, [LEGACY_RUNTIME]: null });
      } catch (error) {
        await ref.setMetadata({ [PENDING]: old.next });
        if (adopting.get(agentId) === next) {
          adopting.delete(agentId);
          if (old.next === null) await ref.reload().catch(() => undefined);
        }
        throw error;
      }
    }
    return { ok: true as const };
    });
  }
  server.handle(sessionSwitch, ({ agentId, next, when }, { paseo }) => changeAccount(paseo, agentId, next, when));

  server.handle(tasks, async ({ agentId }, { paseo }) => {
    const { ref } = await agent(paseo, agentId);
    const tail = await ref.timeline.refetch({ direction: "tail", limit: 160 });
    for (const { item } of [...tail.entries].reverse()) {
      if (item.type !== "tool_call" || item.name !== "update_steps" || item.status !== "completed") continue;
      const data = compactTool(item);
      if (data?.steps) return { steps: data.steps };
    }
    return { steps: [] };
  });

  const answered = new Map<string, true>();
  server.handle(answer, ({ agentId, callId, response }, { paseo }) => serialize(agentId, async () => {
    const key = agentId + "/" + callId;
    if (answered.has(key)) throw new Error("This question already has an answer.");
    const { ref } = await agent(paseo, agentId);
    const tail = await ref.timeline.refetch({ direction: "tail", limit: 160 });
    const entries = [...tail.entries].reverse();
    let pending = false;
    for (const { item } of entries) {
      // Later user input already advanced the conversation.
      if (item.type === "user_message") break;
      if (item.type !== "tool_call") continue;
      const data = questionOf(item);
      if (!data) continue;
      pending = data.callId === callId && !data.result && data.status !== "canceled" && data.status !== "failed";
      break;
    }
    if (!pending) throw new Error("This question is no longer waiting for a reply.");
    await ref.send(response, { activeTurnBehavior: "steer" });
    answered.set(key, true);
    if (answered.size > 1000) answered.delete(answered.keys().next().value!);
    return { ok: true as const };
  }));

  async function assignedSessions(paseo: Paseo, id: string) {
    const matches = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const result = await paseo.agents.list({ page: { limit: 100, cursor } });
      for (const { agent: item } of result.entries) {
        if (isAgy(item.provider) && !item.archivedAt && !item.internal && sessionChoice(item.metadata ?? {}).effective === id) {
          matches.push(item);
        }
      }
      cursor = result.pageInfo.nextCursor ?? undefined;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    } while (matches.length < 500);
    return matches.slice(0, 500);
  }
  server.handle(assigned, async ({ accountId }, { paseo }) => ({
    entries: (await assignedSessions(paseo, accountId)).map((item) => ({
      id: item.id, title: item.title, workspaceId: item.workspaceId ?? null,
    })),
  }));
  server.handle(migrate, async ({ from, to, mode }, { paseo }) => {
    if (from === to) throw new Error("Select a different account.");
    await store.selectable(to);
    let changed = 0;
    let skipped = 0;
    for (const entry of await assignedSessions(paseo, from)) {
      const latest = (await paseo.agents.ref(entry.id).refresh())?.agent;
      if (!latest || latest.archivedAt || (mode === "closed" && latest.status !== "closed") ||
          sessionChoice(latest.metadata ?? {}).effective !== from) {
        skipped++;
        continue;
      }
      try {
        await changeAccount(paseo, latest.id, to, mode === "now" ? "now" : "on-open");
        changed++;
      } catch {
        skipped++;
      }
    }
    return { changed, skipped };
  });

  const stop = [
    server.addHook("agent.create.before", async ({ request }) => {
      if (!isAgy(request.config.provider)) return;
      const target = await store.preferred(request.metadata?.[ACCOUNT]);
      orchestrator.check(target, request.config.model);
      return { ...request, metadata: { ...request.metadata, [ACCOUNT]: target } };
    }),
    server.addHook("agent.open.before", async ({ request }) => {
      if (!isAgy(request.provider) || request.purpose === "history") return;
      const { effective, next } = sessionChoice(request.metadata);
      const target = next ?? effective;
      await store.selectable(target);
      if (next) adopting.set(request.agentId, target);
      else adopting.delete(request.agentId);
      if (target === SYSTEM) return;
      return { ...request, env: { ...request.env, ...profiles.environment(target) } };
    }),
    server.on("agent.turn_started", async ({ agent: item }, { paseo }) => {
      if (!isAgy(item.provider)) return;
      const current = (await paseo.agents.ref(item.id).refresh())?.agent;
      const id = conversation(current?.persistence);
      if (id && current) {
        await store.read();
        await attribution.record(id, adopting.get(item.id) ?? sessionChoice(current.metadata ?? {}).effective, Date.now());
      }
    }),
    server.on("agent.turn_ended", ({ agent: item, outcome }, { paseo }) => {
      const target = adopting.get(item.id);
      if (!target || outcome.kind !== "completed") return;
      return serialize(item.id, async () => {
        const { ref, current } = await agent(paseo, item.id);
        if (sessionChoice(current.metadata ?? {}).next !== target) return;
        await ref.setMetadata({ [ACCOUNT]: target, [PENDING]: null, [LEGACY_RUNTIME]: null });
        adopting.delete(item.id);
      });
    }),
    server.on("agent.closed", ({ agent }) => { adopting.delete(agent.id); }),
    server.on("agent.archived", ({ agent }) => { adopting.delete(agent.id); }),
  ];
  return () => {
    for (const off of stop) off();
    logins.stop();
    adopting.clear();
  };
}
