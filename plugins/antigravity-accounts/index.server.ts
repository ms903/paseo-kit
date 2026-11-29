import { join } from "node:path";
import { registerArtifactModule } from "./server/artifacts/module";
import { randomUUID } from "node:crypto";
import { LoginSessions } from "./server/login";
import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import { ACCOUNT, assigned, cancelLogin, CREATED_MODEL, display, edit, finishLogin, isAgy, LEGACY_RUNTIME, list, login,
  MANUAL_ACCOUNT, migrate, PENDING, recover, refreshQuotas, resumeAccount, sessionAccount, sessionSwitch, signOut,
  startLogin, SYSTEM } from "./shared/accounts";
import { modelCatalog, orchestratorEdit } from "./shared/orchestrator";
import { Attribution, conversation } from "./server/attribution";
import { Orchestrator } from "./server/orchestrator";
import { answer, compactTool, questionOf, questionReplyPrefix, tasks } from "./shared/tools";
import { AccountStore, sessionChoice } from "./server/accounts";
import { paths, Profiles, recoverFiles } from "./server/profiles";
import { quotaSource } from "./server/quota";
import { LiveQuota } from "./server/live-quota";
import { AccountCooldowns, pickAccount, remainingFor } from "./server/routing";
import { noteRouting, TurnRecovery, turnBusy } from "./server/recovery";

type Paseo = PluginHandlerContext["paseo"];

