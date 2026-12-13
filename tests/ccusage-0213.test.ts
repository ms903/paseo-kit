import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { build } from "esbuild";

const pluginRoot = fileURLToPath(new URL("../plugins/ccusage-stats", import.meta.url));
const pluginRequire = createRequire(join(pluginRoot, "package.json"));

async function collectTsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue;
      files.push(...await collectTsFiles(full));
    } else if (/\.tsx?$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

test("ccusage-stats 0.8.0 targets Paseo 0.21.3, aligns zod 4.6.7, and removes deprecated SDK APIs", async () => {
  const pkg = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(pluginRoot, "paseo-plugin.json"), "utf8"));

  assert.equal(pkg.version, "0.8.0");
  assert.equal(pkg.devDependencies["@getpaseo/plugin"], "0.21.3");
  assert.equal(pkg.devDependencies.zod, "4.6.7");
  assert.deepEqual(manifest.requirements, { paseo: ">=0.21.0", app: ">=0.20.0" });

  const files = await collectTsFiles(pluginRoot);
  assert.ok(files.length > 20);
  for (const file of files) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /@getpaseo\/plugin\/client\/react-native/, `${file} must not import deprecated client/react-native`);
    assert.doesNotMatch(text, /\bserver\.(?:on|before)\s*\(/, `${file} must use server.addHook instead of deprecated server.on/before`);
  }
});

test("provider icon helper normalizes aliases and detects runtime UI capabilities", async () => {
  const { normalizeProviderIconId, hasNativeComponent, canNavigateToAgent } = await import(
    "../plugins/ccusage-stats/client/provider-icon"
  );

  assert.equal(normalizeProviderIconId("antigravity"), "antigravity");
  assert.equal(normalizeProviderIconId("antigravity/default"), "antigravity");
  assert.equal(normalizeProviderIconId("codex"), "codex");
  assert.equal(normalizeProviderIconId("grok"), "grok");
  assert.equal(normalizeProviderIconId("claude"), "claude");
  assert.equal(normalizeProviderIconId("amp"), "amp-acp");
  assert.equal(normalizeProviderIconId("droid"), "factory-droid");
  assert.equal(normalizeProviderIconId("qwen"), "qwen-code");
  assert.equal(normalizeProviderIconId("unknown"), null);
  assert.equal(normalizeProviderIconId(""), null);
  assert.equal(normalizeProviderIconId(null), null);

  assert.equal(hasNativeComponent(undefined), false);
  assert.equal(hasNativeComponent(null), false);
  assert.equal(hasNativeComponent(() => null), true);
  assert.equal(hasNativeComponent({ $$typeof: Symbol.for("react.memo") }), true);

  assert.equal(canNavigateToAgent(undefined), false);
  assert.equal(canNavigateToAgent(null), false);
  assert.equal(canNavigateToAgent({}), false);
  assert.equal(canNavigateToAgent({ openAgent: () => {} }), true);
});

interface RenderedNode {
  type: unknown;
  props: Record<string, any>;
  children: RenderedNode[];
}

function findAll(node: RenderedNode | null, predicate: (n: RenderedNode) => boolean, out: RenderedNode[] = []): RenderedNode[] {
  if (!node) return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) findAll(child, predicate, out);
  return out;
}

/**
 * Bundles client/requests.tsx with mocked React, React Native, React Query, and Paseo UI
 * primitives so we can verify real rendering of AgentChat preview modal, ProviderIcon, and
 * navigation.openAgent hiding without needing a browser or native runtime.
 */
