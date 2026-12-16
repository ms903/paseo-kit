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

test("ccusage-stats 0.9.0 targets Paseo 0.21.3, aligns zod 4.6.7, and removes deprecated SDK APIs", async () => {
  const pkg = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(pluginRoot, "paseo-plugin.json"), "utf8"));

  assert.equal(pkg.version, "0.9.0");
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

    // Agents tab is reachable via session.paseoAgentId and routes rosterRpc to peer-remote!
    const rosterTab = findAll(sessionsTree, n => n.props.testID === "usage-agent-roster")[0];
    assert.ok(rosterTab, "expected Agents roster tab when expanded remote session carries paseoAgentId");
    pendingQueryFns.length = 0;
    rosterTab.props.onPress();
    sessionsTree = renderSessions();
    rpcCalls.length = 0;
    for (const fn of pendingQueryFns) await fn();
    assert.ok(rpcCalls.includes("peer-remote:usage.session.agents"), `expected peer-remote:usage.session.agents in ${rpcCalls.join(", ")}`);
    assert.ok(rpcCalls.every(call => call.startsWith("peer-remote:")), `unexpected non-remote RPC call: ${rpcCalls.join(", ")}`);
  } finally {
    stopLocal();
    stopRemote();
  }
});

test("cross-host boundary regressions: cross-timezone footer & HostBreakdown, failed-host coverage, agent-filtered By Host, shared sidebar scope, remote roster without useAgent, and zh-CN error localization", async () => {
  const result = await build({
    stdin: {
      contents: [
        'export { UsageSidebarItem, UsagePopover } from "./sidebar";',
        'export { UsageScreen } from "./screen";',
        'export { RequestRecords } from "./requests";',
      ].join("\n"),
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
  let activeLocale = "en-US";
  const useAgentCalls: string[] = [];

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
    useEffect(fn: () => any, deps?: any[]) {
      const store = hookStores.get(activePath) ?? [];
      hookStores.set(activePath, store);
      const idx = hookIndex++;
      const prev = store[idx] as any[] | undefined;
      if (!prev || !deps || deps.length !== prev.length || deps.some((d, i) => !Object.is(d, prev[i]))) {
        store[idx] = deps;
        fn();
      }
    },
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

  let configuredHosts: Array<{ serverId: string; label: string; status: "online" | "offline" }> = [
    { serverId: "host-sh", label: "Shanghai", status: "online" },
    { serverId: "host-la", label: "Los Angeles", status: "online" },
  ];

  const sampleUsage = (tokens: number, cost: number) => ({
    inputTokens: tokens / 2,
    outputTokens: tokens / 2,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: tokens,
    cost,
  });

  let hostReports: Record<string, any> = {};
  let hostReportErrors: Record<string, Error | null> = {};
  let requestErrorByHost: Record<string, Error | null> = {};
  const rpcPayloads: Array<{ host: string; name: string; input: any }> = [];
  const pendingQueryFns: Array<() => Promise<unknown>> = [];

  const interpolate = (template: string, options?: Record<string, unknown>) =>
    options ? template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(options[k] ?? "")) : template;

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
                const err = hostReportErrors[serverId] ?? null;
                return {
                  data: err ? undefined : hostReports[serverId],
                  error: err,
                  isError: Boolean(err),
                  isPending: false,
                  isFetching: false,
                  refetch: async () => ({}),
                };
              }
              if (kind === "usage-session-list") {
                return {
                  data: {
                    sessions: serverId === "host-la" ? [{
                      id: "sess-la-1",
                      agent: "antigravity",
                      title: "LA agent session",
                      paseoAgentId: "paseo-la-agent-42",
                      lastActivity: "2026-12-15T22:00:00Z",
                      usage: sampleUsage(30_000, 0.3),
                      models: [{ model: "gemini-4-neon", usage: sampleUsage(30_000, 0.3) }],
                    }] : [],
                    agents: ["antigravity", "codex"],
                    total: serverId === "host-la" ? 1 : 0,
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
              if (kind === "usage-requests") {
                const err = requestErrorByHost[serverId] ?? null;
                if (err) {
                  return { data: undefined, error: err, isError: true, isPending: false, isFetching: false, refetch: async () => ({}) };
                }
                return {
                  data: {
                    rows: [],
                    total: 0,
                    offset: 0,
                    pageSize: 40,
                    summary: {
                      totals: {
                        requests: 0, inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0,
                        cost: 0, unpricedRequests: 0, avgSpeed: null, avgTtftMs: null, cacheHitRate: null,
                      },
                      byAccount: [],
                    },
                    providers: [],
                    models: [],
                    accounts: [],
                    sessions: [],
                    indexing: false,
                    scanned: 1,
                    sources: 1,
                    skipped: 0,
                    updatedAt: Date.now(),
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
          useAgent: (agentId: string) => {
            useAgentCalls.push(agentId);
            return null;
          },
          useSettings: () => ({ status: "ready", values: { showSessionSpeed: true, speedWindowSeconds: 5 } }),
          useRpc: (contract: { name: string }) => async (input: any) => {
            rpcPayloads.push({ host: "local", name: contract.name, input });
            return {};
          },
          defineTranslations: ({ resources }: any) => ({
            resources,
            message: (k: string) => resources.en?.[k] ?? k,
          }),
          useTranslation: (bundle: any) => {
            const lang = activeLocale.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
            const dict = bundle.resources[lang] ?? bundle.resources.en;
            return {
              locale: activeLocale,
              t: (k: string, opts?: Record<string, unknown>) => interpolate(dict[k] ?? k, opts),
            };
          },
        };
      }
      if (id === "@getpaseo/plugin/client/ui") {
        const ModalComp: any = hostComponent("Modal");
        ModalComp.Content = hostComponent("ModalContent");
        return {
          AgentChat: hostComponent("AgentChat"),
          copyText: async () => {},
          Icon: hostComponent("Icon"),
          Modal: ModalComp,
          ProviderIcon: hostComponent("ProviderIcon"),
          ScrollView: hostComponent("HostScrollView"),
          Select: hostComponent("Select"),
          useToast: () => ({ show: () => {}, error: () => {} }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopSh = peerStore.register({
    rpc: async (contract: { name: string }, input: any) => {
      rpcPayloads.push({ host: "host-sh", name: contract.name, input });
      return { turns: [], active: false, members: [], partial: false };
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-sh", label: "Shanghai" } }) } },
  });
  const stopLa = peerStore.register({
    rpc: async (contract: { name: string }, input: any) => {
      rpcPayloads.push({ host: "host-la", name: contract.name, input });
      return { turns: [], active: false, members: [], partial: false };
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-la", label: "Los Angeles" } }) } },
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
    const { UsageSidebarItem, UsagePopover, UsageScreen, RequestRecords } = module.exports;
    const shHost = { id: "host-sh", label: "Shanghai" };

    // Counterexample 1A & 1B: Shanghai is on 2026-12-16 (10K, $0.10, codex); LA is still on 2026-12-15 (30K, $0.30, antigravity).
    hostReports = {
      "host-sh": {
        today: "2026-12-16",
        timezone: "Asia/Shanghai",
        generatedAt: Date.now(),
        usageRefreshedAt: Date.now(),
        agents: ["codex"],
        daily: [{ period: "2026-12-16", usage: sampleUsage(10_000, 0.1), agents: [{ agent: "codex", usage: sampleUsage(10_000, 0.1), models: [] }] }],
        weekly: [],
        monthly: [],
        recentSessions: [],
        refreshError: null,
      },
      "host-la": {
        today: "2026-12-15",
        timezone: "America/Los_Angeles",
        generatedAt: Date.now(),
        usageRefreshedAt: Date.now(),
        agents: ["antigravity"],
        daily: [{ period: "2026-12-15", usage: sampleUsage(30_000, 0.3), agents: [{ agent: "antigravity", usage: sampleUsage(30_000, 0.3), models: [] }] }],
        weekly: [],
        monthly: [],
        recentSessions: [],
        refreshError: null,
      },
    };

    const renderFooter = () => expand(jsx(UsageSidebarItem, { theme: DARK_THEME, host: shHost, openPopover: () => {} }), "footer")[0]!;
    const footerCrossDay = renderFooter();
    assert.match(textContent(footerCrossDay), /40\.0K/, "footer must sum each host's local today tokens");
    assert.match(textContent(footerCrossDay), /\$0\.40/, "footer must sum each host's local today cost instead of only latest ISO bucket");

    // On UsageScreen viewing selected date 2026-12-16, HostBreakdown must show Shanghai 10.0K (100%) and LA 0 (0%, $0.00), NEVER LA's 30.0K today!
    const screenCrossDay = expand(
      jsx(UsageScreen, {
        theme: DARK_THEME,
        host: shHost,
        layout: { compact: false, platform: "web" },
        params: { kind: "daily", period: "2026-12-16" },
      }),
      "screen-crossday",
    )[0]!;
    const shRowCrossDay = findAll(screenCrossDay, n => n.props.testID === "ccusage-by-host-row-host-sh")[0]!;
    const laRowCrossDay = findAll(screenCrossDay, n => n.props.testID === "ccusage-by-host-row-host-la")[0]!;
    assert.match(textContent(shRowCrossDay), /10\.0K/);
    assert.match(textContent(shRowCrossDay), /100%/);
    assert.doesNotMatch(textContent(laRowCrossDay), /30\.0K/, "HostBreakdown must never fall back to entry.today when selected period is absent");
    assert.match(textContent(laRowCrossDay), /0%/);
    assert.match(textContent(laRowCrossDay), /\$0\.00/);

    // Counterexample 1C: When LA (a ready host) fails with an error and no report, footer must show 1/2 warning pill and not claim 2 hosts aggregated.
    hostReportErrors = { "host-la": new Error("Host reconnected") };
    const footerErrored = renderFooter();
    const partialBadge = findAll(footerErrored, n => n.props.testID === "ccusage-fleet-partial")[0];
    assert.ok(partialBadge, "expected 1/2 partial warning badge when a ready host query fails");
    assert.equal(textContent(partialBadge), "1/2");
    assert.match(footerErrored.props.accessibilityLabel, /1 of 2 hosts included \(1 failed\)/);
    assert.doesNotMatch(footerErrored.props.accessibilityLabel, /2 hosts aggregated/);
    hostReportErrors = {};

    // Counterexample 2: Same date 2026-12-16 (Shanghai codex 10K, LA antigravity 30K), filtering by agent="codex" updates By Host to 10K (100%) and 0 (0%).
    hostReports["host-la"] = {
      ...hostReports["host-la"],
      today: "2026-12-16",
      daily: [{ period: "2026-12-16", usage: sampleUsage(30_000, 0.3), agents: [{ agent: "antigravity", usage: sampleUsage(30_000, 0.3), models: [] }] }],
    };
    const screenAgentFiltered = expand(
      jsx(UsageScreen, {
        theme: DARK_THEME,
        host: shHost,
        layout: { compact: false, platform: "web" },
        params: { kind: "daily", agent: "codex" },
      }),
      "screen-agent-filter",
    )[0]!;
    const shRowFiltered = findAll(screenAgentFiltered, n => n.props.testID === "ccusage-by-host-row-host-sh")[0]!;
    const laRowFiltered = findAll(screenAgentFiltered, n => n.props.testID === "ccusage-by-host-row-host-la")[0]!;
    assert.match(textContent(shRowFiltered), /10\.0K/);
    assert.match(textContent(shRowFiltered), /100%/);
    assert.doesNotMatch(textContent(laRowFiltered), /30\.0K/);
    assert.match(textContent(laRowFiltered), /0%/);

    // Counterexample 3: Selecting LA in UsagePopover updates UsageSidebarItem footer and persists across popover close & reopen; removing LA resets to "all".
    const renderPopover = (mountKey: string) =>
      expand(
        jsx(UsagePopover, {
          theme: DARK_THEME,
          host: shHost,
          layout: { compact: false, platform: "web" },
          close: () => {},
          openScreen: () => {},
        }),
        mountKey,
      )[0]!;
    const pop1 = renderPopover("pop-first");
    const laScopeTab = findAll(pop1, n => n.props.testID === "ccusage-host-scope-host-la")[0]!;
    laScopeTab.props.onPress();

    const footerScopedLa = renderFooter();
    assert.match(textContent(footerScopedLa), /30\.0K/, "footer must reflect selected single host from UsagePopover");
    assert.match(textContent(footerScopedLa), /\$0\.30/);
    assert.equal(textContent(findAll(footerScopedLa, n => n.props.testID === "ccusage-footer-host-scope")[0]!), "Los Angeles");

    // Reopening popover under a brand-new mount path retains host-la selection.
    const popReopened = renderPopover("pop-reopened");
    const laTabReopened = findAll(popReopened, n => n.props.testID === "ccusage-host-scope-host-la")[0]!;
    assert.equal(laTabReopened.props.accessibilityState?.selected, true);

    // Removing host-la from configuredHosts automatically resets shared sidebar scope back to "all".
    const savedHosts = configuredHosts;
    configuredHosts = [{ serverId: "host-sh", label: "Shanghai", status: "online" }];
    const footerReset = renderFooter();
    assert.match(textContent(footerReset), /10\.0K/);
    configuredHosts = savedHosts;

    // Counterexample 4: Expanding remote LA session on UsageScreen does NOT call local useAgent() and routes rosterRpc to host-la.
    useAgentCalls.length = 0;
    const renderFullScreen = () =>
      expand(
        jsx(UsageScreen, {
          theme: DARK_THEME,
          host: shHost,
          layout: { compact: false, platform: "web" },
          params: { kind: "daily" },
        }),
        "screen-sessions",
      )[0]!;
    let fullScreen = renderFullScreen();
    const sessionRowExpand = findAll(
      fullScreen,
      n => n.props["aria-expanded"] === false && String(n.props.accessibilityLabel ?? "").includes("LA agent session"),
    )[0]!;
    sessionRowExpand.props.onPress();
    fullScreen = renderFullScreen();
    assert.equal(useAgentCalls.length, 0, "remote SessionList speed view must not query local host useAgent(agentId)");
    const remoteRosterTab = findAll(fullScreen, n => n.props.testID === "usage-agent-roster")[0];
    assert.ok(remoteRosterTab, "remote session with paseoAgentId must expose Agents roster tab");
    pendingQueryFns.length = 0;
    remoteRosterTab.props.onPress();
    fullScreen = renderFullScreen();
    rpcPayloads.length = 0;
    for (const fn of pendingQueryFns) await fn();
    const rosterCall = rpcPayloads.find(c => c.name === "usage.session.agents");
    assert.ok(rosterCall, "expected rosterRpc call");
    assert.equal(rosterCall.host, "host-la");
    assert.deepEqual(JSON.parse(JSON.stringify(rosterCall.input)), { agentId: "paseo-la-agent-42", scope: "session" });

    // Counterexample 5: zh-CN UI localizes peer transport errors across UsageScreen, UsagePopover, and RequestRecords without bare English error strings.
    activeLocale = "zh-CN";
    hostReports["host-la"] = {
      ...hostReports["host-la"],
      refreshError: "Host reconnected",
      sessionRefreshError: "Host unavailable",
    };
    const zhScreen = expand(
      jsx(UsageScreen, {
        theme: DARK_THEME,
        host: shHost,
        layout: { compact: false, platform: "web" },
        params: { kind: "daily" },
      }),
      "screen-zh",
    )[0]!;
    const zhScreenNotice = findAll(zhScreen, n => n.props.testID === "usage-refresh-error-notice")[0]!;
    assert.match(textContent(zhScreenNotice), /刷新用量失败：Los Angeles：主机连接已重置，请重试/);
    assert.doesNotMatch(textContent(zhScreen), /Host reconnected|Host unavailable/);

    const zhPop = renderPopover("pop-zh");
    assert.match(textContent(zhPop), /刷新用量失败：Los Angeles：主机连接已重置，请重试/);
    assert.doesNotMatch(textContent(zhPop), /Host reconnected|Host unavailable/);

    requestErrorByHost = { "host-la": new Error("Host reconnected") };
    const zhRequests = expand(
      jsx(RequestRecords, {
        theme: DARK_THEME,
        host: shHost,
        layout: { compact: false, platform: "web" },
        params: {},
        scope: "all",
      }),
      "requests-zh",
    )[0]!;
    const zhReqNotice = findAll(zhRequests, n => n.props.testID === "request-partial-error")[0]!;
    assert.match(textContent(zhReqNotice), /部分主机请求记录读取异常：Los Angeles：主机连接已重置，请重试/);
    assert.doesNotMatch(textContent(zhReqNotice), /Host reconnected/);
  } finally {
    stopSh();
    stopLa();
  }
});

test("real TanStack QueryClient + DaemonConnectionError integration: bilingual transport/timeout localization and 1/2 host coverage across UsageScreen (overview & requests) and UsagePopover", async () => {
  const { QueryClient, QueryObserver, QueriesObserver, MutationObserver } = pluginRequire("@tanstack/react-query");
  const { DaemonConnectionError, DaemonRpcError } = pluginRequire("@getpaseo/client/internal/daemon-client-core");

  const result = await build({
    stdin: {
      contents: [
        'export { UsageSidebarItem, UsagePopover } from "./sidebar";',
        'export { UsageScreen } from "./screen";',
        'export { SessionList } from "./session-list";',
        'export { RequestRecords } from "./requests";',
      ].join("\n"),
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

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const observerCleanups: Array<() => void> = [];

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
    useEffect(fn: () => any, deps?: any[]) {
      const store = hookStores.get(activePath) ?? [];
      hookStores.set(activePath, store);
      const idx = hookIndex++;
      const prev = store[idx] as any[] | undefined;
      if (!prev || !deps || deps.length !== prev.length || deps.some((d, i) => !Object.is(d, prev[i]))) {
        store[idx] = deps;
        fn();
      }
    },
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

  const configuredHosts = [
    { serverId: "host-a", label: "Alpha", status: "online" as const },
    { serverId: "host-b", label: "Beta", status: "online" as const },
  ];

  const sampleUsage = (tokens: number, cost: number) => ({
    inputTokens: tokens / 2,
    outputTokens: tokens / 2,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: tokens,
    cost,
  });

  const alphaReport = {
    today: "2026-12-16",
    timezone: "Asia/Shanghai",
    generatedAt: Date.now(),
    usageRefreshedAt: Date.now(),
    agents: ["codex"],
    daily: [{ period: "2026-12-16", usage: sampleUsage(10_000, 0.1), agents: [{ agent: "codex", usage: sampleUsage(10_000, 0.1), models: [] }] }],
    weekly: [],
    monthly: [],
    recentSessions: [],
    refreshError: null,
  };

  const alphaRequests = {
    rows: [{
      id: "req-alpha-1",
      provider: "codex" as const,
      session: "sess-alpha-1",
      at: Date.parse("2026-12-16T08:00:00Z"),
      model: "gpt-6.2-sol",
      effort: null,
      tier: null,
      modelBasis: "response" as const,
      account: null,
      accountLabel: null,
      kind: "request" as const,
      status: "success" as const,
      input: 1000,
      cached: 8000,
      cacheWrite: 0,
      output: 1000,
      ttftMs: 420,
      decodeMs: 1200,
      durationMs: 1620,
      timing: "provider" as const,
      recordedCost: null,
      error: null,
      agentId: "alpha-agent-1",
      title: "Alpha healthy request",
      cost: 0.1,
      costKind: "estimated" as const,
      speed: 64,
      speedBasis: "decode" as const,
      cacheHit: 88.8,
      anomaly: null,
    }],
    total: 1,
    offset: 0,
    pageSize: 40,
    summary: {
      totals: {
        requests: 1, inputTokens: 1000, cachedTokens: 8000, cacheWriteTokens: 0, outputTokens: 1000, totalTokens: 10_000,
        cost: 0.1, unpricedRequests: 0, avgSpeed: 64, avgTtftMs: 420, speedSamples: 1, ttftSamples: 1, cacheHitRate: 0.888,
      },
      byAccount: [],
    },
    providers: ["codex"],
    models: ["gpt-6.2-sol"],
    accounts: [],
    sessions: [],
    indexing: false,
    scanned: 1,
    sources: 1,
    skipped: 0,
    updatedAt: Date.now(),
  };

  const alphaSessions = {
    sessions: [],
    agents: ["codex"],
    total: 0,
    offset: 0,
    complete: true,
  };

  const toasts: string[] = [];
  let locale = "zh-CN";
  let betaErrorFactory: () => Error = () =>
    new DaemonConnectionError("Transport not connected", "DAEMON_CONNECTION_LOST");

  const interpolate = (template: string, options?: Record<string, unknown>) =>
    options ? template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(options[k] ?? "")) : template;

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
          useQueryClient: () => queryClient,
          useIsMutating: () => queryClient.isMutating(),
          useQuery(options: any) {
            const normalized = { ...options, refetchInterval: false };
            const store = hookStores.get(activePath) ?? [];
            hookStores.set(activePath, store);
            const idx = hookIndex++;
            let obs = store[idx] as InstanceType<typeof QueryObserver> | undefined;
            if (!obs) {
              obs = new QueryObserver(queryClient, normalized);
              store[idx] = obs;
              observerCleanups.push(obs.subscribe(() => {}));
            } else {
              obs.setOptions(normalized);
            }
            return obs.getCurrentResult();
          },
          useQueries({ queries }: { queries: any[] }) {
            const normalized = queries.map((q) => ({ ...q, refetchInterval: false }));
            const store = hookStores.get(activePath) ?? [];
            hookStores.set(activePath, store);
            const idx = hookIndex++;
            let obs = store[idx] as InstanceType<typeof QueriesObserver> | undefined;
            if (!obs) {
              obs = new QueriesObserver(queryClient, normalized);
              store[idx] = obs;
              observerCleanups.push(obs.subscribe(() => {}));
            } else {
              obs.setQueries(normalized);
            }
            return obs.getCurrentResult();
          },
          useMutation(options: any) {
            const store = hookStores.get(activePath) ?? [];
            hookStores.set(activePath, store);
            const idx = hookIndex++;
            let obs = store[idx] as InstanceType<typeof MutationObserver> | undefined;
            if (!obs) {
              obs = new MutationObserver(queryClient, options);
              store[idx] = obs;
              observerCleanups.push(obs.subscribe(() => {}));
            } else {
              obs.setOptions(options);
            }
            const current = obs.getCurrentResult();
            return {
              ...current,
              mutate: (vars: any, mutateOpts?: any) => { void obs!.mutate(vars, mutateOpts).catch(() => {}); },
              mutateAsync: (vars: any, mutateOpts?: any) => obs!.mutate(vars, mutateOpts),
            };
          },
        };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useHosts: () => configuredHosts,
          useAgent: () => null,
          useSettings: () => ({ status: "ready", values: { showSessionSpeed: true, speedWindowSeconds: 5 } }),
          useRpc: (contract: { name: string }) => async () => {
            if (contract.name === "usage.report") return alphaReport;
            if (contract.name === "usage.requests") return alphaRequests;
            if (contract.name === "usage.sessions.list") return alphaSessions;
            return {};
          },
          defineTranslations: ({ resources }: any) => ({
            resources,
            message: (k: string) => resources["zh-CN"]?.[k] ?? resources.en?.[k] ?? k,
          }),
          useTranslation: (bundle: any) => {
            const dict = bundle.resources[locale] ?? bundle.resources.en;
            return {
              locale,
              t: (k: string, opts?: Record<string, unknown>) => interpolate(dict[k] ?? k, opts),
            };
          },
        };
      }
      if (id === "@getpaseo/plugin/client/ui") {
        const ModalComp: any = hostComponent("Modal");
        ModalComp.Content = hostComponent("ModalContent");
        return {
          AgentChat: hostComponent("AgentChat"),
          copyText: async () => {},
          Icon: hostComponent("Icon"),
          Modal: ModalComp,
          ProviderIcon: hostComponent("ProviderIcon"),
          ScrollView: hostComponent("HostScrollView"),
          Select: hostComponent("Select"),
          useToast: () => ({ show: () => {}, error: (message: string) => toasts.push(message) }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopAlpha = peerStore.register({
    rpc: async (contract: { name: string }) => {
      if (contract.name === "usage.report") return alphaReport;
      if (contract.name === "usage.requests") return alphaRequests;
      if (contract.name === "usage.sessions.list") return alphaSessions;
      if (contract.name === "usage.prices.update") return alphaReport;
      return {};
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-a", label: "Alpha" } }) } },
  });
  const stopBeta = peerStore.register({
    rpc: async () => {
      throw betaErrorFactory();
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-b", label: "Beta" } }) } },
  });

  const settle = () => new Promise(resolve => setTimeout(resolve, 25));
  await settle();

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

  const forbiddenEnglish = /Unexpected server response|Daemon client closed|Daemon(?:Rpc|Connection)Error|Transport not connected|Connection lost|WebSocket|Timed out|Timeout waiting|No response to|Request failed|requestType=|code=|errorName=|DAEMON_/i;

  try {
    const { UsageSidebarItem, UsagePopover, UsageScreen } = module.exports;
    const alphaHost = { id: "host-a", label: "Alpha" };

    // 1. UsageScreen on Overview tab: real QueriesObserver runs Alpha (10K/$0.10) + Beta (rejects with DaemonConnectionError Transport not connected).
    const renderOverviewScreen = () =>
      expand(
        jsx(UsageScreen, {
          theme: DARK_THEME,
          host: alphaHost,
          layout: { compact: false, platform: "web" },
          params: { kind: "daily" },
        }),
        "rq-overview-screen",
      )[0]!;
    renderOverviewScreen();
    await settle();
    let overviewTree = renderOverviewScreen();

    const overviewText = textContent(overviewTree);
    assert.doesNotMatch(overviewText, forbiddenEnglish, `UsageScreen overview leaked raw SDK error: ${overviewText}`);
    assert.match(overviewText, /已汇总 1\/2 台就绪主机/, "UsageScreen overview subtitle must deduct failed ready host");
    assert.doesNotMatch(overviewText, /已汇总全部 2 台在线主机/);

    const overviewCoverageBadge = findAll(overviewTree, n => n.props.testID === "ccusage-host-coverage-badge")[0]!;
    assert.equal(textContent(overviewCoverageBadge), "已汇总 1/2 台");

    const overviewBetaTab = findAll(overviewTree, n => n.props.testID === "ccusage-host-scope-host-b")[0]!;
    assert.equal(overviewBetaTab.props.accessibilityLabel, "Beta · 连接异常");
    assert.match(textContent(overviewBetaTab), /连接异常/);

    const overviewNotice = findAll(overviewTree, n => n.props.testID === "usage-refresh-error-notice")[0]!;
    assert.equal(textContent(overviewNotice), "刷新用量失败：Beta：主机连接已断开，请稍后重试");

    // Both scopes use real queries. A total failure has one retry notice, a partial failure one warning.
    const renderSessions = (scope: string) => expand(jsx("View", { children: jsx(module.exports.SessionList, {
      theme: DARK_THEME, host: alphaHost, scope, report: alphaReport, agent: null, swatchOrder: [],
      clock: new Intl.DateTimeFormat("zh-CN"), narrow: false, lifetime: false,
    }) }), "rq-sessions-" + scope)[0]!;
    renderSessions("all");
    renderSessions("host-b");
    await settle();
    const partialSessions = renderSessions("all");
    assert.equal(findAll(partialSessions, n => n.props.testID === "session-partial-error").length, 1);
    assert.doesNotMatch(textContent(partialSessions), /无法加载会话列表/);
    const failedSessions = renderSessions("host-b");
    assert.equal(findAll(failedSessions, n => n.props.testID === "session-partial-error").length, 0);
    assert.match(textContent(failedSessions), /无法加载会话列表。 主机连接已断开，请稍后重试/);
    assert.equal(findAll(failedSessions, n => n.props.accessibilityRole === "button" && textContent(n) === "重试").length, 1);

    // 2. UsageScreen opened directly on Requests tab (`params: { view: "requests" }`): subtitle + HostScopeBar badge must also show 1/2 and localized error!
    const renderRequestsScreen = () =>
      expand(
        jsx(UsageScreen, {
          theme: DARK_THEME,
          host: alphaHost,
          layout: { compact: false, platform: "web" },
          params: { view: "requests" },
        }),
        "rq-requests-screen",
      )[0]!;
    renderRequestsScreen();
    await settle();
    const requestsScreenTree = renderRequestsScreen();

    const requestsScreenText = textContent(requestsScreenTree);
    assert.doesNotMatch(requestsScreenText, forbiddenEnglish, `UsageScreen requests leaked raw SDK error: ${requestsScreenText}`);
    assert.match(requestsScreenText, /已汇总 1\/2 台就绪主机/, "UsageScreen requests subtitle must deduct failed ready host");
    assert.doesNotMatch(requestsScreenText, /已汇总全部 2 台在线主机/);

    const requestsCoverageBadge = findAll(requestsScreenTree, n => n.props.testID === "ccusage-host-coverage-badge")[0]!;
    assert.equal(textContent(requestsCoverageBadge), "已汇总 1/2 台");

    const requestsPartialNotice = findAll(requestsScreenTree, n => n.props.testID === "request-partial-error")[0]!;
    assert.equal(textContent(requestsPartialNotice), "部分主机请求记录读取异常：Beta：主机连接已断开，请稍后重试");

    // 3. UsageSidebarItem + UsagePopover: both show 1/2 coverage, warning status on Beta, localized initial error, and localized manual Refresh mutation timeout!
    const renderFooter = () =>
      expand(jsx(UsageSidebarItem, { theme: DARK_THEME, host: alphaHost, openPopover: () => {} }), "rq-footer")[0]!;
    renderFooter();
    await settle();
    const footerTree = renderFooter();
    assert.equal(textContent(findAll(footerTree, n => n.props.testID === "ccusage-fleet-partial")[0]!), "1/2");

    const renderPop = () =>
      expand(
        jsx(UsagePopover, {
          theme: DARK_THEME,
          host: alphaHost,
          layout: { compact: false, platform: "web" },
          close: () => {},
          openScreen: () => {},
        }),
        "rq-popover",
      )[0]!;
    renderPop();
    await settle();
    let popTree = renderPop();

    const popCoverageBadge = findAll(popTree, n => n.props.testID === "ccusage-host-coverage-badge")[0]!;
    assert.equal(textContent(popCoverageBadge), "1/2 在线");
    const popBetaTab = findAll(popTree, n => n.props.testID === "ccusage-host-scope-host-b")[0]!;
    assert.equal(popBetaTab.props.accessibilityLabel, "Beta · 连接异常");
    assert.match(textContent(popTree), /刷新用量失败：Beta：主机连接已断开，请稍后重试/);
    assert.doesNotMatch(textContent(popTree), forbiddenEnglish);

    // Switch Beta failure mode to DAEMON_REQUEST_TIMEOUT and click manual Refresh button inside UsagePopover (real MutationObserver).
    betaErrorFactory = () =>
      new DaemonConnectionError("No response to plugin.rpc.invoke.request after 30000ms", "DAEMON_REQUEST_TIMEOUT");
    const popRefreshBtn = findAll(popTree, n => n.props.accessibilityLabel === "刷新用量")[0]!;
    popRefreshBtn.props.onPress();
    await settle();
    popTree = renderPop();
    assert.match(textContent(popTree), /刷新用量失败：Beta：主机连接响应超时，请重试/);
    assert.doesNotMatch(textContent(popTree), forbiddenEnglish);

    // Switch Beta failure mode to DaemonRpcError(plugin_not_running) and click Update prices on UsageScreen (real MutationObserver).
    betaErrorFactory = () =>
      new DaemonRpcError({
        requestId: "req-price-1",
        error: "Plugin ccusage-stats is not running",
        requestType: "plugin.rpc.invoke.request",
        code: "plugin_not_running",
      });
    const updatePricesBtn = findAll(overviewTree, n => n.props.testID === "ccusage-update-prices-button")[0]!;
    updatePricesBtn.props.onPress();
    await settle();
    overviewTree = renderOverviewScreen();
    assert.match(textContent(overviewTree), /刷新用量失败：Beta：该主机上的 Token 用量插件尚未就绪/);
    assert.doesNotMatch(textContent(overviewTree), forbiddenEnglish);
    // A selected host has no usable data. Both actions must emit a localized toast
    // and retain the full label in the error detail, even when the query has no label.
    configuredHosts[1].label = "Dev: Box";
    betaErrorFactory = () => new Error("Daemon client closed");
    for (const [language, detail, prefix, refreshToast, priceToast] of [
      ["zh-CN", "主机连接已断开，请稍后重试", "Dev: Box：", "刷新用量失败", "更新价格表失败"],
      ["en-US", "Host disconnected, please retry", "Dev: Box: ", "Could not refresh usage", "Could not update prices"],
    ]) {
      locale = language;
      const renderSelected = () => expand(jsx(UsageScreen, {
        theme: DARK_THEME, host: alphaHost, layout: { compact: false, platform: "web" }, params: { host: "host-b" },
      }), "rq-selected-" + locale)[0]!;
      renderSelected();
      await settle();
      const initial = textContent(renderSelected());
      assert.ok(initial.includes(detail) && !initial.includes(prefix + detail), initial);
      assert.doesNotMatch(initial, forbiddenEnglish);
      for (const [button, expected] of [
        ["ccusage-refresh-button", refreshToast], ["ccusage-update-prices-button", priceToast],
      ]) {
        toasts.length = 0;
        findAll(renderSelected(), n => n.props.testID === button)[0]!.props.onPress();
        await settle();
        assert.deepEqual(toasts, [expected]);
        const body = textContent(renderSelected());
        assert.ok(body.includes(prefix + detail), body);
        assert.doesNotMatch(body, forbiddenEnglish);
      }
    }
  } finally {
    for (const unsub of observerCleanups) unsub();
    queryClient.clear();
    stopAlpha();
    stopBeta();
  }
});
