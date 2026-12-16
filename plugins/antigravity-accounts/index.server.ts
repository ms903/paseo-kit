import { join } from "node:path";
import { registerArtifactModule } from "./server/artifacts/module";
import { registerSubagents } from "./server/subagents";
import { LoginSessions } from "./server/login";
import type { PluginServerContext, PluginHandlerContext } from "@getpaseo/plugin/server";
import { ACCOUNT, accountId, assigned, cancelLogin, CREATED_MODEL, display, edit, finishLogin, INITIAL_ROUTE, isAgy, LEGACY_RUNTIME, list, login,
  MANUAL_ACCOUNT, migrate, PENDING, recover, refreshQuotas, resumeAccount, sessionAccount, sessionSwitch, signOut,
  startLogin, SYSTEM } from "./shared/accounts";
import { Attribution, conversation } from "./server/attribution";
import { ModelCatalog } from "./server/models";
import { compactTool, tasks } from "./shared/tools";
import { AccountStore, sessionChoice } from "./server/accounts";
import { paths, Profiles, recoverFiles } from "./server/profiles";
import { quotaSource } from "./server/quota";
import { LiveQuota } from "./server/live-quota";
import { AccountCooldowns, pickAccount, remainingFor } from "./server/routing";
import { noteRouting, TurnRecovery, turnBusy } from "./server/recovery";

type Paseo = PluginHandlerContext["paseo"];
const AGY_METADATA_KEYS = new Set<string>([
  ACCOUNT,
  PENDING,
  LEGACY_RUNTIME,
  INITIAL_ROUTE,
  CREATED_MODEL,
  MANUAL_ACCOUNT,
]);