async function renderRequestRecordsHarness(options: {
  hasAgentChat?: boolean;
  hasProviderIcon?: boolean;
  navigation?: { openAgent: (input: { agentId: string; serverId?: string }) => void };
}) {
  const { hasAgentChat = true, hasProviderIcon = true, navigation } = options;
  const result = await build({
    entryPoints: [join(pluginRoot, "client/requests.tsx")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "neutral",
    mainFields: ["module", "main"],
    jsx: "automatic",
    external: [
      "react",
      "react/jsx-runtime",
      "react-native",
      "@tanstack/react-query",
      "@getpaseo/plugin",
      "@getpaseo/plugin/client",
      "@getpaseo/plugin/client/ui",
    ],
  });

  const code = result.outputFiles[0]!.text;
  const sampleRows = [
    {
      id: "req-with-agent",
      provider: "antigravity" as const,
      session: "sess-1",
      at: Date.parse("2026-12-13T10:00:00Z"),
      model: "gemini-4-neon",
      effort: "xhigh",
      tier: "priority",
      modelBasis: "response" as const,
      account: "acc-1",
      accountLabel: "Primary",
      kind: "request" as const,
      status: "success" as const,
      input: 1200,
      cached: 8000,
      cacheWrite: 0,
      output: 400,
      ttftMs: 420,
      decodeMs: 2100,
      durationMs: 2520,
      timing: "provider" as const,
      recordedCost: null,
      error: null,
      agentId: "agent-real-123",
      title: "Fix Tailscale roster",
      cost: 0.042,
      costKind: "estimated" as const,
      speed: 190.5,
      speedBasis: "decode" as const,
      cacheHit: 87.0,
      anomaly: null,
    },
    {
      id: "req-no-agent",
      provider: "codex" as const,
      session: "sess-2",
      at: Date.parse("2026-12-13T09:00:00Z"),
      model: "gpt-6.2-sol",
      effort: null,
      tier: null,
      modelBasis: "response" as const,
      account: null,
      accountLabel: null,
      kind: "request" as const,
      status: "success" as const,
      input: 500,
      cached: 1000,
      cacheWrite: 0,
      output: 120,
      ttftMs: 300,
      decodeMs: 1000,
      durationMs: 1300,
      timing: "provider" as const,
      recordedCost: null,
      error: null,
      agentId: null,
      title: null,
      cost: 0.011,
      costKind: "estimated" as const,
      speed: 120,
      speedBasis: "decode" as const,
      cacheHit: 66.7,
      anomaly: null,
    },
  ];

  // Minimal stateful hook runtime so button clicks update useState cleanly.
  const hookStores = new Map<string, any[]>();
  let activePath = "";
  let hookIndex = 0;

  const reactMock = {
    useState(initial: any) {
      const store = hookStores.get(activePath) ?? [];
      hookStores.set(activePath, store);
      const idx = hookIndex++;
      if (!(idx in store)) store[idx] = typeof initial === "function" ? initial() : initial;
      const setState = (next: any) => {
        store[idx] = typeof next === "function" ? next(store[idx]) : next;
      };
      return [store[idx], setState];
    },
    useRef(initial: any) {
      const store = hookStores.get(activePath) ?? [];
      hookStores.set(activePath, store);
      const idx = hookIndex++;
      if (!(idx in store)) store[idx] = { current: initial };
      return store[idx];
    },
    useEffect() {},
    useMemo(fn: () => any) { return fn(); },
    useCallback(fn: any) { return fn; },
    Fragment: Symbol.for("react.fragment"),
  };

  const jsx = (type: any, props: any, key?: any) => ({ $$el: true, type, props: props ?? {}, key });
  const jsxRuntimeMock = { jsx, jsxs: jsx, Fragment: reactMock.Fragment };

  const hostComponent = (name: string) => {
    const comp = (props: any) => jsx(name, props);
    Object.defineProperty(comp, "name", { value: name });
    return comp;
  };
  const ModalMock = Object.assign(hostComponent("Modal"), { Content: hostComponent("Modal.Content") });
  const AgentChatMock = hasAgentChat ? hostComponent("AgentChat") : undefined;
  const ProviderIconMock = hasProviderIcon ? hostComponent("ProviderIcon") : undefined;

  const uiMock: Record<string, any> = {
    Icon: hostComponent("Icon"),
    Select: hostComponent("Select"),
    Modal: ModalMock,
    AgentChat: AgentChatMock,
    ProviderIcon: ProviderIconMock,
    useToast: () => ({ show: () => {}, error: () => {} }),
    copyText: async () => {},
  };

  const rnMock = {
    ActivityIndicator: hostComponent("ActivityIndicator"),
    Platform: { OS: "web" },
    Pressable: hostComponent("Pressable"),
    ScrollView: hostComponent("ScrollView"),
    Text: hostComponent("Text"),
    TextInput: hostComponent("TextInput"),
    View: hostComponent("View"),
  };

  const queryData = {
    summary: {
      totals: {
        requests: 2,
        inputTokens: 1700,
        cachedTokens: 9000,
        cacheWriteTokens: 0,
        outputTokens: 520,
        totalTokens: 11220,
        cost: 0.053,
        unpricedRequests: 0,
        avgSpeed: 155,
        avgTtftMs: 360,
        cacheHitRate: 0.84,
      },
      byAccount: [],
    },
    rows: sampleRows,
    total: 2,
    offset: 0,
    pageSize: 40,
    providers: ["antigravity", "codex"],
    models: ["gemini-4-neon", "gpt-6.2-sol"],
    accounts: [],
    sessions: [],
    indexing: false,
    scanned: 2,
    sources: 2,
    skipped: 0,
    updatedAt: Date.parse("2026-12-13T10:01:00Z"),
  };

  const module = { exports: {} as any };
  const sandbox = {
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
    console,
    Intl,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Promise,
    Set,
    Map,
    WeakMap,
    Error,
    RegExp,
    require(id: string) {
      if (id === "react") return reactMock;
      if (id === "react/jsx-runtime") return jsxRuntimeMock;
      if (id === "react-native") return rnMock;
      if (id === "@tanstack/react-query") {
        return { useQuery: () => ({ data: queryData, isPending: false, isFetching: false, error: null, refetch: async () => {} }) };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useRpc: () => async () => queryData,
          defineTranslations: undefined,
          useTranslation: undefined,
        };
      }
      if (id === "@getpaseo/plugin/client/ui") return uiMock;
      return pluginRequire(id);
    },
  };

  runInNewContext(code, sandbox, { filename: "client/requests.tsx" });
  const { RequestRecords } = module.exports;

  const theme = {
    colors: {
      surface0: "#111317",
      surface1: "#181b21",
      surface2: "#22262f",
      foreground: "#f4f6fa",
      foregroundMuted: "#9aa3b2",
      border: "#2d3340",
      accent: "#4c8dff",
      accentForeground: "#ffffff",
      statusSuccess: "#34c759",
      statusWarning: "#f5a524",
      statusDanger: "#f04438",
    },
  };

  function expand(el: any, path: string): RenderedNode[] {
    if (el === null || el === undefined || typeof el === "boolean" || typeof el === "string" || typeof el === "number") {
      return [];
    }
    if (Array.isArray(el)) {
      return el.flatMap((item, i) => expand(item, `${path}[${i}]`));
    }
    if (!el.$$el) return [];
    if (el.type === reactMock.Fragment) {
      return expand(el.props.children, `${path}.F`);
    }
    if (typeof el.type === "function") {
      const key = el.key != null ? String(el.key) : "";
      const fnPath = `${path}/${el.type.name || "fn"}#${key}`;
      const prevPath = activePath;
      const prevIdx = hookIndex;
      activePath = fnPath;
      hookIndex = 0;
      const rendered = el.type(el.props);
      activePath = prevPath;
      hookIndex = prevIdx;
      return expand(rendered, fnPath);
    }
    const childrenProp = typeof el.props.children === "function" ? el.props.children({}) : el.props.children;
    const extra: RenderedNode[] = [];
    if (el.props.icon && typeof el.props.icon === "object" && el.props.icon.$$el) {
      extra.push(...expand(el.props.icon, `${path}.icon`));
    }
    return [{
      type: el.type,
      props: el.props,
      children: [...extra, ...expand(childrenProp, `${path}.${String(el.type)}`)],
    }];
  }

  const render = () => {
    const nodes = expand(
      jsx(RequestRecords, {
        theme,
        host: { id: "host-tailscale-1", label: "Tailscale Box" },
        layout: { compact: false, platform: "web" },
        navigation,
        params: {},
        openScreen: () => {},
      }),
      "root",
    );
    return nodes[0]!;
  };

  return { render };
}

