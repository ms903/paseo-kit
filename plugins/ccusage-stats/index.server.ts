import { createSessionDiagnostics, performanceTarget } from "./server/performance-history";
import { createAgentRoster } from "./server/agent-roster";
import { agyPerformanceRpc, diagnosticsRpc, rosterRpc } from "./shared/performance";
import { legacyAgyRates } from "./server/agy-analysis";
import { agyAnalysis, agyPricing, type AgyRates } from "./shared/agy-analysis";
import v8 from "node:v8";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createReportCache } from "./server/report";
import { createSessionSpeed, emptySpeed } from "./server/session-speed";
import { createSessionMatcher, sessionTarget } from "./server/sessions";
import { CCUSAGE_SETTINGS } from "./shared/settings";
import { recordSessionSpeedRpc, sessionSpeedRpc } from "./shared/speed";
import { turnCalibration } from "./shared/turn-calibration";
import { sessionDetailRpc, sessionListRpc, sessionUsageRpc, updatePricesRpc, usageReportRpc } from "./shared/usage";
import { canonicalRequestSession, requestsRpc } from "./shared/requests";
import { bindingKey, createRequestIndex, type RequestBindings } from "./server/requests";

// The plugin process validates every daemon message with one generated function of about 11 MB
// (`safeParse_WSOutboundMessageSchema` in @getpaseo/protocol). Once it is hot, V8's Maglev compiler
// optimizes it on a worker thread, taking about 500 MB of native memory per compile, and again after
// each deopt; glibc keeps that memory, so the process grew past 2.6 GB. Turbofan already skips a
// function this large, so without Maglev it stays in the interpreter. The flag must be set before
// the function gets hot, and this bundle is evaluated before the daemon client connects.
v8.setFlagsFromString("--no-maglev");

export default function contribute(server: PluginServerContext) {
  const agySettings = server.registerSettings(agyPricing);
  let overrides: AgyRates | undefined;
  const inheritedRates = legacyAgyRates();
  let inherited: AgyRates = {};
  const readyRates = Promise.all([inheritedRates, agySettings.read()]).then(([legacy, state]) => {
    inherited = legacy;
    if (state.status === "ready") overrides = state.values.overrides;
  });
  const cache = createReportCache(undefined, undefined, () => overrides ?? inherited);
  const requests = createRequestIndex({ catalog: () => cache.requestPrices(), rates: () => overrides ?? inherited });
  let boundAt = 0, bound: RequestBindings = new Map(), bindingJob: Promise<RequestBindings> | undefined;
  const stopAgy = agySettings.subscribe((state) => {
    if (state.status === "ready") overrides = state.values.overrides;
    void readyRates.then(() => cache.read(true));
  });
  const matcher = createSessionMatcher(cache);
  const diagnostics = createSessionDiagnostics();
  const speed = createSessionSpeed({ onObservation: diagnostics.observed });
  const roster = createAgentRoster(undefined, diagnostics.live, cache.agyRoster);
  const settings = server.registerSettings(CCUSAGE_SETTINGS);
  server.registerSettings(turnCalibration);
  let trackSpeed = false;
  const updateSpeed = (state: Awaited<ReturnType<typeof settings.read>>) => {
    trackSpeed = state.status === "ready" && state.values.showSessionSpeed;
    if (!trackSpeed) { speed.clear(); diagnostics.clear(); void roster.stop().catch(() => {}); }
  };
  const stopSettings = settings.subscribe(updateSpeed);
  void settings.read().then(updateSpeed).catch(() => {});
  server.handle(usageReportRpc, ({ refresh, retry, knownRevision }) => readyRates.then(() => cache.read(refresh || retry, knownRevision)));
  server.handle(requestsRpc, async (filters, { paseo }) => {
    await readyRates;
    if (Date.now() - boundAt > 30_000) {
      bindingJob ??= (async () => {
        const next = new Map<string, { id: string; title: string | null }>();
        let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          const page = await paseo.agents.list({ page: { limit: 100, cursor } });
          for (const { agent } of page.entries) {
            const { provider, sessionId } = sessionTarget(agent);
            if (provider && sessionId && ["antigravity", "codex", "grok"].includes(provider))
              next.set(bindingKey(provider, canonicalRequestSession(provider, sessionId)), { id: agent.id, title: agent.title });
          }
          cursor = page.pageInfo.nextCursor ?? undefined;
          if (!cursor || seen.has(cursor)) break;
          seen.add(cursor);
        } while (seen.size < 50);
        bound = next; boundAt = Date.now(); return next;
      })().finally(() => { bindingJob = undefined; });
      await bindingJob;
    }
    return requests.query(filters, bound);
  });
  server.handle(agyAnalysis, async (filters, { paseo }) => {
    await readyRates;
    const bySession = new Map<string, { id: string; title: string | null }>();
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const result = await paseo.agents.list({ page: { limit: 100, cursor } });
      for (const { agent } of result.entries) {
        const { provider, sessionId } = sessionTarget(agent);
        if (provider === "antigravity" && sessionId && !agent.internal) bySession.set(sessionId, { id: agent.id, title: agent.title });
      }
      cursor = result.pageInfo.nextCursor ?? undefined;
      if (!cursor || seen.has(cursor)) break;
      seen.add(cursor);
    } while (seen.size < 15);
    return cache.antigravityAnalysis(filters, bySession);
  });
  server.handle(updatePricesRpc, () => cache.updatePrices());
  server.handle(sessionListRpc, (input) => cache.listSessions(input));
  server.handle(sessionUsageRpc, (input, { paseo }) => matcher.resolve(input, paseo));
  server.handle(sessionDetailRpc, (input, { paseo }) => matcher.detail(input, paseo));
  server.handle(sessionSpeedRpc, async (input, { paseo }) => {
    const state = await settings.read();
    return state.status === "ready" && state.values.showSessionSpeed
      ? speed.read(input, paseo) : emptySpeed;
  });
  server.handle(recordSessionSpeedRpc, async (input) => {
    const state = await settings.read();
    return { recorded: state.status === "ready" && state.values.showSessionSpeed && await speed.record(input) };
  });
  server.handle(diagnosticsRpc, (input, { paseo }) => trackSpeed ? diagnostics.read(paseo, input.target, input.backfill) : { turn: null, baseline: {} });
  server.handle(rosterRpc, (input, { paseo }) => trackSpeed ? roster.read(paseo, input.agentId, input.scope) : { members: [], partial: false });
  server.handle(agyPerformanceRpc, async (input, { paseo }) => {
    if (!trackSpeed) return null;
    const target = await performanceTarget(paseo, input);
    return target?.provider === "antigravity" ? cache.agyPerformance(target.sessionId) : null;
  });
  server.on("agent.turn_started", (event, { paseo }) => {
    if (trackSpeed) diagnostics.begin(paseo, event.agent.id, event.turnId);
  });
  // A finished turn may establish a provider session id.
  server.on("agent.turn_ended", (event, { paseo }) => {
    boundAt = 0;
    matcher.forget(event.agent.id);
    if (trackSpeed) diagnostics.end(paseo, event.agent.id, event.turnId);
    if (trackSpeed && event.outcome.kind === "completed") {
      void speed.complete(paseo, event.agent.id, event.turnId).catch(() => {});
    }
  });
  return async () => {
    await stopSettings?.();
    await stopAgy?.();
    cache.stop();
    await Promise.all([speed.stop(), diagnostics.stop(), roster.stop(), requests.stop()]);
  };
}