export default function contribute(server: PluginServerContext) {
  const { data, gemini } = paths();
  const brain = join(gemini, "antigravity-cli", "brain");
  registerArtifactModule(server, brain);
  const profiles = new Profiles(data, gemini);
  registerSubagents(server, brain, profiles);
  const store = new AccountStore(profiles);
  const logins = new LoginSessions(profiles);
  const signingOut = new Set<string>();
  const launching = new Map<string, string>();
  const quotas = new LiveQuota(store, (id) => logins.busy(id) || signingOut.has(id));
  const catalog = new ModelCatalog(profiles);
  const cooldowns = new AccountCooldowns();
  const attribution = new Attribution(data);
  const initial = new Map<string, { account: string; timer: ReturnType<typeof setTimeout> }>();
  const adopting = new Map<string, string>();
  const preempting = new Map<string, { from: string; target: string }>();
  const switching = new Map<string, Promise<unknown>>();

  async function accountsView() {
    const state = await quotas.view();
    return { ...state, providers: await profiles.agyProviders(), entries: state.entries.map((entry) => ({ ...entry,
      models: catalog.cached(entry.id)?.map(({ id }) => id), cooldowns: cooldowns.get(entry.id),
    })) };
  }

  async function updateQuota(id: string, force = false) {
    const result = await quotas.refresh(id, force);
    if (!result.issue && result.quota?.source === "agy" && !catalog.cached(id) &&
        !logins.busy(id) && !signingOut.has(id)) {
      void catalog.models(id).catch(() => undefined);
    }
    return result;
  }

  server.registerSettings(display);
  server.registerUsageSource(quotaSource(store, quotas));
  server.handle(list, accountsView);
  server.handle(refreshQuotas, async ({ accountId, force }) => {
    const { accounts } = await store.read();
    await Promise.all(accounts.filter(({ id }) => !accountId || accountId === id).map(({ id, quota }) => {
      // The plan and model catalog can finish after the account card has its numbers.
      void updateQuota(id, force).catch(() => undefined);
      return quotas.forUsage(id, quota);
    }));
    return accountsView();
  });
  server.handle(edit, async (input, { paseo }) => {
    if (input.action === "remove") {
      if (logins.busy(input.accountId) || signingOut.has(input.accountId) || [...launching.values()].includes(input.accountId)) throw new Error("Wait for sign-in or session startup to finish.");
      signingOut.add(input.accountId);
    }
    try {
      if (input.action === "remove") {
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
    } finally { if (input.action === "remove") signingOut.delete(input.accountId); }
  });
  server.handle(recover, async ({ accountId, preview }) => {
    if (!(await store.read()).accounts.some((entry) => entry.id === accountId)) throw new Error("Account was removed.");
    return recoverFiles(profiles, accountId, preview);
  });
  server.handle(login, async ({ accountId }) => {
    if (!(await store.read()).accounts.some((account) => account.id === accountId)) throw new Error("Account was removed.");
    return { command: await profiles.loginCommand(accountId) };
  });

  server.handle(startLogin, async ({ accountId }) => {
    if (!(await store.read()).accounts.some((entry) => entry.id === accountId)) throw new Error("Account was removed.");
    if (signingOut.has(accountId)) throw new Error("This account is signing out.");
    return logins.start(accountId, async () => {
      await Promise.all([quotas.cancel(accountId), catalog.invalidate(accountId)]);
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
    if (logins.busy(accountId) || signingOut.has(accountId) || [...launching.values()].includes(accountId)) throw new Error("Wait for sign-in or session startup to finish.");
    signingOut.add(accountId);
    try {
      if (!(await store.read()).accounts.some(({ id }) => id === accountId)) throw new Error("Account was removed.");
      if ((await assignedSessions(paseo, accountId, { activeOnly: true, limit: 1 })).length) {
        throw new Error("Close or switch the account's open sessions before signing out.");
      }
      await Promise.all([quotas.cancel(accountId), catalog.invalidate(accountId)]);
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
    if (!current || !await profiles.manages(current.provider) || current.archivedAt) throw new Error("This Antigravity session is unavailable.");
    return { ref, current };
  }

  function runtimeChoice(current: { id: string; metadata?: Readonly<Record<string, unknown>> | null }) {
    const choice = sessionChoice(current.metadata ?? {});
    const live = adopting.get(current.id) ?? preempting.get(current.id)?.target ?? initial.get(current.id)?.account;
    return { effective: live ?? choice.effective, next: choice.next === live ? null : choice.next };
  }

  server.handle(sessionAccount, async ({ agentId }, { paseo }) => {
    const { current } = await agent(paseo, agentId);
    return { ...runtimeChoice(current), model: current.model, busy: turnBusy(current) };
  });
  async function changeAccount(paseo: Paseo, agentId: string, next: string | null, when: "on-open" | "now", expected?: string) {
    await persistInitial(paseo, agentId);
    return serialize(agentId, async () => {
    const { ref, current } = await agent(paseo, agentId);
    if (expected && (runtimeChoice(current).effective !== expected || runtimeChoice(current).next)) {
      throw new Error("The session's account changed before recovery.");
    }
    if (next) {
      await store.selectable(next);
      if (signingOut.has(next)) throw new Error("This account is signing out.");
      catalog.check(next, current.model);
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
    const ref = paseo.agents.ref(agentId);
    const current = (await ref.refresh())?.agent;
    if (!current || current.internal) return { steps: [] };
    const managed =
      await profiles.manages(current.provider) ||
      isAgy(current.persistence?.provider) ||
      isAgy(current.runtimeInfo?.provider);
    if (!managed) return { steps: [] };
    const tail = await ref.timeline.refetch({ direction: "tail", limit: 160 });
    for (const { item } of [...tail.entries].reverse()) {
      if (item.type !== "tool_call" || item.name !== "update_steps" || item.status !== "completed") continue;
      const data = compactTool(item);
      if (data?.steps) return { steps: data.steps };
    }
    return { steps: [] };
  });

  async function assignedSessions(paseo: Paseo, id: string, options: { includePending?: boolean; activeOnly?: boolean; limit?: number } = {}) {
    const matches = [];
    const providers = await profiles.agyProviders();
    const limit = options.limit ?? 500;
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const result = await paseo.agents.list({ filter: { includeBackground: true }, page: { limit: 100, cursor } });
      for (const { agent: item } of result.entries) {
        const choice = runtimeChoice(item);
        if (isAgy(item.provider, providers) && !item.archivedAt && !item.internal && (!options.activeOnly || item.status !== "closed") &&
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

  // The provider starts before Paseo registers the child. Keep its actual choice visible to
  // immediate descendants until agent.create.after persists it. Failed launches have no created event.
  function forgetInitial(id: string) {
    clearTimeout(initial.get(id)?.timer);
    initial.delete(id);
  }

  async function persistInitial(paseo: Paseo, id: string) {
    if (!initial.has(id)) return;
    await serialize(id, async () => {
      const choice = initial.get(id);
      if (!choice) return;
      const ref = paseo.agents.ref(id);
      const snapshot = (await ref.refresh())?.agent;
      if (!snapshot) return;
      if (!snapshot.metadata?.[MANUAL_ACCOUNT] && !snapshot.metadata?.[PENDING]) {
        await ref.setMetadata({ [ACCOUNT]: choice.account, [INITIAL_ROUTE]: null });
      }
      if (initial.get(id) === choice) forgetInitial(id);
    });
  }

  async function implicitAccount(paseo: Paseo, labels: Readonly<Record<string, string>>, auto: boolean, model: string | null) {
    const parentId = labels["paseo.parent-agent-id"]?.trim();
    if (parentId && !auto) {
      const ref = paseo.agents.ref(parentId);
      const parentHost = labels["paseo.parent-server-id"];
      if (!parentHost || parentHost === ref.address.serverId) {
        const parent = (await ref.refresh())?.agent;
        if (!parent) throw new Error("Could not look up the parent session's account. Choose an account for this child.");
        if (await profiles.manages(parent.provider)) return runtimeChoice(parent).effective;
      }
    }
    const state = await accountsView();
    if (auto || state.defaultId === "auto") {
      const target = pickAccount(state.entries, model, state.routing);
      if (!target) throw new Error("No Antigravity account is eligible for Auto. Choose a signed-in account.");
      return target;
    }
    const target = await store.preferred(undefined);
    if (model && state.routing.threshold > 0) {
      const left = remainingFor(state.entries.find(entry => entry.id === target)?.quota ?? null, model);
      if (left !== undefined && left <= state.routing.threshold)
        return pickAccount(state.entries, model, state.routing, new Set([target]), state.routing.threshold) ?? target;
    }
    return target;
  }

  const stop = [
    server.addHook("agent.create.before", async ({ request }) => {
      if (!await profiles.manages(request.config.provider)) {
        const meta = request.metadata;
        if (!meta) return;
        const staleKeys = Object.keys(meta).filter(
          (key) => AGY_METADATA_KEYS.has(key) || key.startsWith("antigravity-accounts."),
        );
        if (staleKeys.length === 0) return;
        const cleaned = { ...meta };
        for (const key of staleKeys) delete cleaned[key];
        return { ...request, metadata: cleaned };
      }
      const requested = request.metadata?.[ACCOUNT];
      const explicit = accountId.safeParse(requested).data;
      return { ...request, metadata: { ...request.metadata, [ACCOUNT]: explicit ?? null,
        [INITIAL_ROUTE]: explicit ? null : requested === "auto" ? "auto" : "default",
        [CREATED_MODEL]: request.config.model ?? null, [MANUAL_ACCOUNT]: !!explicit } };
    }),
    server.addHook("agent.open.before", async ({ request }, { paseo }) => {
      if (request.purpose === "history" || !await profiles.manages(request.provider)) return;
      const { effective, next } = sessionChoice(request.metadata);
      const mode = request.metadata[INITIAL_ROUTE];
      const unboundChild = !!request.labels["paseo.parent-agent-id"] && !accountId.safeParse(request.metadata[ACCOUNT]).success;
      const firstChoice = !next && !request.metadata[MANUAL_ACCOUNT] && (mode === "auto" || mode === "default" || unboundChild);
      const model = typeof request.metadata[CREATED_MODEL] === "string" ? request.metadata[CREATED_MODEL] : null;
      let target = firstChoice ? initial.get(request.agentId)?.account ?? await implicitAccount(paseo, request.labels, mode === "auto", model) :
        next ?? effective;
      preempting.delete(request.agentId);
      const settings = (await store.read()).routing;
      if (!firstChoice && !next && request.reason !== "create" && !request.metadata[MANUAL_ACCOUNT] && !switching.has(request.agentId) &&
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
      launching.set(request.agentId, target);
      try {
        await store.selectable(target);
        if (firstChoice || request.reason === "create") catalog.check(target, model);
        if (firstChoice) {
          forgetInitial(request.agentId);
          const timer = setTimeout(() => initial.delete(request.agentId), 5 * 60_000);
          timer.unref();
          initial.set(request.agentId, { account: target, timer });
        }
        if (next) adopting.set(request.agentId, target);
        else adopting.delete(request.agentId);
        if (target === SYSTEM) return;
        return { ...request, env: { ...request.env, ...profiles.environment(target) } };
      } catch (error) { launching.delete(request.agentId); throw error; }
    }),
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
      launching.delete(agent.id);
      await persistInitial(paseo, agent.id);
    }),
    server.addHook("agent.turn.before", async ({ agent: item, turnId }, { paseo }) => {
      launching.delete(item.id);
      if (!await profiles.manages(item.provider)) return;
      await persistInitial(paseo, item.id);
      recovery.started(item.id, turnId);
      const current = (await paseo.agents.ref(item.id).refresh())?.agent;
      const id = conversation(current?.persistence);
      if (id && current) {
        await store.read();
        await attribution.record(id, runtimeChoice(current).effective, Date.now());
      }
    }),
    server.addHook("agent.turn.after", async ({ agent: item, outcome, turnId }, { paseo }) => {
      launching.delete(item.id);
      if (!await profiles.manages(item.provider)) return;
      if (outcome.kind === "failed") {
        recovery.failed(paseo, item.id, turnId, outcome.error);
        return;
      }
      recovery.cancel(item.id);
      if (outcome.kind !== "completed") return;
      await serialize(item.id, async () => {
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
    server.addHook("agent.close.after", async ({ agent }) => {
      launching.delete(agent.id);
      if (!switching.has(agent.id)) recovery.cancel(agent.id);
      forgetInitial(agent.id);
      adopting.delete(agent.id);
      preempting.delete(agent.id);
    }),
    server.addHook("agent.archive.after", async ({ agent }) => {
      launching.delete(agent.id);
      recovery.cancel(agent.id);
      forgetInitial(agent.id);
      adopting.delete(agent.id);
      preempting.delete(agent.id);
    }),
  ];
  return () => {
    for (const off of stop) off();
    logins.stop();
    quotas.stop();
    catalog.stop();
    recovery.stop();
    for (const id of initial.keys()) forgetInitial(id);
    launching.clear();
    adopting.clear();
    preempting.clear();
  };
}
