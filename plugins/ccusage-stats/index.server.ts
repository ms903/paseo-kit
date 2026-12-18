import { createAgentTree } from "./server/agent-tree";
import { createSessionDiagnostics, performanceTarget } from "./server/performance-history";
import { createAgentRoster } from "./server/agent-roster";
import { agyPerformanceRpc, diagnosticsRpc, rosterRpc } from "./shared/performance";
import { legacyAgyRates } from "./server/antigravity-attribution";
import { agyPricing, type AgyRates } from "./shared/pricing";
import v8 from "node:v8";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createReportCache } from "./server/report";
import { createSessionSpeed, emptySpeed } from "./server/session-speed";
import { createSessionMatcher } from "./server/sessions";
import { CCUSAGE_SETTINGS } from "./shared/settings";
import { recordSessionSpeedRpc, sessionSpeedRpc } from "./shared/speed";
import { turnCalibration } from "./shared/turn-calibration";
import { sessionDetailRpc, sessionListRpc, sessionUsageRpc, updatePricesRpc, usageReportRpc } from "./shared/usage";
import { requestsRpc } from "./shared/requests";
import { createRequestIndex } from "./server/requests";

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
  const agentTree = createAgentTree();
  const stopAgy = agySettings.subscribe((state) => {
    if (state.status === "ready") overrides = state.values.overrides;
    void readyRates.then(() => cache.invalidatePrices());
  });
  const matcher = createSessionMatcher(cache, agentTree);
  const diagnostics = createSessionDiagnostics(undefined, cache.agyPerformance);
  const speed = createSessionSpeed({ onObservation: diagnostics.observed });
  const roster = createAgentRoster(undefined, diagnostics.live, cache.agyRoster, agentTree);
  const settings = server.registerSettings(CCUSAGE_SETTINGS);
  server.registerSettings(turnCalibration);
  let trackSpeed = false;
  let seenSettings = false;
  const updateSpeed = (state: Awaited<ReturnType<typeof settings.read>>) => {
    trackSpeed = state.status === "ready" && state.values.showSessionSpeed;
    if (trackSpeed) {
      roster.resume();
    } else {
      speed.clear();
      diagnostics.clear();
      void roster.pause().catch(() => {});
    }
  };
  const stopSettings = settings.subscribe((state) => {
    seenSettings = true;
    updateSpeed(state);
  });
  const readySettings = settings.read().then((state) => {
    if (!seenSettings) updateSpeed(state);
  }).catch(() => {});
  server.handle(usageReportRpc, ({ refresh, retry, knownRevision }) => readyRates.then(() => cache.read(refresh || retry, knownRevision)));
  server.handle(requestsRpc, async (filters, { paseo }) => {
    await readyRates;
    await agentTree.sync(paseo);
    const treeContext = filters.treeAgentId ? await agentTree.treeSessions(paseo, filters.treeAgentId, filters.refresh) : undefined;
    return requests.query(filters, agentTree.snapshot().bindings, treeContext);
  });
  server.handle(updatePricesRpc, () => cache.updatePrices());
  server.handle(sessionListRpc, async (input, { paseo }) => cache.listSessions(input, await agentTree.sync(paseo)));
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
  server.handle(diagnosticsRpc, async (input, { paseo }) => {
    await readySettings;
    return trackSpeed ? diagnostics.read(paseo, input.target, input.backfill) : { turn: null, baseline: {} };
  });
  server.handle(rosterRpc, async (input, { paseo }) => {
    await readySettings;
    return trackSpeed ? roster.read(paseo, input.agentId, input.scope) : { members: [], partial: false };
  });
  server.handle(agyPerformanceRpc, async (input, { paseo }) => {
    await readySettings;
    if (!trackSpeed) return null;
    const target = await performanceTarget(paseo, input);
    return target?.provider === "antigravity" ? cache.agyPerformance(target.sessionId) : null;
  });
  const stopTurnBefore = server.addHook("agent.turn.before", async (event, { paseo }) => {
    agentTree.onTurnStarted(paseo, event.agent);
    if (trackSpeed) diagnostics.begin(paseo, event.agent.id, event.turnId);
  });
  // A finished turn may establish a provider session id.
  const stopTurnAfter = server.addHook("agent.turn.after", async (event, { paseo }) => {
    agentTree.onTurnEnded(paseo, event.agent);
    matcher.forget(event.agent.id);
    if (trackSpeed) diagnostics.end(paseo, event.agent.id, event.turnId);
    if (trackSpeed && event.outcome.kind === "completed") {
      void speed.complete(paseo, event.agent.id, event.turnId).catch(() => {});
    }
  });
  return async () => {
    stopTurnBefore?.();
    stopTurnAfter?.();
    await stopSettings?.();
    await stopAgy?.();
    cache.stop();
    await Promise.all([speed.stop(), diagnostics.stop(), roster.stop(), requests.stop(), agentTree.stop()]);
  };
}