test("request table renders ProviderIcon, opens read-only AgentChat modal, and respects navigation.openAgent availability", async () => {
  const opened: { agentId: string; serverId?: string }[] = [];
  const withNav = await renderRequestRecordsHarness({
    hasAgentChat: true,
    hasProviderIcon: true,
    navigation: { openAgent: (input) => opened.push(input) },
  });

  let tree = withNav.render();

  // Native ProviderIcon is rendered on request rows with hostId and size 14.
  const providerIcons = findAll(tree, n => n.type === "ProviderIcon");
  assert.ok(providerIcons.length >= 2);
  assert.deepEqual(providerIcons.slice(0, 2).map(n => [n.props.provider, n.props.hostId, n.props.size]), [
    ["antigravity", "host-tailscale-1", 14],
    ["codex", "host-tailscale-1", 14],
  ]);

  // Preview icon button only appears on the row with a resolvable Paseo agentId.
  const previewButtons = findAll(tree, n => n.props.testID === "request-preview-chat");
  assert.equal(previewButtons.length, 1);

  // Initially modal is closed and AgentChat is not mounted.
  assert.equal(findAll(tree, n => n.type === "AgentChat").length, 0);

  // Clicking preview opens the Modal with scrollable={false} and embedded read-only AgentChat.
  previewButtons[0]!.props.onPress();
  tree = withNav.render();
  const modal = findAll(tree, n => n.type === "Modal")[0]!;
  assert.equal(modal.props.open, true);
  assert.equal(modal.props.title, "Fix Tailscale roster");
  const modalContent = findAll(modal, n => n.type === "Modal.Content")[0]!;
  assert.equal(modalContent.props.scrollable, false);
  const chatContainer = findAll(modal, n => n.props.testID === "request-preview-chat-container")[0]!;
  assert.equal(chatContainer.props.style.minHeight, 420);
  const agentChat = findAll(modal, n => n.type === "AgentChat")[0]!;
  assert.equal(agentChat.props.agentId, "agent-real-123");
  assert.equal(agentChat.props.hostId, "host-tailscale-1");
  assert.equal(agentChat.props.composer, false);

  // Clicking "Open session" inside the modal navigates to the agent and closes the modal.
  const openBtn = findAll(modal, n => n.props.testID === "request-preview-open-agent")[0]!;
  openBtn.props.onPress();
  await Promise.resolve();
  assert.deepEqual(
    opened.map(({ agentId, serverId }) => ({ agentId, serverId })),
    [{ agentId: "agent-real-123", serverId: "host-tailscale-1" }],
  );
  tree = withNav.render();
  assert.equal(findAll(tree, n => n.type === "Modal")[0]!.props.open, false);

  // Without navigation.openAgent, jump-to-conversation buttons are safely hidden in both details and preview modal.
  const withoutNav = await renderRequestRecordsHarness({
    hasAgentChat: true,
    hasProviderIcon: true,
    navigation: undefined,
  });
  let noNavTree = withoutNav.render();
  const rowToggle = findAll(noNavTree, n => n.props.testID === "request-row")[0]!;
  rowToggle.props.onPress();
  const noNavPreview = findAll(noNavTree, n => n.props.testID === "request-preview-chat")[0]!;
  noNavPreview.props.onPress();
  noNavTree = withoutNav.render();
  assert.equal(findAll(noNavTree, n => n.props.testID === "request-details-open").length, 0);
  assert.equal(findAll(noNavTree, n => n.props.testID === "request-preview-open-agent").length, 0);
  assert.equal(findAll(noNavTree, n => n.props.testID === "request-details-preview").length, 1);
  assert.equal(findAll(noNavTree, n => n.type === "AgentChat").length, 1);

  // On older apps without AgentChat, preview buttons and modal are cleanly omitted without crashing.
  const olderHost = await renderRequestRecordsHarness({
    hasAgentChat: false,
    hasProviderIcon: false,
    navigation: undefined,
  });
  const olderTree = olderHost.render();
  assert.equal(findAll(olderTree, n => n.props.testID === "request-preview-chat").length, 0);
  assert.equal(findAll(olderTree, n => n.type === "Modal").length, 0);
  assert.equal(findAll(olderTree, n => n.type === "ProviderIcon").length, 0);
});
