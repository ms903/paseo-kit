import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { build } from "esbuild";

const pluginRoot = fileURLToPath(new URL("../plugins/ccusage-stats", import.meta.url));
const pluginsDir = fileURLToPath(new URL("../plugins", import.meta.url));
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

test("all 8 active plugins carry identical self-contained client/ui-kit.tsx with PopoverShell and HostBadge", async () => {
  const activePlugins = [
    "colab-status",
    "ccusage-stats",
    "host-monitor",
    "antigravity-accounts",
    "heartbeat-status",
    "file-download",
    "media-studio",
    "paseo-latex-companion",
  ];
  const canonical = await readFile(join(pluginsDir, "ccusage-stats/client/ui-kit.tsx"), "utf8");
  assert.match(canonical, /export function PopoverShell\b/);
  assert.match(canonical, /export function HostBadge\b/);
  for (const id of activePlugins) {
    const copy = await readFile(join(pluginsDir, id, "client/ui-kit.tsx"), "utf8");
    assert.equal(copy, canonical, `${id}/client/ui-kit.tsx drifted from canonical ui-kit.tsx`);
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
  text?: string;
}

function findAll(node: RenderedNode | null, predicate: (n: RenderedNode) => boolean, out: RenderedNode[] = []): RenderedNode[] {
  if (!node) return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) findAll(child, predicate, out);
  return out;
}

function textContent(node: RenderedNode | null): string {
  if (!node) return "";
  if (node.text !== undefined) return node.text;
  return node.children.map(textContent).join("");
}

const DARK_THEME = {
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

function makeRequestPage(rows: any[]) {
  return {
    summary: {
      totals: {
        requests: rows.length,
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
    rows,
    total: rows.length,
    offset: 0,
    pageSize: 40,
    providers: ["antigravity", "codex"],
    models: ["gemini-4-neon", "gpt-6.2-sol"],
    accounts: [],
    sessions: [],
    indexing: false,
    scanned: rows.length,
    sources: rows.length,
    skipped: 0,
    updatedAt: Date.parse("2026-12-13T10:01:00Z"),
  };
}

const DEFAULT_SAMPLE_ROWS = [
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

/**
 * Bundles client/requests.tsx with mocked React, React Native, React Query, and Paseo UI
 * primitives so we can verify real rendering of AgentChat preview modal, ProviderIcon,
 * multi-host badges, and cross-host navigation.openAgent routing.
 */
async function renderRequestRecordsHarness(options: {
  hasAgentChat?: boolean;
  hasProviderIcon?: boolean;
  navigation?: { openAgent: (input: { agentId: string; serverId?: string }) => void };
  configuredHosts?: { serverId: string; label: string; status: "online" | "offline" }[];
  peerPages?: Record<string, { data?: any; error?: Error }>;
  scope?: string;
}) {
  const {
    hasAgentChat = true,
    hasProviderIcon = true,
    navigation,
    configuredHosts,
    peerPages,
    scope,
  } = options;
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
  const defaultQueryData = makeRequestPage(DEFAULT_SAMPLE_ROWS);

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
    useSyncExternalStore(_sub: any, getSnapshot: () => any) { return getSnapshot(); },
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
    ScrollView: hostComponent("HostScrollView"),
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

  let lastQueries: any[] = [];
  const module = { exports: {} as any };
  const localGlobal = Object.create(globalThis);
  const sandbox = {
    globalThis: localGlobal,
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
    Symbol,
    Error,
    RegExp,
    require(id: string) {
      if (id === "react") return reactMock;
      if (id === "react/jsx-runtime") return jsxRuntimeMock;
      if (id === "react-native") return rnMock;
      if (id === "@tanstack/react-query") {
        return {
          useQuery: () => ({ data: defaultQueryData, isPending: false, isFetching: false, error: null, refetch: async () => {} }),
          useQueries: ({ queries }: { queries: any[] }) => {
            lastQueries = queries;
            return queries.map((q) => {
              const serverId = String(q.queryKey[1]);
              const entry = peerPages ? peerPages[serverId] : { data: defaultQueryData };
              return {
                data: entry?.data,
                error: entry?.error ?? null,
                isError: Boolean(entry?.error),
                isPending: false,
                isFetching: false,
                refetch: () => q.queryFn({ signal: new AbortController().signal }),
              };
            });
          },
          useMutation: ({ mutationFn }: any) => ({ mutateAsync: mutationFn, isPending: false }),
          useQueryClient: () => ({ getQueryData: () => undefined, invalidateQueries: () => {} }),
        };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useHosts: configuredHosts ? () => configuredHosts : undefined,
          useRpc: () => async () => defaultQueryData,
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

  // Register online peers in the isolated peerStore when multi-host is configured.
  const cleanups: (() => void)[] = [];
  if (configuredHosts) {
    const peerStoreKey = Symbol.for("ms903.ccusage-stats.host-peers.v1");
    const store = localGlobal[peerStoreKey];
    for (const h of configuredHosts) {
      if (h.status === "online") {
        cleanups.push(
          store.register({
            rpc: async (_contract: unknown, input: unknown) => ({ hostId: h.serverId, input }),
            paseo: { hosts: { list: async () => ({ self: { serverId: h.serverId, label: h.label } }) } },
          }),
        );
      }
    }
    await new Promise(resolve => setTimeout(resolve, 0));
  }

  function expand(el: any, path: string): RenderedNode[] {
    if (el === null || el === undefined || typeof el === "boolean") return [];
    if (typeof el === "string" || typeof el === "number") {
      return [{ type: "#text", props: {}, children: [], text: String(el) }];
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

  const render = (overrideScope = scope) => {
    const nodes = expand(
      jsx(RequestRecords, {
        theme: DARK_THEME,
        host: { id: "host-tailscale-1", label: "Tailscale Box" },
        layout: { compact: false, platform: "web" },
        navigation,
        params: {},
        openScreen: () => {},
        ...(overrideScope !== undefined ? { scope: overrideScope } : {}),
      }),
      "root",
    );
    return nodes[0]!;
  };

  return {
    render,
    getQueries: () => lastQueries,
    cleanup: () => cleanups.forEach(fn => fn()),
  };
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

  // Single-host mode omits redundant host badges.
  assert.equal(findAll(tree, n => typeof n.props.testID === "string" && n.props.testID.startsWith("request-row-host-")).length, 0);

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

test("multi-host RequestRecords renders HostBadges, surfaces partialError Notice, and binds ProviderIcon, AgentChat, and openAgent strictly to row.hostId", async () => {
  const opened: { agentId: string; serverId?: string }[] = [];
  const remoteRow = {
    ...DEFAULT_SAMPLE_ROWS[0]!,
    id: "req-remote-gpu",
    provider: "codex" as const,
    model: "gpt-6.2-sol",
    at: Date.parse("2026-12-13T11:30:00Z"),
    agentId: "remote-agent-99",
    title: "Train multi-node LoRA",
  };
  const localRow = {
    ...DEFAULT_SAMPLE_ROWS[0]!,
    id: "req-local-box",
    at: Date.parse("2026-12-13T10:00:00Z"),
  };

  const harness = await renderRequestRecordsHarness({
    navigation: { openAgent: (input) => opened.push(input) },
    configuredHosts: [
      { serverId: "host-tailscale-1", label: "Tailscale Box", status: "online" },
      { serverId: "host-gpu-2", label: "GPU Box", status: "online" },
      { serverId: "host-nas-3", label: "NAS Host", status: "online" },
    ],
    peerPages: {
      "host-tailscale-1": { data: makeRequestPage([localRow]) },
      "host-gpu-2": { data: makeRequestPage([remoteRow]) },
      "host-nas-3": { error: new Error("SSH tunnel timeout") },
    },
    scope: "all",
  });

  try {
    let tree = harness.render("all");

    // Partial failure renders warning Notice with the failing host label without hiding healthy rows.
    const partialNotice = findAll(tree, n => n.props.testID === "request-partial-error")[0];
    assert.ok(partialNotice, "expected request-partial-error notice when one peer fails");
    assert.match(textContent(partialNotice), /NAS Host: SSH tunnel timeout/);

    // Both merged rows render in newest-first order (GPU Box first, Tailscale Box second) with HostBadges.
    const remoteBadge = findAll(tree, n => n.props.testID === "request-row-host-host-gpu-2")[0];
    const localBadge = findAll(tree, n => n.props.testID === "request-row-host-host-tailscale-1")[0];
    assert.ok(remoteBadge && localBadge);
    assert.equal(textContent(remoteBadge), "GPU Box");
    assert.equal(textContent(localBadge), "Tailscale Box");

    // ProviderIcon on each row binds to that row's owning hostId.
    const rowIcons = findAll(tree, n => n.type === "ProviderIcon");
    assert.deepEqual(rowIcons.slice(0, 2).map(n => [n.props.provider, n.props.hostId]), [
      ["codex", "host-gpu-2"],
      ["antigravity", "host-tailscale-1"],
    ]);

    // Opening preview on the remote GPU Box row passes hostId="host-gpu-2" to AgentChat and openAgent.
    const previewBtns = findAll(tree, n => n.props.testID === "request-preview-chat");
    assert.equal(previewBtns.length, 2);
    previewBtns[0]!.props.onPress();
    tree = harness.render("all");

    const modal = findAll(tree, n => n.type === "Modal")[0]!;
    assert.equal(modal.props.open, true);
    assert.equal(modal.props.title, "Train multi-node LoRA");
    const previewHostBadge = findAll(modal, n => n.props.testID === "request-preview-host-badge")[0];
    assert.ok(previewHostBadge);
    assert.equal(textContent(previewHostBadge), "GPU Box");

    const agentChat = findAll(modal, n => n.type === "AgentChat")[0]!;
    assert.equal(agentChat.props.agentId, "remote-agent-99");
    assert.equal(agentChat.props.hostId, "host-gpu-2");
    assert.equal(agentChat.props.composer, false);

    // Jumping to conversation from preview modal targets serverId="host-gpu-2".
    const modalOpenBtn = findAll(modal, n => n.props.testID === "request-preview-open-agent")[0]!;
    modalOpenBtn.props.onPress();
    await Promise.resolve();
    assert.deepEqual(
      opened.map(({ agentId, serverId }) => ({ agentId, serverId })),
      [{ agentId: "remote-agent-99", serverId: "host-gpu-2" }],
    );

    // Expanding the remote row details and clicking "Open conversation" also targets serverId="host-gpu-2".
    tree = harness.render("all");
    const rows = findAll(tree, n => n.props.testID === "request-row");
    rows[0]!.props.onPress();
    tree = harness.render("all");
    const detailsOpenBtn = findAll(tree, n => n.props.testID === "request-details-open")[0]!;
    detailsOpenBtn.props.onPress();
    await Promise.resolve();
    assert.deepEqual(
      opened.map(({ agentId, serverId }) => ({ agentId, serverId })),
      [
        { agentId: "remote-agent-99", serverId: "host-gpu-2" },
        { agentId: "remote-agent-99", serverId: "host-gpu-2" },
      ],
    );
  } finally {
    harness.cleanup();
  }
});

test("multi-host SessionList + SessionSpeed routes speed/diagnostics RPCs via usePeerRpc to remote host and UsagePopover wraps in PopoverShell", async () => {
  const result = await build({
    stdin: {
      contents: 'export { SessionList } from "./session-list"; export { UsageSidebarItem, UsagePopover } from "./sidebar";',
      resolveDir: join(pluginRoot, "client"),
      loader: "ts",
    },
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
    useSyncExternalStore(_sub: any, getSnapshot: () => any) { return getSnapshot(); },
    memo(comp: any) { return comp; },
    Fragment: Symbol.for("react.fragment"),
  };

  const jsx = (type: any, props: any, key?: any) => ({ $$el: true, type, props: props ?? {}, key });
  const jsxRuntimeMock = { jsx, jsxs: jsx, Fragment: reactMock.Fragment };
  const hostComponent = (name: string) => {
    const comp = (props: any) => jsx(name, props);
    Object.defineProperty(comp, "name", { value: name });
    return comp;
  };

  const rpcCalls: string[] = [];
  const configuredHosts = [
    { serverId: "host-local", label: "Local Mac", status: "online" as const },
    { serverId: "host-remote", label: "Remote GPU", status: "online" as const },
    { serverId: "host-down", label: "Offline Box", status: "offline" as const },
  ];

  const sampleUsage = (tokens: number, cost: number) => ({
    inputTokens: tokens / 2,
    outputTokens: tokens / 2,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: tokens,
    cost,
  });

  const makeReport = (tokens: number, cost: number) => ({
    today: "2026-12-16",
    timezone: "UTC",
    generatedAt: Date.now(),
    usageRefreshedAt: Date.now(),
    agents: ["codex"],
    daily: [{ period: "2026-12-16", usage: sampleUsage(tokens, cost), agents: [{ agent: "codex", usage: sampleUsage(tokens, cost), models: [] }] }],
    weekly: [],
    monthly: [],
    recentSessions: [],
    refreshError: null,
  });

  const remoteSession = {
    id: "sess-remote-1",
    agent: "codex",
    title: "Remote distributed training",
    paseoAgentId: "paseo-remote-agent-7",
    lastActivity: "2026-12-16T10:00:00Z",
    usage: sampleUsage(24000, 0.24),
    models: [{ model: "gpt-6.2-sol", usage: sampleUsage(24000, 0.24) }],
  };

  const pendingQueryFns: (() => Promise<unknown>)[] = [];
  const localGlobal = Object.create(globalThis);
  const module = { exports: {} as any };

  runInNewContext(result.outputFiles[0]!.text, {
    globalThis: localGlobal,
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
    Symbol,
    Error,
    RegExp,
    require(id: string) {
      if (id === "react") return reactMock;
      if (id === "react/jsx-runtime") return jsxRuntimeMock;
      if (id === "react-native") {
        return {
          ActivityIndicator: hostComponent("ActivityIndicator"),
          Platform: { OS: "web" },
          Pressable: hostComponent("Pressable"),
          ScrollView: hostComponent("NativeScrollView"),
          Text: hostComponent("Text"),
          TextInput: hostComponent("TextInput"),
          View: hostComponent("View"),
        };
      }
      if (id === "@tanstack/react-query") {
        return {
          useQuery: (opts: any) => {
            pendingQueryFns.push(opts.queryFn);
            return { data: undefined, isPending: false, isFetching: false, isError: false, error: null, refetch: opts.queryFn };
          },
          useQueries: ({ queries }: { queries: any[] }) =>
            queries.map((q) => {
              const kind = q.queryKey[0];
              const serverId = q.queryKey[1];
              if (kind === "usage-report") {
                return {
                  data: serverId === "host-remote" ? makeReport(30000, 0.3) : makeReport(10000, 0.1),
                  error: null,
                  isError: false,
                  isPending: false,
                  isFetching: false,
                  refetch: async () => ({}),
                };
              }
              if (kind === "usage-session-list") {
                return {
                  data: {
                    sessions: serverId === "host-remote" ? [remoteSession] : [],
                    agents: ["codex"],
                    total: serverId === "host-remote" ? 1 : 0,
                    offset: 0,
                    complete: true,
                  },
                  error: null,
                  isError: false,
                  isPending: false,
                  isFetching: false,
                  refetch: async () => ({}),
                };
              }
              return { data: undefined, error: null, isError: false, isPending: false, isFetching: false, refetch: async () => ({}) };
            }),
          useMutation: ({ mutationFn }: any) => ({ mutate: () => {}, mutateAsync: mutationFn, isPending: false }),
          useIsMutating: () => 0,
          useQueryClient: () => ({ getQueryData: () => undefined, invalidateQueries: () => {}, cancelQueries: async () => {}, setQueryData: () => {} }),
        };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useHosts: () => configuredHosts,
          useAgent: () => null,
          useSettings: () => ({ status: "ready", values: { showSessionSpeed: true, speedWindowSeconds: 5 } }),
          useRpc: (contract: { name: string }) => async () => {
            rpcCalls.push(`local:${contract.name}`);
            return {};
          },
          defineTranslations: undefined,
          useTranslation: undefined,
        };
      }
      if (id === "@getpaseo/plugin/client/ui") {
        return {
          Icon: hostComponent("Icon"),
          ScrollView: hostComponent("HostScrollView"),
          ProviderIcon: hostComponent("ProviderIcon"),
          useToast: () => ({ show: () => {}, error: () => {} }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopLocal = peerStore.register({
    rpc: async (contract: { name: string }) => {
      rpcCalls.push(`peer-local:${contract.name}`);
      return {};
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-local", label: "Local Mac" } }) } },
  });
  const stopRemote = peerStore.register({
    rpc: async (contract: { name: string }) => {
      rpcCalls.push(`peer-remote:${contract.name}`);
      return { turns: [], active: false };
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-remote", label: "Remote GPU" } }) } },
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  function expand(el: any, path: string): RenderedNode[] {
    if (el === null || el === undefined || typeof el === "boolean") return [];
    if (typeof el === "string" || typeof el === "number") {
      return [{ type: "#text", props: {}, children: [], text: String(el) }];
    }
    if (Array.isArray(el)) return el.flatMap((item, i) => expand(item, `${path}[${i}]`));
    if (!el.$$el) return [];
    if (el.type === reactMock.Fragment) return expand(el.props.children, `${path}.F`);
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
    return [{ type: el.type, props: el.props, children: expand(childrenProp, `${path}.${String(el.type)}`) }];
  }

  try {
    const { UsageSidebarItem, UsagePopover, SessionList } = module.exports;

    // 1. Footer item aggregates ready hosts (10k + 30k = 40k) and displays 2/3 partial fleet badge.
    const footerTree = expand(
      jsx(UsageSidebarItem, {
        theme: DARK_THEME,
        host: { id: "host-local", label: "Local Mac" },
        openPopover: () => {},
      }),
      "footer",
    )[0]!;
    assert.match(footerTree.props.accessibilityLabel, /2 of 3 hosts ready/);
    const partialPill = findAll(footerTree, n => n.props.testID === "ccusage-fleet-partial")[0];
    assert.ok(partialPill);
    assert.equal(textContent(partialPill), "2/3");
    assert.match(textContent(footerTree), /40\.0K/);
    assert.match(textContent(footerTree), /\$0\.40/);

    // 2. UsagePopover wraps in PopoverShell (HostScrollView with 16px breathing inset), renders HostScopeBar + By Host, and forwards host param on Details.
    const screenNavigations: any[] = [];
    const popoverTree = expand(
      jsx(UsagePopover, {
        theme: DARK_THEME,
        host: { id: "host-local", label: "Local Mac" },
        layout: { compact: false, platform: "web" },
        close: () => {},
        openScreen: (req: any) => screenNavigations.push(req),
      }),
      "popover",
    )[0]!;
    assert.equal(popoverTree.type, "HostScrollView");
    assert.ok(findAll(popoverTree, n => n.props.testID === "ccusage-host-scope-bar").length === 1);
    assert.ok(findAll(popoverTree, n => n.props.testID === "ccusage-by-host").length === 1);
    const detailsBtn = findAll(popoverTree, n => n.props.accessibilityLabel === "Open usage details")[0]!;
    detailsBtn.props.onPress();
    assert.deepEqual(
      screenNavigations.map((item: any) => JSON.parse(JSON.stringify(item))),
      [{ screenId: "usage", params: { kind: "daily", host: "all" } }],
    );

    // 3. SessionList renders remote host badge, jumps to remote host via openAgent, and routes SessionSpeed RPCs to peer-remote!
    const openedAgents: any[] = [];
    const renderSessions = (): RenderedNode => ({
      type: "root",
      props: {},
      children: expand(
        jsx(SessionList, {
          theme: DARK_THEME,
          host: { id: "host-local", label: "Local Mac" },
          scope: "all",
          multiHost: true,
          navigation: { openAgent: (req: any) => openedAgents.push(req) },
          report: { ...makeReport(40000, 0.4), recentSessions: [] },
          agent: null,
          swatchOrder: ["codex"],
          clock: new Intl.DateTimeFormat("en-US"),
          narrow: false,
          lifetime: false,
        }),
        "sessions",
      ),
    });

    let sessionsTree = renderSessions();
    const hostBadge = findAll(sessionsTree, n => n.props.testID === "session-host-badge-host-remote")[0];
    assert.ok(hostBadge);
    assert.equal(textContent(hostBadge), "Remote GPU");
    const sessionIcon = findAll(sessionsTree, n => n.type === "ProviderIcon")[0]!;
    assert.equal(sessionIcon.props.hostId, "host-remote");

    const rowJumpBtn = findAll(sessionsTree, n => n.props.testID === "session-row-open-paseo-remote-agent-7")[0]!;
    rowJumpBtn.props.onPress();
    assert.deepEqual(
      openedAgents.map(({ agentId, serverId }: any) => ({ agentId, serverId })),
      [{ agentId: "paseo-remote-agent-7", serverId: "host-remote" }],
    );

    // Expand remote session row -> mounts SessionSpeed + PerformancePanel -> execute queryFns -> must hit peer-remote, never local!
    pendingQueryFns.length = 0;
    const expandPressable = findAll(sessionsTree, n => n.props["aria-expanded"] === false)[0]!;
    expandPressable.props.onPress();
    sessionsTree = renderSessions();
    assert.ok(pendingQueryFns.length >= 2, "expected SessionSpeed + diagnostics queries to register on expand");
    rpcCalls.length = 0;
    for (const fn of pendingQueryFns) await fn();
    assert.ok(rpcCalls.includes("peer-remote:usage.session.speed"));
    assert.ok(rpcCalls.includes("peer-remote:usage.session.diagnostics"));
    assert.ok(rpcCalls.every(call => call.startsWith("peer-remote:")), `unexpected non-remote RPC call: ${rpcCalls.join(", ")}`);
  } finally {
    stopLocal();
    stopRemote();
  }
});
