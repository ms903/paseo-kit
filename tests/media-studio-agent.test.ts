import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { PREVIEW_TOOL_NAME } from "../plugins/media-studio/shared/cards";
import { DEFAULT_SETTINGS, type MediaStudioSettings } from "../plugins/media-studio/shared/settings";
import { registerAgentFeatures, type AgentFeatureDeps } from "../plugins/media-studio/server/agent";
import { createLimiter, run } from "../plugins/media-studio/server/ffmpeg";
import type { Located } from "../plugins/media-studio/server/hosts";
import type { ProbeDetails } from "../plugins/media-studio/server/probe";

function createHarness(
  settings: MediaStudioSettings = { ...DEFAULT_SETTINGS },
  deps: Partial<AgentFeatureDeps> = {},
) {
  const hooks = new Map<string, (payload: any, context: any) => Promise<any>>();
  const server = {
    addHook(name: string, handler: (payload: any, context: any) => Promise<any>) {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  } as unknown as PluginServerContext;
  registerAgentFeatures(server, () => settings, {
    allowedRemoteHosts: async () => [],
    ...deps,
  });
  return {
    openBefore: hooks.get("agent.open.before")!,
  };
}

function baseOpenRequest(overrides: Partial<PluginSessionOpenRequest> = {}): PluginSessionOpenRequest {
  return {
    agentId: "agent-1",
    workspaceId: "ws-1",
    provider: "claude",
    cwd: "/tmp/work",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    capabilities: {
      tools: true,
      disabledTools: [],
      appendSystemPrompt: true,
      mcpServers: true,
    },
    tools: [],
    env: {},
    mcpServers: {},
    ...overrides,
  };
}

function fakeProbeDetails(location: Located): ProbeDetails {
  return {
    location,
    path: location.ref,
    name: location.path.split("/").at(-1) ?? "clip.mp4",
    kind: "video",
    size: 1024,
    modifiedAt: "2026-12-13T00:00:00.000Z",
    duration: 5.5,
    width: 1280,
    height: 720,
    fps: 30,
    videoCodec: "h264",
    audioCodec: "aac",
    sampleRate: 48000,
    channels: 2,
    bitRate: 1_000_000,
    hasVideo: true,
    hasAudio: true,
    videoProfile: "High",
    videoLevel: 40,
    pixelFormat: "yuv420p",
  };
}

test("agent.open.before respects capabilities.tools === false, capabilities.disabledTools, and legacy hosts without capabilities", async () => {
  const { openBefore } = createHarness();

  // capabilities.tools === false -> do not register preview_media
  const disabledAll = await openBefore(
    {
      request: baseOpenRequest({
        capabilities: { tools: false, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
      }),
    },
    {},
  );
  assert.equal(disabledAll, undefined);

  // capabilities.disabledTools contains preview_media -> filter it out
  const disabledTool = await openBefore(
    {
      request: baseOpenRequest({
        capabilities: { tools: true, disabledTools: [PREVIEW_TOOL_NAME], appendSystemPrompt: true, mcpServers: true },
      }),
    },
    {},
  );
  assert.equal(disabledTool, undefined);

  // capabilities.disabledTools excludes other tools -> still attach preview_media
  const otherDisabled = await openBefore(
    {
      request: baseOpenRequest({
        capabilities: { tools: true, disabledTools: ["other_tool"], appendSystemPrompt: true, mcpServers: true },
      }),
    },
    {},
  );
  assert.equal(otherDisabled?.tools.length, 1);
  assert.equal(otherDisabled?.tools[0]?.name, PREVIEW_TOOL_NAME);

  // Legacy host omitting capabilities -> backward-compatible registration
  const legacyReq = baseOpenRequest();
  delete (legacyReq as { capabilities?: unknown }).capabilities;
  const legacyResult = await openBefore({ request: legacyReq }, {});
  assert.equal(legacyResult?.tools.length, 1);
  assert.equal(legacyResult?.tools[0]?.name, PREVIEW_TOOL_NAME);
});

test("preview_media stops immediately on pre-aborted AbortSignal without probing", async () => {
  const probed: string[] = [];
  const { openBefore } = createHarness(undefined, {
    locate: async (input) => ({ host: {} as any, path: input, ref: input }),
    probe: async (location) => {
      probed.push(location.ref);
      return fakeProbeDetails(location);
    },
  });
  const result = await openBefore({ request: baseOpenRequest() }, {});
  const tool = result.tools[0];
  assert.ok(tool);

  const controller = new AbortController();
  controller.abort(new Error("user canceled"));
  await assert.rejects(
    tool.execute(
      { paths: ["/tmp/a.mp4", "/tmp/b.mp4"] },
      { agent: { id: "agent-1", cwd: "/tmp" }, signal: controller.signal },
    ),
    /user canceled/,
  );
  assert.deepEqual(probed, []);
});

test("preview_media forwards AbortSignal into probe and stops remaining files when canceled mid-loop", async () => {
  const probed: string[] = [];
  const seenSignals: (AbortSignal | undefined)[] = [];
  const controller = new AbortController();
  const { openBefore } = createHarness(undefined, {
    locate: async (input) => ({ host: {} as any, path: input, ref: input }),
    probe: async (location, options) => {
      probed.push(location.ref);
      seenSignals.push(options?.signal);
      if (probed.length === 1) {
        return new Promise((_resolve, reject) => {
          const onAbort = () => {
            const err = new Error("canceled mid-probe");
            err.name = "AbortError";
            reject(err);
          };
          options?.signal?.addEventListener("abort", onAbort, { once: true });
          controller.abort();
        });
      }
      return fakeProbeDetails(location);
    },
  });
  const result = await openBefore({ request: baseOpenRequest() }, {});
  const tool = result.tools[0];
  assert.ok(tool);

  await assert.rejects(
    tool.execute(
      { paths: ["/tmp/first.mp4", "/tmp/second.mp4", "/tmp/third.mp4"] },
      { agent: { id: "agent-1", cwd: "/tmp" }, signal: controller.signal },
    ),
    /canceled mid-probe/,
  );
  assert.deepEqual(probed, ["/tmp/first.mp4"]);
  assert.equal(seenSignals[0], controller.signal);
});

test("ffmpeg run and limiter abort promptly when AbortSignal fires", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const pending = run(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
    timeoutMs: 10_000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 60);
  await assert.rejects(pending, { name: "AbortError" });
  assert.ok(Date.now() - started < 3000, "child process should terminate promptly on abort");

  // Queued limiter task aborts without waiting for the running slot to finish
  const limited = createLimiter(1);
  let release!: () => void;
  const blocker = limited(() => new Promise<void>((resolve) => { release = resolve; }));
  const queuedAbort = new AbortController();
  let queuedRan = false;
  const queued = limited(async () => {
    queuedRan = true;
  }, queuedAbort.signal);
  queuedAbort.abort();
  await assert.rejects(queued, { name: "AbortError" });
  assert.equal(queuedRan, false);
  release();
  await blocker;
});

test("mediaPanelParamsSchema accepts parameterless opens and openInMediaPanel delegates to workspaceLayout.open", async () => {
  const { mediaPanelParamsSchema, openInMediaPanel, setPluginClient } = await import("../plugins/media-studio/client/state");
  assert.deepEqual(mediaPanelParamsSchema.parse({}), {});
  assert.deepEqual(mediaPanelParamsSchema.parse({ path: "/tmp/render.mp4" }), { path: "/tmp/render.mp4" });

  const opened: Array<{ workspaceId: string; target: unknown }> = [];
  setPluginClient({
    workspaceLayout(workspaceId: string) {
      return {
        open(target: unknown) {
          opened.push({ workspaceId, target });
          return { tabId: "tab-1", paneId: "pane-1" };
        },
      };
    },
  } as any);
  try {
    openInMediaPanel("ws-1", null);
    openInMediaPanel("ws-1", "/tmp/clip.mp4");
    assert.deepEqual(opened, [
      { workspaceId: "ws-1", target: { panelId: "media" } },
      { workspaceId: "ws-1", target: { panelId: "media", params: { path: "/tmp/clip.mp4" } } },
    ]);
  } finally {
    setPluginClient(null);
  }
});
