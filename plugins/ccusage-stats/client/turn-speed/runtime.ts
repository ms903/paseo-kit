import type { PluginClientContext } from "@getpaseo/plugin/client";
import { recordSessionSpeedRpc } from "../../shared/speed";
import { REASONING_CHARS_PER_TOKEN } from "../../shared/token-estimates";
import { createCalibration } from "./calibration";
import { parentAgentIdOf } from "./links";
import { DEFAULT_MAX_TOK_PER_SEC, type MeterState, type TurnSummary } from "./meter";
import { observeAgent, type AgentInfo } from "./observe";
import { createAgentSpeedStore, type AgentSpeedStore } from "./store";
import { summarizeTeam, type TeamMemberView, type TeamView } from "./team";
import { sampleTrend, type SpeedTrend } from "./trend";

export interface LiveTurnSpeed {
  phase: MeterState["phase"];
  turnId: string | null;
  state: MeterState;
  provider: string | null;
  model: string | null;
  charsPerToken: number;
  liveTokPerSec: number | null;
  trend: readonly (number | null)[];
  summary: TurnSummary;
  team: TeamView | null;
}

interface Attachment {
  store: AgentSpeedStore;
  stream?: ReturnType<typeof observeAgent>;
  unsubscribe: () => void;
  settleTimer?: ReturnType<typeof setTimeout>;
  trend?: SpeedTrend;
}