export default function contribute(server: PluginServerContext) {
  const { data, gemini } = paths();
  registerArtifactModule(server, join(gemini, "antigravity-cli", "brain"));
  const profiles = new Profiles(data, gemini);
  const store = new AccountStore(profiles);
  const logins = new LoginSessions(profiles);
  const signingOut = new Set<string>();
  const quotas = new LiveQuota(store, (id) => logins.busy(id) || signingOut.has(id));
  const orchestrator = new Orchestrator(profiles);
  const cooldowns = new AccountCooldowns();
  const attribution = new Attribution(data);
  const adopting = new Map<string, string>();
  const preempting = new Map<string, { from: string; target: string }>();
  const switching = new Map<string, Promise<unknown>>();

  async function accountsView() {
    const state = await quotas.view();
    return { ...state, entries: state.entries.map((entry) => ({ ...entry,
      models: orchestrator.cached(entry.id)?.map(({ id }) => id), cooldowns: cooldowns.get(entry.id),
    })) };
  }

  async function updateQuota(id: string, force = false) {
    const result = await quotas.refresh(id, force);
    if (!result.issue && result.quota?.source === "agy" && !orchestrator.cached(id) &&
        !logins.busy(id) && !signingOut.has(id)) {
      void orchestrator.models(id).catch(() => undefined);
    }
    return result;
  }

  server.registerSettings(display);
  server.registerUsageSource(quotaSource(store, quotas));
  server.handle(list, accountsView);
  server.handle(refreshQuotas, async ({ accountId, force }) => {
    const { accounts } = await store.read();
    await Promise.all(accounts.filter(({ id }) => !accountId || accountId === id).map(({ id }) => updateQuota(id, force)));
    return accountsView();
  });
  server.handle(edit, async (input, { paseo }) => {
    if (input.action === "remove") {
      if (logins.busy(input.accountId) || signingOut.has(input.accountId)) throw new Error("Wait for sign-in to finish.");
      if ((await assignedSessions(paseo, input.accountId, { includePending: true, limit: 1 })).length) {
        throw new Error("Move this account's sessions before removing it from the picker.");
      }
      cooldowns.clear(input.accountId);
    }
    if (input.action === "remove" || input.action === "quota") {
      await quotas.cancel(input.accountId);
      quotas.invalidate(input.accountId);
    }
    await store.edit(input);
    return accountsView();
  });
  server.handle(recover, async ({ accountId, preview }) => {
    if (!(await store.read()).accounts.some((entry) => entry.id === accountId)) throw new Error("Account was removed.");
    return recoverFiles(profiles, accountId, preview);
  });
  server.handle(modelCatalog, async ({ accountId = SYSTEM }) => {
    if (logins.busy(accountId) || signingOut.has(accountId)) throw new Error("Wait for the account's sign-in operation.");
    await store.selectable(accountId);
    return { models: await orchestrator.models(accountId) };
  });
  server.handle(orchestratorEdit, async ({ accountId = SYSTEM, choice, inherit }) => {
    await store.selectable(accountId);
    return choice === undefined && inherit === undefined ? orchestrator.read(accountId) :
      orchestrator.edit(accountId, choice ?? {}, inherit);
  });
  server.handle(login, async ({ accountId }) => {
    if (!(await store.read()).accounts.some((account) => account.id === accountId)) throw new Error("Account was removed.");
    return { command: await profiles.loginCommand(accountId) };
  });

  server.handle(startLogin, async ({ accountId }) => {
    if (!(await store.read()).accounts.some((entry) => entry.id === accountId)) throw new Error("Account was removed.");
    if (signingOut.has(accountId)) throw new Error("This account is signing out.");
    return logins.start(accountId, async () => {
      await Promise.all([quotas.cancel(accountId), orchestrator.invalidate(accountId)]);
    });
  });
  server.handle(finishLogin, async ({ id, code }) => {
    const profile = logins.profileOf(id);
    const result = await logins.finish(id, code);
    if (result) return result;
    if (profile) {
      quotas.invalidate(profile);
      cooldowns.clear(profile);
      await store.recordQuota(profile, null);
      void updateQuota(profile, true).catch(() => undefined);
    }
    return { ok: true as const };
  });
  server.handle(cancelLogin, ({ id }) => {
    logins.cancel(id);
    return { ok: true as const };
  });
  server.handle(signOut, async ({ accountId }, { paseo }) => {
    if (logins.busy(accountId) || signingOut.has(accountId)) throw new Error("Wait for sign-in to finish.");
    signingOut.add(accountId);
    try {
      if (!(await store.read()).accounts.some(({ id }) => id === accountId)) throw new Error("Account was removed.");
      if ((await assignedSessions(paseo, accountId, { activeOnly: true, limit: 1 })).length) {
        throw new Error("Close or switch the account's open sessions before signing out.");
      }
      await Promise.all([quotas.cancel(accountId), orchestrator.invalidate(accountId)]);
      await profiles.signOut(accountId);
      quotas.invalidate(accountId);
      cooldowns.clear(accountId);
      await store.recordQuota(accountId, null);
      if ((await store.read()).defaultId === accountId) await store.edit({ action: "default", accountId: SYSTEM });
      return accountsView();
    } finally {
      signingOut.delete(accountId);
    }
  });
  server.handle(resumeAccount, async ({ accountId }) => {
    cooldowns.clear(accountId);
    return accountsView();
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

  function runtimeChoice(current: { id: string; metadata?: Readonly<Record<string, unknown>> | null }) {
    const choice = sessionChoice(current.metadata ?? {});
    const live = adopting.get(current.id) ?? preempting.get(current.id)?.target;
    return { effective: live ?? choice.effective, next: choice.next === live ? null : choice.next };
  }

  server.handle(sessionAccount, async ({ agentId }, { paseo }) => {
    const { current } = await agent(paseo, agentId);
    return { ...runtimeChoice(current), model: current.model, busy: turnBusy(current) };
  });
  function changeAccount(paseo: Paseo, agentId: string, next: string | null, when: "on-open" | "now", expected?: string) {
    return serialize(agentId, async () => {
    const { ref, current } = await agent(paseo, agentId);
    if (expected && (runtimeChoice(current).effective !== expected || runtimeChoice(current).next)) {
      throw new Error("The session's account changed before recovery.");
    }
    if (next) {
      await store.selectable(next);
      if (signingOut.has(next)) throw new Error("This account is signing out.");
      orchestrator.check(next, current.model);
    }
    const old = sessionChoice(current.metadata ?? {});
    if (!next || runtimeChoice(current).effective === next) {
      await ref.setMetadata({ [PENDING]: null });
      return { ok: true as const };
    }
    if (when === "now" && turnBusy(current)) {
      throw new Error("A turn is running. Queue the account for the next session open.");
    }

    await ref.setMetadata({ [PENDING]: next, ...(expected ? {} : { [MANUAL_ACCOUNT]: true }) });
    if (when === "now" && current.status !== "closed") {
      try {
        const latest = (await ref.refresh())?.agent;
        if (!latest || turnBusy(latest)) {
          throw new Error("A turn has started. Queue the switch for the next session open.");
        }
        const refreshed = (await ref.reload())?.agent;
        // Paseo retains the last turn's error even after successfully reopening the provider.
        if (!refreshed || refreshed.status === "error" || refreshed.status === "closed" ||
            (refreshed.lastError && refreshed.lastError !== current.lastError) || adopting.get(agentId) !== next) {
          throw new Error("The new account could not reopen the session.");
        }
        await ref.setMetadata({ [ACCOUNT]: next, [PENDING]: null, [LEGACY_RUNTIME]: null,
          ...(expected ? {} : { [MANUAL_ACCOUNT]: true }) });
        adopting.delete(agentId);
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
  const recovery = new TurnRecovery(accountsView, cooldowns, runtimeChoice,
    (paseo, id, from, to) => changeAccount(paseo, id, to, "now", from));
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
    await ref.send(response, { activeTurnBehavior: "steer", messageId: questionReplyPrefix + randomUUID() });
    answered.set(key, true);
    if (answered.size > 1000) answered.delete(answered.keys().next().value!);
    return { ok: true as const };
  }));

  async function assignedSessions(paseo: Paseo, id: string, options: { includePending?: boolean; activeOnly?: boolean; limit?: number } = {}) {
    const matches = [];
    const limit = options.limit ?? 500;
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const result = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 100, cursor } });
      for (const { agent: item } of result.entries) {
        const choice = runtimeChoice(item);
        if (isAgy(item.provider) && !item.archivedAt && !item.internal && (!options.activeOnly || item.status !== "closed") &&
            (choice.effective === id || (options.includePending && choice.next === id))) {
          matches.push(item);
          if (matches.length >= limit) return matches;
        }
      }
      cursor = result.pageInfo.nextCursor ?? undefined;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    } while (cursor);
    return matches;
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
      const requested = request.metadata?.[ACCOUNT];
      const model = request.config.model ?? null;
      const state = await accountsView();
      const automatic = requested === "auto" || (!requested && state.defaultId === "auto");
      let target = automatic ? pickAccount(state.entries, model, state.routing) : await store.preferred(requested);
      if (!target) throw new Error("No Antigravity account is eligible for Auto. Choose a signed-in account.");
      if (!requested && !automatic && model && state.routing.threshold > 0) {
        const entry = state.entries.find(({ id }) => id === target);
        const left = remainingFor(entry?.quota ?? null, model);
        if (left !== undefined && left <= state.routing.threshold) {
          target = pickAccount(state.entries, model, state.routing, new Set([target]), state.routing.threshold) ?? target;
        }
      }
      if (signingOut.has(target)) throw new Error("This account is signing out.");
      orchestrator.check(target, request.config.model);
      return { ...request, metadata: { ...request.metadata, [ACCOUNT]: target, [CREATED_MODEL]: model,
        [MANUAL_ACCOUNT]: typeof requested === "string" && requested !== "auto" } };
    }),
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      if (!isAgy(request.provider) || request.purpose === "history") return;
      const { effective, next } = sessionChoice(request.metadata);
      let target = next ?? effective;
      preempting.delete(request.agentId);
      const settings = (await store.read()).routing;
      if (!next && request.reason !== "create" && !request.metadata[MANUAL_ACCOUNT] && !switching.has(request.agentId) &&
          settings.threshold > 0) {
        const current = (await paseo.agents.ref(request.agentId).refresh().catch(() => null))?.agent;
        const model = current?.model ?? (typeof request.metadata[CREATED_MODEL] === "string" ? request.metadata[CREATED_MODEL] : null);
        if (model && current && !turnBusy(current)) {
          const state = await accountsView();
          const entry = state.entries.find(({ id }) => id === effective);
          const left = remainingFor(entry?.quota ?? null, model);
          if (left !== undefined && left <= settings.threshold) {
            const replacement = pickAccount(state.entries, model, settings, new Set([effective]), settings.threshold);
            if (replacement) {
              target = replacement;
              preempting.set(request.agentId, { from: effective, target });
            }
          }
        }
      }
      if (signingOut.has(target)) throw new Error("This account is signing out.");
      await store.selectable(target);
      if (next) adopting.set(request.agentId, target);
      else adopting.delete(request.agentId);
      if (target === SYSTEM) return;
      await orchestrator.apply(target);
      return { ...request, env: { ...request.env, ...profiles.environment(target) } };
    }),
    server.on("agent.turn_started", async ({ agent: item, turnId }, { paseo }) => {
      if (!isAgy(item.provider)) return;
      recovery.started(item.id, turnId);
      const current = (await paseo.agents.ref(item.id).refresh())?.agent;
      const id = conversation(current?.persistence);
      if (id && current) {
        await store.read();
        await attribution.record(id, runtimeChoice(current).effective, Date.now());
      }
    }),
    server.on("agent.turn_ended", ({ agent: item, outcome, turnId }, { paseo }) => {
      if (!isAgy(item.provider)) return;
      if (outcome.kind === "failed") {
        recovery.failed(paseo, item.id, turnId, outcome.error);
        return;
      }
      recovery.cancel(item.id);
      if (outcome.kind !== "completed") return;
      return serialize(item.id, async () => {
        const { ref, current } = await agent(paseo, item.id);
        const effective = runtimeChoice(current).effective;
        void updateQuota(effective).catch(() => undefined);
        const target = adopting.get(item.id);
        const preempt = preempting.get(item.id);
        const saved = sessionChoice(current.metadata ?? {});
        if (target && saved.next === target) {
          await ref.setMetadata({ [ACCOUNT]: target, [PENDING]: null, [LEGACY_RUNTIME]: null });
          adopting.delete(item.id);
        } else if (preempt && saved.next === null && saved.effective === preempt.from) {
          await ref.setMetadata({ [ACCOUNT]: preempt.target, [LEGACY_RUNTIME]: null });
          preempting.delete(item.id);
          const entries = (await store.read()).accounts;
          await noteRouting(paseo, item.id, { action: "switch", reason: "low-quota", attempt: 0,
            from: entries.find(({ id }) => id === preempt.from)?.label ?? preempt.from,
            to: entries.find(({ id }) => id === preempt.target)?.label ?? preempt.target });
        }
      });
    }),
    server.on("agent.closed", ({ agent }) => {
      if (!switching.has(agent.id)) recovery.cancel(agent.id);
      adopting.delete(agent.id);
      preempting.delete(agent.id);
    }),
    server.on("agent.archived", ({ agent }) => {
      recovery.cancel(agent.id);
      adopting.delete(agent.id);
      preempting.delete(agent.id);
    }),
  ];
  return () => {
    for (const off of stop) off();
    logins.stop();
    quotas.stop();
    orchestrator.stop();
    recovery.stop();
    adopting.clear();
    preempting.clear();
  };
}