/** Scoped to one ccusage installation. The token pill's existing agent list supplies topology. */
export function createTurnSpeedRuntime(client: PluginClientContext) {
  const calibration = createCalibration(client);
  const book = new Map<string, AgentInfo>();
  const attachments = new Map<string, Attachment>();
  const watchers = new Map<string, { listeners: Set<() => void>; windowSeconds: number }>();
  const parents = new Map<string, string>();
  const unavailable = new Set<string>();
  const toolParents = new Map<string, string>();
  // Keep finished worker totals for this parent turn without holding its old timeline open.
  const recent = new Map<string, { start: number; members: Map<string, TeamMemberView> }>();
  const retryTimers = new Set<ReturnType<typeof setTimeout>>();
  const supportsFocus = typeof client.composers === "function";
  let roots = new Set<string>();
  let disposed = false;
  let revision = 0;
  let updating = false;
  let updateAgain = false;
  let redraw: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;

  function notify() {
    if (disposed || redraw !== undefined || !watchers.size) return;
    // Coalesce fast token streams while still updating timers during tool or permission waits.
    redraw = setTimeout(() => {
      redraw = undefined;
      revision++;
      for (const { listeners } of watchers.values()) for (const fn of listeners) fn();
    }, 100);
  }
  function members(id: string) {
    const list = [];
    for (const [child, entry] of attachments) {
      if (parents.get(child) !== id || child === id) continue;
      list.push({ id: child, title: book.get(child)?.title ?? null, model: entry.store.model, store: entry.store });
    }
    return list;
  }
  function sessionKey(provider: string | null | undefined, session: string) {
    return (provider ?? "") + "\0" + session;
  }
  function rememberParent(id: string, agent: AgentInfo) {
    const session = agent.runtimeInfo?.sessionId ?? agent.persistence?.sessionId;
    const parent = parentAgentIdOf(agent) || (session ? toolParents.get(sessionKey(agent.provider, session)) : undefined);
    const old = parents.get(id);
    if (parent && parent !== id) parents.set(id, parent);
    else parents.delete(id);
    return old !== parents.get(id);
  }
  function watchedRoots() {
    const focused = supportsFocus ? client.composers({ focused: true })[0] : undefined;
    return new Set([...watchers.keys()].filter(id => !unavailable.has(id) &&
      (!supportsFocus || (focused && client.composers({ agentId: id })[0] === focused))));
  }
  function stillVisible(agentId: string) {
    const visible = watchedRoots();
    const visited = new Set<string>();
    for (let id: string | undefined = agentId; id && !visited.has(id); id = parents.get(id)) {
      if (visible.has(id)) return true;
      visited.add(id);
    }
    return false;
  }
  function needsClock() {
    if (disposed || !watchers.size) return false;
    for (const entry of attachments.values()) {
      if (entry.store.isRunning()) return true;
    }
    if (supportsFocus) {
      for (const id of watchers.keys()) {
        if (book.get(id)?.status === "running") return true;
      }
    }
    return false;
  }
  function updateClock(fromTick = false) {
    if (!needsClock()) {
      // Allow an already-running focus poll to finish one final drain tick so a
      // hidden tab whose turn just ended unsubscribes on the next tick, then stop.
      if (!fromTick && clock !== undefined && supportsFocus && watchers.size > 1) return;
      if (clock !== undefined) {
        clearInterval(clock);
        clock = undefined;
      }
      return;
    }
    clock ??= setInterval(() => {
      // Web retains hidden chats in a React freeze boundary, so a pill's
      // effects can stay mounted after the focused composer changes.
      if (supportsFocus) {
        const focused = watchedRoots();
        if (focused.size !== roots.size || [...focused].some(id => !roots.has(id))) sync();
      }
      if (sampleTrends() || [...attachments.values()].some(entry => entry.store.isRunning())) notify();
      updateClock(true);
    }, 500);
  }
  function sampleTrends() {
    const second = Math.floor(Date.now() / 1_000);
    let changed = false;
    for (const id of roots) {
      const entry = attachments.get(id);
      const viewer = watchers.get(id);
      if (!entry?.store.isRunning() || !viewer || entry.trend?.second === second) continue;
      const rate = entry.store.liveTokPerSec(viewer.windowSeconds, DEFAULT_MAX_TOK_PER_SEC);
      const trend = sampleTrend(entry.trend, second, rate);
      if (trend !== entry.trend) {
        entry.trend = trend;
        changed = true;
      }
    }
    return changed;
  }
  function record(agentId: string, store: AgentSpeedStore, thinkingChars: number, thinkingMs: number, toolApproximate: boolean) {
    const { turnId, endedAt, phase, provisional } = store.state;
    if (!turnId || endedAt === null || phase !== "completed" || provisional) return;
    if (!stillVisible(agentId)) return;
    const summary = store.summary(endedAt);
    // Mid-turn attachments can report the tool intervals they saw, but no whole-turn rates.
    const toolMs = store.state.toolWaits.length && summary.toolMs >= 0 ? summary.toolMs : undefined;
    if (summary.partial && toolMs === undefined) return;
    const samples = [];
    const measuredAt = new Date(endedAt).toISOString();
    if (!summary.partial) for (const basis of ["decode", "whole-turn"] as const) {
      const rate = basis === "decode" ? summary.tokPerSecDecode : summary.tokPerSecTurn;
      if (!rate || !Number.isFinite(rate) || rate > DEFAULT_MAX_TOK_PER_SEC) continue;
      samples.push({
        turnId, measuredAt, basis, tokensPerSecond: rate, approximate: summary.approx,
        ttftMs: summary.prefillMs ?? undefined,
        durationMs: basis === "decode" && summary.decodeMs > 0 ? summary.decodeMs : undefined,
      });
    }
    const cacheReported = !summary.partial && store.state.usageCached !== null && summary.promptTokens > 0;
    const rate = !summary.partial && thinkingMs >= 100 ? thinkingChars * 1000 / (REASONING_CHARS_PER_TOKEN * thinkingMs) : 0;
    const thinking = rate > 0 && rate <= 5000 ? { thinkingRate: rate, thinkingMs } : undefined;
    const legacy = samples.length > 0 || summary.prefillMs !== null || cacheReported;
    if (!legacy && toolMs === undefined && !thinking) return;
    const observation = { turnId, firstMs: summary.prefillMs ?? undefined,
      prompt: cacheReported ? summary.promptTokens : undefined, cached: cacheReported ? summary.cachedTokens : undefined };
    const original = { agentId, samples, observation };
    const tool = toolMs === undefined ? undefined : { toolMs, ...(toolApproximate || summary.partial ? { toolApproximate: true } : {}) };
    const payload = { ...original, observation: { ...observation, ...tool, ...thinking } };
    // v0.9 hosts validate observations strictly. Preserve their original measurements on rejection.
    const send = () => client.rpc(recordSessionSpeedRpc, payload).catch(error => {
      if (disposed || !legacy || toolMs === undefined && !thinking) throw error;
      return client.rpc(recordSessionSpeedRpc, original);
    });
    // The daemon's completed-turn hook can run just after the client receives its terminal event.
    void send().then(result => {
      if (result.recorded || disposed) return;
      const timer = setTimeout(() => {
        retryTimers.delete(timer);
        if (!disposed) void send().catch(() => {});
      }, 350);
      retryTimers.add(timer);
    }).catch(() => {});
  }
  function attach(id: string) {
    const store = createAgentSpeedStore({
      agentId: id, now: Date.now, charsPerToken: calibration.effective,
      learnedCharsPerToken: calibration.get, onCalibration: calibration.set, cacheCounting: () => "auto",
    });
    const entry: Attachment = { store, unsubscribe: () => {} };
    attachments.set(id, entry);
    // The meter has already normalized snapshots and deltas. Time only adjacent reasoning growth.
    let previous = store.state, lastThinking: number | null = null, thinkingChars = 0, thinkingMs = 0;
    entry.unsubscribe = store.subscribe(() => {
      const state = store.state;
      if (state.turnId !== previous.turnId || state.startedAt !== previous.startedAt || state.phase === "idle") {
        lastThinking = null;
        thinkingChars = thinkingMs = 0;
      } else if (state.toolAt !== null || state.delegatedAt !== null || state.pausedAt !== null || state.steps !== previous.steps) {
        lastThinking = null;
      } else if (state.totalChars > previous.totalChars && state.lastTextAt !== null) {
        const growth = state.totalReasoningChars - previous.totalReasoningChars;
        const elapsed = lastThinking === null ? 0 : state.lastTextAt - lastThinking;
        if (growth > 0 && elapsed > 0 && elapsed <= 15_000) {
          thinkingChars += growth;
          thinkingMs += elapsed;
        }
        lastThinking = growth > 0 ? state.lastTextAt : null;
      }
      previous = state;
      const parent = parents.get(id);
      if (parent) {
        attachments.get(parent)?.stream?.syncWaits();
        if (store.state.provisional && entry.settleTimer === undefined) {
          // The agent list can announce idle just before its authoritative terminal stream event.
          entry.settleTimer = setTimeout(() => { entry.settleTimer = undefined; sync(); }, 1500);
        }
      }
      updateClock();
      notify();
    });
    try {
      entry.stream = observeAgent(client.paseo.agents.ref(id), store, book.get(id), {
        hasRunningChildren: () => members(id).some(member => member.store.isRunning()),
        maxRate: () => DEFAULT_MAX_TOK_PER_SEC,
        linkSession(session) {
          const key = sessionKey(store.provider, session);
          if (toolParents.get(key) === id) return;
          toolParents.set(key, id);
          // Some providers report only the child session in their tool call. Others publish
          // the linked agent after the tool call, which upsert below reconciles on arrival.
          for (const [child, agent] of book) {
            if ((agent.runtimeInfo?.sessionId ?? agent.persistence?.sessionId) === session && agent.provider === store.provider) {
              rememberParent(child, agent);
            }
          }
          sync();
        },
        completed(toolApproximate) {
          record(id, store, thinkingChars, thinkingMs, toolApproximate);
          clearTimeout(entry.settleTimer);
          entry.settleTimer = undefined;
          if (parents.has(id)) sync();
        },
      });
    } catch { /* A removed or disconnected agent can have no live timeline. */ }
  }
  function detach(id: string) {
    const entry = attachments.get(id);
    const parent = parents.get(id);
    const start = parent ? attachments.get(parent)?.store.state.startedAt : null;
    if (entry && parent && start != null && entry.store.state.phase !== "idle" && !entry.store.isRunning()) {
      const cache = recent.get(parent);
      const records = cache?.start === start ? cache.members : new Map<string, TeamMemberView>();
      const summary = entry.store.summary();
      records.delete(id);
      records.set(id, { id, title: book.get(id)?.title ?? null, model: entry.store.model, running: false,
        liveTokPerSec: null, estTokens: summary.estTokens, approx: summary.approx });
      if (records.size > 64) records.delete(records.keys().next().value!);
      recent.set(parent, { start, members: records });
    }
    recent.delete(id);
    clearTimeout(entry?.settleTimer);
    attachments.delete(id);
    entry?.unsubscribe();
    entry?.stream?.stop();
    for (const [key, parent] of toolParents) if (parent === id) toolParents.delete(key);
  }
  function sync() {
    if (disposed) return;
    if (updating) { updateAgain = true; return; }
    updating = true;
    try {
      do {
        updateAgain = false;
        roots = watchedRoots();
        const wanted = new Set(roots);
        // A descendant may itself be waiting on its own workers. Follow the transitive subtree,
        // keeping one attachment even if two open views share a worker.
        const children = new Map<string, string[]>();
        for (const [child, parent] of parents) {
          const entry = attachments.get(child);
          if (book.get(child)?.status !== "running" && !entry?.store.isRunning() && entry?.settleTimer === undefined) continue;
          const list = children.get(parent) ?? [];
          list.push(child);
          children.set(parent, list);
        }
        for (const id of wanted) for (const child of children.get(id) ?? []) wanted.add(child);
        for (const id of attachments.keys()) if (!wanted.has(id)) detach(id);
        for (const id of wanted) if (!attachments.has(id)) attach(id);
        for (const entry of attachments.values()) entry.stream?.syncWaits();
      } while (updateAgain);
    } finally {
      updating = false;
    }
    updateClock();
    notify();
  }
  return {
    upsert(row: AgentInfo) {
      if (disposed) return;
      if (row.archivedAt || row.status === "closed") { this.remove(row.id); return; }
      const restored = unavailable.delete(row.id);
      // Retain only meter fields from the shared list, never messages or permission payloads.
      const previous = book.get(row.id);
      const agent: AgentInfo = {
        id: row.id, title: row.title, provider: row.provider, model: row.model, status: row.status,
        activeTurn: row.activeTurn, pendingPermissions: row.pendingPermissions?.map(p => ({ id: p.id })),
        lastUsage: row.lastUsage, parentAgentId: parentAgentIdOf(row), runtimeInfo: row.runtimeInfo && { sessionId: row.runtimeInfo.sessionId },
        persistence: row.persistence && { sessionId: row.persistence.sessionId },
      };
      book.set(row.id, agent);
      const changed = rememberParent(row.id, agent);
      attachments.get(row.id)?.stream?.snapshot(agent);
      const focusChanged = supportsFocus && watchers.size > 0 && (() => {
        const focused = watchedRoots();
        return focused.size !== roots.size || [...focused].some(id => !roots.has(id));
      })();
      if ((changed || restored || focusChanged || (parents.has(row.id) && previous?.status !== row.status)) && watchers.size) sync();
      else {
        if (previous?.title !== row.title && attachments.has(row.id)) notify();
        updateClock();
      }
    },
    remove(id: string) {
      book.delete(id);
      const parent = parents.get(id);
      if (watchers.has(id)) unavailable.add(id);
      detach(id);
      parents.delete(id);
      notify();
      if (parent && watchers.size) sync();
    },
    clearAgents() {
      book.clear();
      parents.clear();
      toolParents.clear();
      unavailable.clear();
      if (watchers.size) sync();
    },
    watch(id: string, fn: () => void, windowSeconds = 5) {
      if (disposed || !id) return () => {};
      const viewer = watchers.get(id) ?? { listeners: new Set<() => void>(), windowSeconds };
      const entry = attachments.get(id);
      if (entry && viewer.windowSeconds !== windowSeconds) entry.trend = undefined;
      viewer.listeners.add(fn);
      viewer.windowSeconds = windowSeconds;
      watchers.set(id, viewer);
      calibration.load();
      sync();
      return () => {
        viewer.listeners.delete(fn);
        if (!viewer.listeners.size) { watchers.delete(id); unavailable.delete(id); }
        // React can transfer a visible pill to its popover in one commit. Let the new
        // observer attach before closing a live timeline and losing its current turn.
        queueMicrotask(() => {
          if (disposed) return;
          sync();
          if (!watchers.size) {
            clearInterval(clock); clock = undefined;
            clearTimeout(redraw); redraw = undefined;
          }
        });
      };
    },
    version: () => revision,
    read(id: string, windowSeconds: number): LiveTurnSpeed | null {
      if (supportsFocus && !attachments.has(id) && watchedRoots().has(id)) sync();
      const entry = attachments.get(id);
      if (!entry) return null;
      const { store } = entry;
      const now = Date.now();
      const summary = store.summary(now);
      const team = summarizeTeam(members(id), windowSeconds, now, DEFAULT_MAX_TOK_PER_SEC);
      team.running = Math.max(team.running, entry.stream?.openDelegates() ?? 0);
      if (team.running && !team.members.length) team.approx = true;
      const finished = recent.get(id);
      if (finished && finished.start === store.state.startedAt) {
        const activeIds = new Set(team.members.map(member => member.id));
        team.members = [...team.members, ...[...finished.members.values()].filter(member => !activeIds.has(member.id))];
      }
      return {
        phase: store.state.phase, turnId: store.state.turnId, state: store.state, model: store.model, provider: store.provider,
        charsPerToken: calibration.effective(store.model), summary,
        liveTokPerSec: store.liveTokPerSec(windowSeconds, DEFAULT_MAX_TOK_PER_SEC),
        trend: entry.trend?.points ?? [],
        team: team.members.length || team.running ? team : null,
      };
    },
    dispose() {
      disposed = true;
      clearInterval(clock);
      clock = undefined;
      clearTimeout(redraw);
      redraw = undefined;
      for (const timer of retryTimers) clearTimeout(timer);
      for (const id of attachments.keys()) detach(id);
      watchers.clear(); book.clear(); parents.clear(); toolParents.clear(); retryTimers.clear(); unavailable.clear(); recent.clear();
      calibration.dispose();
    },
  };
}
export type TurnSpeedRuntime = ReturnType<typeof createTurnSpeedRuntime>;
