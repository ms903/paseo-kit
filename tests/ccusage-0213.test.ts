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

test("ccusage-stats 0.10.1 targets Paseo 0.21.3, aligns zod 4.6.7, and removes deprecated SDK APIs", async () => {
  const pkg = JSON.parse(await readFile(join(pluginRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(pluginRoot, "paseo-plugin.json"), "utf8"));

  assert.equal(pkg.version, "0.10.1");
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
  assert.match(canonical, /export function resolvePopoverMaxHeight\b/);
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
  let alphaErrorFactory: (() => Error) | null = null;
  let betaReportOverrides: Record<string, unknown> | null = null;
  let betaSessionError: (() => Error) | null = null;
  let alphaSessionError: (() => Error) | null = null;
  let betaActionOnlyError: (() => Error) | null = null;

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
            if (contract.name === "usage.sessions.list" && alphaSessionError) throw alphaSessionError();
            if (alphaErrorFactory) throw alphaErrorFactory();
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
          useToast: () => ({
            show: (message: string) => toasts.push(message),
            error: (message: string) => toasts.push(message),
          }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopAlpha = peerStore.register({
    rpc: async (contract: { name: string }) => {
      if (contract.name === "usage.sessions.list" && alphaSessionError) throw alphaSessionError();
      if (alphaErrorFactory) throw alphaErrorFactory();
      if (contract.name === "usage.report") return alphaReport;
      if (contract.name === "usage.requests") return alphaRequests;
      if (contract.name === "usage.sessions.list") return alphaSessions;
      if (contract.name === "usage.prices.update") return alphaReport;
      return {};
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-a", label: "Alpha" } }) } },
  });
  const stopBeta = peerStore.register({
    rpc: async (contract: { name: string }, input?: any) => {
      if (contract.name === "usage.sessions.list" && betaSessionError) throw betaSessionError();
      if (betaActionOnlyError) {
        if (contract.name === "usage.prices.update" || (contract.name === "usage.report" && input?.refresh)) {
          throw betaActionOnlyError();
        }
        if (contract.name === "usage.report") return { ...alphaReport, ...(betaReportOverrides ?? {}) };
        if (contract.name === "usage.requests") return alphaRequests;
        if (contract.name === "usage.sessions.list") return alphaSessions;
        return {};
      }
      if (betaReportOverrides && contract.name === "usage.report") {
        return { ...alphaReport, ...betaReportOverrides };
      }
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
    // F1: A selected host omits the redundant host prefix in both query errors and refresh/price actions.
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
        assert.ok(body.includes(detail) && !body.includes(prefix + detail), body);
        assert.doesNotMatch(body, forbiddenEnglish);
      }
    }

    // F1 (when selected host has data and refresh / price update fails): banner must omit host prefix.
    locale = "zh-CN";
    betaActionOnlyError = () => new Error("Daemon client closed");
    queryClient.clear();
    const renderSelectedLoaded = () => expand(jsx(UsageScreen, {
      theme: DARK_THEME, host: alphaHost, layout: { compact: false, platform: "web" }, params: { host: "host-b" },
    }), "rq-selected-loaded")[0]!;
    renderSelectedLoaded();
    await settle();
    for (const button of ["ccusage-refresh-button", "ccusage-update-prices-button"]) {
      findAll(renderSelectedLoaded(), n => n.props.testID === button)[0]!.props.onPress();
      await settle();
      const notice = findAll(renderSelectedLoaded(), n => n.props.testID === "usage-refresh-error-notice")[0]!;
      assert.equal(textContent(notice), "刷新用量失败：主机连接已断开，请稍后重试");
    }

    // F2 (navigation openAgent toast attribution): multi-host "all" includes host label; selected host omits it.
    betaActionOnlyError = () => new Error("Daemon client closed");
    for (const [scopeParam, expectAttributed] of [["all", true], ["host-b", false]] as const) {
      queryClient.clear();
      toasts.length = 0;
      const renderNav = () => expand(jsx(UsageScreen, {
        theme: DARK_THEME,
        host: alphaHost,
        layout: { compact: false, platform: "web" },
        params: { view: "requests", host: scopeParam },
        navigation: { openAgent: () => Promise.reject(new Error("Daemon client closed")) },
      }), "rq-nav-" + scopeParam)[0]!;
      renderNav();
      await settle();
      let navTree = renderNav();
      const previewBtns = findAll(navTree, n => n.props.testID === "request-preview-chat");
      previewBtns[0]!.props.onPress();
      navTree = renderNav();
      const previewHostId = findAll(navTree, n => n.props.testID === "request-preview-agent-chat")[0]!.props.hostId;
      const expectedHostLabel = previewHostId === "host-b" ? "Dev: Box" : "Alpha";
      findAll(navTree, n => n.props.testID === "request-preview-open-agent")[0]!.props.onPress();
      await settle();
      navTree = renderNav();
      findAll(navTree, n => n.props.testID === "request-row")[0]!.props.onPress();
      navTree = renderNav();
      findAll(navTree, n => n.props.testID === "request-details-open")[0]!.props.onPress();
      await settle();
      const expectedToast = expectAttributed
        ? `${expectedHostLabel}：主机连接已断开，请稍后重试`
        : "主机连接已断开，请稍后重试";
      assert.deepEqual(toasts, [expectedToast, expectedToast]);
    }
    betaActionOnlyError = null;

    // F3: When report carries sessionRefreshError and 100% of session queries fail, SessionList renders only the single load-error notice with Retry.
    queryClient.clear();
    betaReportOverrides = { sessionRefreshError: "Daemon client closed" };
    alphaSessionError = () => new Error("Daemon client closed");
    betaSessionError = () => new Error("Daemon client closed");
    const renderDualSessionFail = () => expand(jsx(UsageScreen, {
      theme: DARK_THEME, host: alphaHost, layout: { compact: false, platform: "web" }, params: { kind: "daily" },
    }), "rq-f3-sessions")[0]!;
    renderDualSessionFail();
    await settle();
    renderDualSessionFail();
    await settle();
    const f3Tree = renderDualSessionFail();
    const f3Text = textContent(f3Tree);
    assert.match(f3Text, /无法加载会话列表。 Alpha：主机连接已断开，请稍后重试；Dev: Box：主机连接已断开，请稍后重试/);
    assert.doesNotMatch(f3Text, /刷新会话失败：/);
    assert.equal(findAll(f3Tree, n => n.props.testID === "session-partial-error").length, 0);
    assert.equal(findAll(f3Tree, n => n.props.accessibilityRole === "button" && textContent(n) === "重试").length, 1);
    betaReportOverrides = null;
    alphaSessionError = null;
    betaSessionError = null;

    // F2 (multi-host "all" with 1 ready host + 1 offline host): failing ready host keeps host attribution across overview, requests, and popover.
    queryClient.clear();
    configuredHosts[1].status = "offline" as any;
    alphaErrorFactory = () => new DaemonConnectionError("Unexpected server response: 502", "DAEMON_CONNECTION_LOST");
    for (const [labelKey, comp, extraProps] of [
      ["f2-overview", UsageScreen, { params: {} }],
      ["f2-requests", UsageScreen, { params: { view: "requests" } }],
      ["f2-popover", UsagePopover, { close: () => {}, openScreen: () => {} }],
    ] as const) {
      const renderOneReady = () => expand(jsx(comp, {
        theme: DARK_THEME,
        host: alphaHost,
        layout: { compact: false, platform: "web" },
        ...extraProps,
      }), labelKey)[0]!;
      renderOneReady();
      await settle();
      const tree = renderOneReady();
      const badge = findAll(tree, n => n.props.testID === "ccusage-host-coverage-badge")[0]!;
      assert.match(textContent(badge), /0\/2/);
      const bodyText = textContent(tree);
      assert.ok(bodyText.includes("Alpha：主机连接已断开，请稍后重试"), `${labelKey} missing host attribution: ${bodyText}`);
    }
    alphaErrorFactory = null;
    configuredHosts[1].status = "online";
  } finally {
    for (const unsub of observerCleanups) unsub();
    queryClient.clear();
    stopAlpha();
    stopBeta();
  }
});

test("Card variant='inset' remains borderless even with semantic tone and QuotaPopover default card avoids outer border", async () => {
  const result = await build({
    stdin: {
      contents: [
        'export { Card, kit, mix } from "./ui-kit";',
        'export { QuotaShortcut } from "../../antigravity-accounts/client/accounts";',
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

  const jsx = (type: any, props: any, key?: any) => ({ $$el: true, type, props: props ?? {}, key });
  const jsxRuntimeMock = { jsx, jsxs: jsx, Fragment: Symbol.for("react.fragment") };
  const hostComponent = (name: string) => {
    const comp = (props: any) => jsx(name, props);
    Object.defineProperty(comp, "name", { value: name });
    return comp;
  };
  const accountsState = {
    defaultId: "default",
    canPrepareLogin: false,
    entries: [
      { id: "default", availability: "system", label: "System", note: "", quota: null },
      { id: "a2", availability: "ready", label: "Second", note: "", quota: null },
    ],
  };
  const module = { exports: {} as any };
  runInNewContext(result.outputFiles[0]!.text, {
    module,
    exports: module.exports,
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
      if (id === "react") {
        return {
          useState: (v: any) => [typeof v === "function" ? v() : v, () => {}],
          useRef: (v: any) => ({ current: v }),
          useEffect: () => {},
          useMemo: (fn: any) => fn(),
          useCallback: (fn: any) => fn,
          Fragment: jsxRuntimeMock.Fragment,
        };
      }
      if (id === "react/jsx-runtime") return jsxRuntimeMock;
      if (id === "react-native") {
        return {
          ActivityIndicator: hostComponent("ActivityIndicator"),
          Linking: { openURL: async () => {} },
          Platform: { OS: "web" },
          Pressable: hostComponent("Pressable"),
          ScrollView: hostComponent("ScrollView"),
          Text: hostComponent("Text"),
          View: hostComponent("View"),
          useWindowDimensions: () => ({ width: 1024, height: 768 }),
        };
      }
      if (id === "@tanstack/react-query") {
        return {
          useQuery: () => ({ data: accountsState, isPending: false, isError: false, error: null, refetch: async () => {} }),
          useQueries: ({ queries }: { queries: any[] }) => queries.map(() => ({ data: false, isFetching: false, error: null, refetch: async () => {} })),
          useMutation: () => ({ mutate: () => {}, mutateAsync: async () => {}, isPending: false }),
          useQueryClient: () => ({ getQueryData: () => undefined, setQueryData: () => {} }),
        };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useRpc: () => async () => accountsState,
          useComposer: () => ({ context: "draft", agent: { metadata: {}, provider: "" }, setMetadata: () => {} }),
          useSettings: () => ({ status: "ready", values: { showQuotaShortcut: true } }),
          useTranslation: () => ({ t: (k: string) => k, locale: "en-US" }),
          defineTranslations: ({ resources }: any) => ({ resources, message: (k: string) => k }),
        };
      }
      if (id === "@getpaseo/plugin/client/ui") {
        return {
          copyText: async () => {},
          Icon: hostComponent("Icon"),
          ScrollView: hostComponent("HostScrollView"),
          Select: hostComponent("Select"),
          SettingsAction: hostComponent("SettingsAction"),
          SettingsCard: hostComponent("SettingsCard"),
          SettingsSection: hostComponent("SettingsSection"),
          SettingsSelect: hostComponent("SettingsSelect"),
          SettingsSwitch: hostComponent("SettingsSwitch"),
          TextInput: hostComponent("TextInput"),
          useToast: () => ({ show: () => {}, error: () => {} }),
        };
      }
      return pluginRequire(id);
    },
  });

  const { Card, kit, mix, QuotaShortcut } = module.exports;
  const flattenStyle = (style: any): Record<string, any> =>
    Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean).map(flattenStyle)) : (style ?? {});

  const insetPlain = flattenStyle(Card({ theme: DARK_THEME, variant: "inset" }).props.style);
  assert.equal(insetPlain.borderWidth, 0);
  assert.equal(insetPlain.borderColor, "transparent");

  const insetWarn = flattenStyle(Card({ theme: DARK_THEME, variant: "inset", tone: "warning" }).props.style);
  assert.equal(insetWarn.borderWidth, 0);
  assert.equal(insetWarn.borderColor, "transparent");
  assert.equal(insetWarn.backgroundColor, kit(DARK_THEME).tone("warning").soft);

  const raisedWarn = flattenStyle(Card({ theme: DARK_THEME, variant: "raised", tone: "warning" }).props.style);
  assert.equal(raisedWarn.borderWidth, 1);
  assert.equal(raisedWarn.borderColor, kit(DARK_THEME).tone("warning").line);

  const outlineCard = flattenStyle(Card({ theme: DARK_THEME, variant: "outline" }).props.style);
  assert.equal(outlineCard.borderWidth, 1);

  let openedPopover: any = null;
  function expand(el: any): RenderedNode[] {
    if (el == null || typeof el === "boolean") return [];
    if (typeof el === "string" || typeof el === "number") return [{ type: "#text", props: {}, children: [], text: String(el) }];
    if (Array.isArray(el)) return el.flatMap(expand);
    if (!el.$$el) return [];
    if (el.type === jsxRuntimeMock.Fragment) return expand(el.props.children);
    if (typeof el.type === "function") return expand(el.type(el.props));
    const children = typeof el.props.children === "function" ? el.props.children({}) : el.props.children;
    return [{ type: el.type, props: el.props, children: expand(children) }];
  }
  const shortcutTree = expand(jsx(QuotaShortcut, {
    theme: DARK_THEME,
    host: { id: "host-a", label: "Alpha" },
    openPopover: (comp: any) => { openedPopover = comp; },
  }))[0]!;
  findAll(shortcutTree, n => n.props.testID === "agy-quota-footer")[0]!.props.onPress();
  assert.equal(typeof openedPopover, "function");

  const popoverEl = openedPopover({
    theme: DARK_THEME,
    host: { id: "host-a", label: "Alpha" },
    layout: { compact: false, platform: "web" },
    close: () => {},
    openScreen: () => {},
  });
  const insetCards: Record<string, any>[] = [];
  (function walk(el: any) {
    if (!el || typeof el !== "object") return;
    if (Array.isArray(el)) { el.forEach(walk); return; }
    if (el.$$el && typeof el.type === "function" && /^Card\d*$/.test(el.type.name) && el.props.variant === "inset") {
      insetCards.push(flattenStyle(el.type(el.props).props.style));
    }
    if (el.$$el && typeof el.type === "function") walk(el.type(el.props));
    else if (el.$$el) walk(typeof el.props.children === "function" ? el.props.children({}) : el.props.children);
  })(popoverEl);

  assert.equal(insetCards.length, 2);
  for (const style of insetCards) {
    assert.equal(style.borderWidth, 0);
    assert.equal(style.borderColor, "transparent");
  }
  const k = kit(DARK_THEME);
  assert.equal(insetCards[0]!.backgroundColor, mix(k.c.accent, k.c.inset, 0.1));
  assert.equal(insetCards[1]!.backgroundColor, k.c.inset);
});

test("state transitions: scope switches clear/isolate actionErrors and in-flight actions, and UsagePopover visible-window slide-out stays aligned", async () => {
  const { QueryClient, QueryObserver, QueriesObserver, MutationObserver } = pluginRequire("@tanstack/react-query");

  const result = await build({
    stdin: {
      contents: [
        'export { UsagePopover } from "./sidebar";',
        'export { UsageScreen } from "./screen";',
        'export { sidebarScopeStore } from "./fleet-data";',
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
      const prev = store[idx] as { deps?: any[]; cleanup?: () => void } | undefined;
      if (!prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => !Object.is(d, prev.deps![i]))) {
        prev?.cleanup?.();
        const cleanup = fn();
        store[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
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

  let configuredHosts = [
    { serverId: "host-a", label: "Alpha", status: "online" as const },
    { serverId: "host-b", label: "Beta", status: "online" as const },
  ];
  let shift = 0;
  const dayKey = (offset: number) => new Date(Date.UTC(2026, 11, 16 + offset)).toISOString().slice(0, 10);
  const weekKey = (offset: number) => new Date(Date.UTC(2026, 11, 14 + offset * 7)).toISOString().slice(0, 10);
  const monthKey = (offset: number) => new Date(Date.UTC(2026, 11 + offset, 1)).toISOString().slice(0, 7);
  const makeUsage = (tokens: number) => ({
    inputTokens: tokens,
    outputTokens: 0,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: tokens,
    cost: tokens / 100,
  });
  const makeSeriesReport = (hostId: string, curShift: number) => {
    const base = hostId === "host-a" ? 100 : 200;
    const makeEntry = (key: string, idx: number, offsetBase: number) => {
      const u = makeUsage(base + offsetBase + idx);
      return { period: key, usage: u, agents: [{ agent: "codex", usage: u, models: [{ model: "m", usage: u }] }] };
    };
    const daily = Array.from({ length: 30 }, (_, j) => {
      const idx = j + curShift - 29;
      return makeEntry(dayKey(idx), idx, 50);
    });
    const weekly = Array.from({ length: 12 }, (_, j) => {
      const idx = j + curShift - 11;
      return makeEntry(weekKey(idx), idx, 100);
    });
    const monthly = Array.from({ length: 12 }, (_, j) => {
      const idx = j + curShift - 11;
      return makeEntry(monthKey(idx), idx, 200);
    });
    const totalUsage = makeUsage(base + 500);
    return {
      today: dayKey(curShift),
      timezone: "UTC",
      generatedAt: Date.parse(`${dayKey(curShift)}T12:00:00Z`),
      usageRefreshedAt: Date.parse(`${dayKey(curShift)}T12:00:00Z`),
      agents: ["codex"],
      daily,
      weekly,
      monthly,
      total: { period: "total", usage: totalUsage, agents: [{ agent: "codex", usage: totalUsage, models: [{ model: "m", usage: totalUsage }] }] },
      recentSessions: [],
      refreshError: null,
      refreshing: false,
    };
  };
  const emptySessions = { sessions: [], agents: ["codex"], total: 0, offset: 0, complete: true };

  type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (err: unknown) => void };
  const defer = <T = void>(): Deferred<T> => {
    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  let rpcOverride: ((hostId: string, method: string, input?: any) => Promise<any> | undefined) | null = null;
  const invokeRpc = async (hostId: string, method: string, input?: any) => {
    const custom = rpcOverride?.(hostId, method, input);
    if (custom !== undefined) return custom;
    if (method === "usage.report" || method === "usage.prices.update") return makeSeriesReport(hostId, shift);
    if (method === "usage.sessions.list") return emptySessions;
    return {};
  };

  const toasts: string[] = [];
  const openedScreens: any[] = [];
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
          useRpc: (contract: { name: string }) => (input?: any) => invokeRpc("host-a", contract.name, input),
          defineTranslations: ({ resources }: any) => ({
            resources,
            message: (k: string) => resources["zh-CN"]?.[k] ?? resources.en?.[k] ?? k,
          }),
          useTranslation: (bundle: any) => ({
            locale: "zh-CN",
            t: (k: string, opts?: Record<string, unknown>) => interpolate(bundle.resources["zh-CN"][k] ?? k, opts),
          }),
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
          useToast: () => ({
            show: (message: string) => toasts.push(message),
            error: (message: string) => toasts.push(message),
          }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopAlpha = peerStore.register({
    rpc: (contract: { name: string }, input?: any) => invokeRpc("host-a", contract.name, input),
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-a", label: "Alpha" } }) } },
  });
  const stopBeta = peerStore.register({
    rpc: (contract: { name: string }, input?: any) => invokeRpc("host-b", contract.name, input),
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-b", label: "Beta" } }) } },
  });

  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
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

  const { UsagePopover, UsageScreen, sidebarScopeStore } = module.exports;
  const alphaHost = { id: "host-a", label: "Alpha" };

  try {
    // 1. UsagePopover: HostBreakdown row click clears Beta's stale actionErrors, and returning to "all" does not resurrect it.
    rpcOverride = (hostId, method, input) => {
      if (hostId === "host-b" && method === "usage.report" && input?.refresh) {
        return Promise.reject(new Error("Daemon client closed"));
      }
      return undefined;
    };
    const renderPopover = (mountKey: string) => expand(jsx(UsagePopover, {
      theme: DARK_THEME,
      host: alphaHost,
      layout: { compact: false, platform: "web" },
      close: () => {},
      openScreen: (req: any) => openedScreens.push(req),
    }), mountKey)[0]!;

    renderPopover("pop-row");
    await settle();
    let popTree = renderPopover("pop-row");
    findAll(popTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-row");
    assert.match(textContent(popTree), /刷新用量失败：Beta：主机连接已断开，请稍后重试/);

    findAll(popTree, n => n.props.testID === "ccusage-by-host-row-host-a")[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-row");
    assert.equal(sidebarScopeStore.getSnapshot(), "host-a");
    assert.doesNotMatch(textContent(popTree), /主机连接已断开/);

    // Returning to "all" must not resurrect the cleared error from before the scope switch.
    findAll(popTree, n => n.props.testID === "ccusage-host-scope-all")[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-row");
    assert.doesNotMatch(textContent(popTree), /主机连接已断开/);

    // 2. UsagePopover: external sidebarScopeStore update & selected-host removal fallback both clear actionErrors.
    findAll(popTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-row");
    assert.match(textContent(popTree), /Beta：主机连接已断开/);

    sidebarScopeStore.setScope("host-a");
    popTree = renderPopover("pop-row");
    assert.doesNotMatch(textContent(popTree), /主机连接已断开/);

    sidebarScopeStore.setScope("host-b");
    popTree = renderPopover("pop-row");
    await settle();
    popTree = renderPopover("pop-row");
    findAll(popTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-row");
    assert.match(textContent(popTree), /刷新用量失败：主机连接已断开，请稍后重试/);

    configuredHosts = [{ serverId: "host-a", label: "Alpha", status: "online" as const }];
    popTree = renderPopover("pop-row");
    assert.doesNotMatch(textContent(popTree), /主机连接已断开/);
    configuredHosts = [
      { serverId: "host-a", label: "Alpha", status: "online" as const },
      { serverId: "host-b", label: "Beta", status: "online" as const },
    ];
    sidebarScopeStore.setScope("all");

    // 3. In-flight refresh race on UsagePopover: switching scope before Beta rejects discards stale error & toast.
    const popGate = defer<void>();
    rpcOverride = (hostId, method, input) => {
      if (hostId === "host-b" && method === "usage.report" && input?.refresh) {
        return popGate.promise.then(() => { throw new Error("Daemon client closed"); });
      }
      return undefined;
    };
    toasts.length = 0;
    renderPopover("pop-inflight");
    await settle();
    popTree = renderPopover("pop-inflight");
    findAll(popTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    findAll(renderPopover("pop-inflight"), n => n.props.testID === "ccusage-host-scope-host-a")[0]!.props.onPress();
    await settle();
    popGate.resolve();
    await settle();
    popTree = renderPopover("pop-inflight");
    assert.doesNotMatch(textContent(popTree), /刷新用量失败|Beta：|主机连接已断开/);
    assert.deepEqual(toasts, []);
    sidebarScopeStore.setScope("all");

    // 4. In-flight refresh & price update race on UsageScreen, including generation-safe updatingPrices state.
    const renderScreen = (mountKey: string) => expand(jsx(UsageScreen, {
      theme: DARK_THEME,
      host: alphaHost,
      layout: { compact: false, platform: "web" },
      params: { kind: "daily" },
    }), mountKey)[0]!;

    const screenRefreshGate = defer<void>();
    rpcOverride = (hostId, method, input) => {
      if (hostId === "host-b" && method === "usage.report" && input?.refresh) {
        return screenRefreshGate.promise.then(() => { throw new Error("Daemon client closed"); });
      }
      return undefined;
    };
    toasts.length = 0;
    renderScreen("screen-refresh-race");
    await settle();
    let screenTree = renderScreen("screen-refresh-race");
    findAll(screenTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    findAll(renderScreen("screen-refresh-race"), n => n.props.testID === "ccusage-host-scope-host-a")[0]!.props.onPress();
    await settle();
    screenRefreshGate.resolve();
    await settle();
    screenTree = renderScreen("screen-refresh-race");
    assert.equal(findAll(screenTree, n => n.props.testID === "usage-refresh-error-notice").length, 0);
    assert.deepEqual(toasts, []);

    const stalePriceGate = defer<void>();
    const activePriceGate = defer<void>();
    let alphaPriceCalls = 0;
    rpcOverride = (hostId, method) => {
      if (method === "usage.prices.update") {
        if (hostId === "host-b") {
          return stalePriceGate.promise.then(() => { throw new Error("Daemon client closed"); });
        }
        alphaPriceCalls += 1;
        if (alphaPriceCalls === 2) {
          return activePriceGate.promise.then(() => makeSeriesReport("host-a", shift));
        }
      }
      return undefined;
    };
    toasts.length = 0;
    renderScreen("screen-price-race");
    await settle();
    screenTree = renderScreen("screen-price-race");
    findAll(screenTree, n => n.props.testID === "ccusage-update-prices-button")[0]!.props.onPress();
    await settle();
    screenTree = renderScreen("screen-price-race");
    assert.equal(findAll(screenTree, n => n.props.testID === "ccusage-update-prices-button")[0]!.props.disabled, true);

    // Switch to Alpha while "all" price update is still in-flight: button becomes interactive on Alpha.
    findAll(screenTree, n => n.props.testID === "ccusage-host-scope-host-a")[0]!.props.onPress();
    await settle();
    screenTree = renderScreen("screen-price-race");
    const alphaPriceBtn = findAll(screenTree, n => n.props.testID === "ccusage-update-prices-button")[0]!;
    assert.equal(alphaPriceBtn.props.disabled, false);

    // Trigger a newer price update on Alpha, then let the stale "all" price update reject.
    alphaPriceBtn.props.onPress();
    await settle();
    screenTree = renderScreen("screen-price-race");
    assert.equal(findAll(screenTree, n => n.props.testID === "ccusage-update-prices-button")[0]!.props.disabled, true);

    stalePriceGate.resolve();
    await settle();
    screenTree = renderScreen("screen-price-race");
    assert.equal(findAll(screenTree, n => n.props.testID === "usage-refresh-error-notice").length, 0);
    assert.deepEqual(toasts, []);
    // Newer Alpha price update must still show busy/disabled until its own promise resolves.
    assert.equal(findAll(screenTree, n => n.props.testID === "ccusage-update-prices-button")[0]!.props.disabled, true);

    activePriceGate.resolve();
    await settle();
    screenTree = renderScreen("screen-price-race");
    assert.equal(findAll(screenTree, n => n.props.testID === "ccusage-update-prices-button")[0]!.props.disabled, false);

    // 5. UsagePopover visible-window slide-out keeps Headline & HostBreakdown aligned and omits stale period in openScreen.
    rpcOverride = null;
    shift = 0;
    queryClient.clear();
    sidebarScopeStore.setScope("all");
    openedScreens.length = 0;
    renderPopover("pop-slide");
    await settle();
    popTree = renderPopover("pop-slide");

    const barButtons = findAll(
      popTree,
      n => n.type === "Pressable" && n.props.accessibilityRole === "button" && typeof n.props.accessibilityLabel === "string" && n.props.accessibilityLabel.includes("2026年12月3日"),
    );
    assert.equal(barButtons.length, 1);
    barButtons[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-slide");
    // Before shift: earliest visible day 2026-12-03 -> Alpha = 137, Beta = 237, total = 374.
    assert.match(textContent(popTree), /374/);
    assert.match(textContent(findAll(popTree, n => n.props.testID === "ccusage-by-host-row-host-a")[0]!), /137/);
    assert.match(textContent(findAll(popTree, n => n.props.testID === "ccusage-by-host-row-host-b")[0]!), /237/);

    findAll(popTree, n => n.props.accessibilityLabel === "打开用量详情")[0]!.props.onPress();
    assert.equal(openedScreens.at(-1).params.period, "2026-12-03");

    // Advance by 1 day: 2026-12-03 slides out of the 14-day popover window (2026-12-04..2026-12-17) while still in the 30-day report.
    shift = 1;
    findAll(popTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    popTree = renderPopover("pop-slide");
    await settle();
    popTree = renderPopover("pop-slide");

    // Both Headline and HostBreakdown fall back to 2026-12-17: Alpha = 151, Beta = 251, total = 402.
    assert.match(textContent(popTree), /2026年12月17日/);
    assert.match(textContent(popTree), /402/);
    assert.match(textContent(findAll(popTree, n => n.props.testID === "ccusage-by-host-row-host-a")[0]!), /151/);
    assert.match(textContent(findAll(popTree, n => n.props.testID === "ccusage-by-host-row-host-b")[0]!), /251/);

    findAll(popTree, n => n.props.accessibilityLabel === "打开用量详情")[0]!.props.onPress();
    assert.equal(openedScreens.at(-1).params.period, undefined);
  } finally {
    for (const unsub of observerCleanups) unsub();
    queryClient.clear();
    sidebarScopeStore.setScope("all");
    stopAlpha();
    stopBeta();
  }
});

test("UsagePopover same-turn scope roundtrip invalidates settled error and in-flight refresh via monotonic epoch while preserving idempotent writes", async () => {
  const { QueryClient, QueriesObserver, MutationObserver } = pluginRequire("@tanstack/react-query");

  const result = await build({
    stdin: {
      contents: [
        'export { UsagePopover } from "./sidebar";',
        'export { sidebarScopeStore } from "./fleet-data";',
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

  // 1. Verify globalThis backward-compatibility guard upgrades a pre-existing legacy store without getEpoch.
  for (const frozen of [false, true]) {
    let legacyCurrent = "host-b";
    const legacyListeners = new Set<() => void>();
    const legacyStore = {
      getSnapshot: () => legacyCurrent,
      setScope(next: string) {
        if (legacyCurrent === next) return;
        legacyCurrent = next;
        legacyListeners.forEach(fn => fn());
      },
      subscribe(fn: () => void) {
        legacyListeners.add(fn);
        return () => { legacyListeners.delete(fn); };
      },
    };
    if (frozen) Object.freeze(legacyStore);

    const compatGlobal = Object.create(globalThis);
    compatGlobal[Symbol.for("ms903.ccusage-stats.sidebar-scope.v1")] = legacyStore;
    const compatModule = { exports: {} as any };
    runInNewContext(result.outputFiles[0]!.text, {
      globalThis: compatGlobal,
      module: compatModule,
      exports: compatModule.exports,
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
        if (id === "react") {
          return {
            useState: (v: any) => [typeof v === "function" ? v() : v, () => {}],
            useRef: (v: any) => ({ current: v }),
            useEffect: () => {},
            useMemo: (fn: any) => fn(),
            useCallback: (fn: any) => fn,
            useSyncExternalStore: (_sub: any, snap: () => any) => snap(),
            memo: (c: any) => c,
            Fragment: Symbol.for("react.fragment"),
          };
        }
        if (id === "react/jsx-runtime") return { jsx: () => null, jsxs: () => null, Fragment: Symbol.for("react.fragment") };
        if (id === "react-native") return { ActivityIndicator: "ActivityIndicator", Platform: { OS: "web" }, Pressable: "Pressable", ScrollView: "ScrollView", Text: "Text", TextInput: "TextInput", View: "View" };
        if (id === "@tanstack/react-query") return { useQueryClient: () => ({}), useQueries: () => [], useMutation: () => ({ mutateAsync: async () => ({}) }) };
        if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
        if (id === "@getpaseo/plugin/client") return { useHosts: () => [], useRpc: () => async () => ({}), defineTranslations: ({ resources }: any) => ({ resources, message: (k: string) => k }), useTranslation: () => ({ locale: "zh-CN", t: (k: string) => k }) };
        if (id === "@getpaseo/plugin/client/ui") return { Icon: "Icon", useToast: () => ({ show: () => {}, error: () => {} }) };
        return pluginRequire(id);
      },
    });
    const upgraded = compatModule.exports.sidebarScopeStore;
    assert.equal(upgraded.getSnapshot(), "host-b");
    assert.equal(upgraded.getEpoch(), 0);
    upgraded.setScope("host-b");
    assert.equal(upgraded.getEpoch(), 0);
    upgraded.setScope("host-a");
    upgraded.setScope("host-b");
    assert.equal(upgraded.getSnapshot(), "host-b");
    assert.equal(upgraded.getEpoch(), 2);
  }

  // 2. React 19-style microtask-scheduled useSyncExternalStore harness: only re-renders when at least one snapshot changes.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const observerCleanups: Array<() => void> = [];
  const hookStores = new Map<string, any[]>();
  const externalStoreEntries = new Map<string, { value: unknown; getSnapshot: () => unknown; subscribe: (cb: () => void) => () => void; unsub?: () => void }>();
  let pendingEffects: Array<() => void> = [];
  let activePath = "";
  let hookIndex = 0;
  let commitCount = 0;
  let lastTree: RenderedNode | null = null;
  let scheduled = false;
  let renderRoot: (() => RenderedNode) | null = null;

  const scheduleCommit = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (renderRoot) lastTree = renderRoot();
    });
  };

  const reactMock = {
    useState(initial: any) {
      const store = hookStores.get(activePath) ?? [];
      hookStores.set(activePath, store);
      const idx = hookIndex++;
      if (!(idx in store)) store[idx] = typeof initial === "function" ? initial() : initial;
      const setState = (next: any) => {
        const value = typeof next === "function" ? next(store[idx]) : next;
        if (!Object.is(store[idx], value)) {
          store[idx] = value;
          scheduleCommit();
        }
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
      const prev = store[idx] as { deps?: any[]; cleanup?: () => void } | undefined;
      if (!prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, i) => !Object.is(d, prev.deps![i]))) {
        pendingEffects.push(() => {
          prev?.cleanup?.();
          const cleanup = fn();
          store[idx] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
        });
      }
    },
    useMemo(fn: () => any) { return fn(); },
    useCallback(fn: any) { return fn; },
    useSyncExternalStore(subscribe: (cb: () => void) => () => void, getSnapshot: () => unknown) {
      const key = `${activePath}#sync#${hookIndex++}`;
      const value = getSnapshot();
      const existing = externalStoreEntries.get(key);
      if (!existing) {
        const entry: { value: unknown; getSnapshot: () => unknown; subscribe: (cb: () => void) => () => void; unsub?: () => void } = {
          value,
          getSnapshot,
          subscribe,
        };
        externalStoreEntries.set(key, entry);
        pendingEffects.push(() => {
          entry.unsub = subscribe(() => {
            // Microtask check mirrors React 19 bailout when a same-turn roundtrip restores identical snapshots.
            queueMicrotask(() => {
              if (!Object.is(entry.getSnapshot(), entry.value)) scheduleCommit();
            });
          });
        });
      } else {
        existing.value = value;
        existing.getSnapshot = getSnapshot;
      }
      return value;
    },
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
  const sampleUsage = { inputTokens: 200, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 200, cost: 2 };
  const sampleReport = {
    today: "2026-12-16",
    timezone: "UTC",
    generatedAt: Date.parse("2026-12-16T12:00:00Z"),
    usageRefreshedAt: Date.parse("2026-12-16T12:00:00Z"),
    agents: ["codex"],
    daily: [{ period: "2026-12-16", usage: sampleUsage, agents: [{ agent: "codex", usage: sampleUsage, models: [{ model: "m", usage: sampleUsage }] }] }],
    weekly: [],
    monthly: [],
    total: { period: "total", usage: sampleUsage, agents: [{ agent: "codex", usage: sampleUsage, models: [{ model: "m", usage: sampleUsage }] }] },
    recentSessions: [],
    refreshError: null,
    refreshing: false,
  };

  let rpcHandler: (hostId: string, method: string, input?: any) => Promise<any> = async () => sampleReport;
  const rpcCalls: Array<{ hostId: string; method: string; refresh?: boolean }> = [];
  const toasts: string[] = [];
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
    queueMicrotask,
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
          useIsMutating: (filters?: any) => queryClient.isMutating(filters),
          useQueries({ queries }: { queries: any[] }) {
            const normalized = queries.map((q) => ({ ...q, refetchInterval: false }));
            const store = hookStores.get(activePath) ?? [];
            hookStores.set(activePath, store);
            const idx = hookIndex++;
            let obs = store[idx] as InstanceType<typeof QueriesObserver> | undefined;
            if (!obs) {
              obs = new QueriesObserver(queryClient, normalized);
              store[idx] = obs;
              observerCleanups.push(obs.subscribe(() => scheduleCommit()));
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
              observerCleanups.push(obs.subscribe(() => scheduleCommit()));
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
          useRpc: (contract: { name: string }) => (input?: any) => {
            rpcCalls.push({ hostId: "host-a", method: contract.name, refresh: input?.refresh });
            return rpcHandler("host-a", contract.name, input);
          },
          defineTranslations: ({ resources }: any) => ({
            resources,
            message: (k: string) => resources["zh-CN"]?.[k] ?? resources.en?.[k] ?? k,
          }),
          useTranslation: (bundle: any) => ({
            locale: "zh-CN",
            t: (k: string, opts?: Record<string, unknown>) => interpolate(bundle.resources["zh-CN"][k] ?? k, opts),
          }),
        };
      }
      if (id === "@getpaseo/plugin/client/ui") {
        return {
          Icon: hostComponent("Icon"),
          useToast: () => ({
            show: (message: string) => toasts.push(message),
            error: (message: string) => toasts.push(message),
          }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopAlpha = peerStore.register({
    rpc: (contract: { name: string }, input?: any) => {
      rpcCalls.push({ hostId: "host-a", method: contract.name, refresh: input?.refresh });
      return rpcHandler("host-a", contract.name, input);
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-a", label: "Alpha" } }) } },
  });
  const stopBeta = peerStore.register({
    rpc: (contract: { name: string }, input?: any) => {
      rpcCalls.push({ hostId: "host-b", method: contract.name, refresh: input?.refresh });
      return rpcHandler("host-b", contract.name, input);
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-b", label: "Beta" } }) } },
  });

  const { UsagePopover, sidebarScopeStore } = module.exports;
  const alphaHost = { id: "host-a", label: "Alpha" };

  function expand(el: any, path: string): RenderedNode[] {
    if (el === null || el === undefined || typeof el === "boolean") return [];
    if (typeof el === "string" || typeof el === "number") return [{ type: "#text", props: {}, children: [], text: String(el) }];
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

  const mountPopover = (mountKey: string) => {
    hookStores.clear();
    for (const entry of externalStoreEntries.values()) entry.unsub?.();
    externalStoreEntries.clear();
    for (const unsub of observerCleanups.splice(0)) unsub();
    queryClient.clear();
    toasts.length = 0;
    rpcCalls.length = 0;
    commitCount = 0;
    renderRoot = () => {
      pendingEffects = [];
      const tree = expand(jsx(UsagePopover, {
        theme: DARK_THEME,
        host: alphaHost,
        layout: { compact: false, platform: "web" },
        close: () => {},
        openScreen: () => {},
      }), mountKey)[0]!;
      commitCount += 1;
      const effects = pendingEffects;
      pendingEffects = [];
      for (const fn of effects) fn();
      return tree;
    };
    lastTree = renderRoot();
  };

  const settle = () => new Promise(resolve => setTimeout(resolve, 25));
  await settle();

  try {
    // A. Settled error on host-b: idempotent setScope("host-b") preserves it, same-turn setScope("host-a"); setScope("host-b") clears it automatically.
    rpcHandler = async (hostId, method, input) => {
      if (hostId === "host-b" && method === "usage.report" && input?.refresh) {
        throw new Error("Daemon client closed");
      }
      return sampleReport;
    };
    sidebarScopeStore.setScope("host-b");
    mountPopover("same-turn-settled");
    await settle();
    findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    assert.match(textContent(lastTree), /刷新用量失败：主机连接已断开，请稍后重试/);

    const commitsBeforeIdempotent = commitCount;
    const epochBeforeIdempotent = sidebarScopeStore.getEpoch();
    sidebarScopeStore.setScope("host-b");
    await settle();
    assert.equal(sidebarScopeStore.getEpoch(), epochBeforeIdempotent);
    assert.equal(commitCount, commitsBeforeIdempotent);
    assert.match(textContent(lastTree), /刷新用量失败：主机连接已断开，请稍后重试/);

    const commitsBeforeRoundtrip = commitCount;
    sidebarScopeStore.setScope("host-a");
    sidebarScopeStore.setScope("host-b");
    await settle();
    assert.equal(sidebarScopeStore.getSnapshot(), "host-b");
    assert.equal(sidebarScopeStore.getEpoch(), epochBeforeIdempotent + 2);
    assert.ok(commitCount > commitsBeforeRoundtrip, "same-turn roundtrip must schedule a re-render via epoch subscription");
    assert.doesNotMatch(textContent(lastTree), /主机连接已断开/);

    // B. In-flight refresh on host-b (no data -> toast path): same-turn roundtrip resets busy state and discards late error, toast, and stale refetch.
    let releaseStale!: () => void;
    const staleGate = new Promise<void>(resolve => { releaseStale = resolve; });
    rpcHandler = async (hostId, method, input) => {
      if (hostId === "host-b" && method === "usage.report") {
        if (input?.refresh) {
          await staleGate;
          throw new Error("Daemon client closed");
        }
        throw new Error("Timeout waiting for message (30000ms)");
      }
      return sampleReport;
    };
    sidebarScopeStore.setScope("host-b");
    mountPopover("same-turn-inflight");
    await settle();
    assert.match(textContent(lastTree), /主机连接响应超时/);
    findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    assert.equal(findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.accessibilityState.busy, true);
    const nonRefreshCallsBeforeRoundtrip = rpcCalls.filter(c => c.hostId === "host-b" && !c.refresh).length;

    const inflightCommitsBefore = commitCount;
    sidebarScopeStore.setScope("host-a");
    sidebarScopeStore.setScope("host-b");
    await settle();
    assert.ok(commitCount > inflightCommitsBefore);
    assert.equal(findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.accessibilityState.busy, false);

    releaseStale();
    await settle();
    assert.equal(findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.accessibilityState.busy, false);
    assert.doesNotMatch(textContent(lastTree), /主机连接已断开/);
    assert.match(textContent(lastTree), /主机连接响应超时/);
    assert.deepEqual(toasts, []);
    assert.equal(
      rpcCalls.filter(c => c.hostId === "host-b" && !c.refresh).length,
      nonRefreshCallsBeforeRoundtrip,
      "stale rejected refresh must not trigger refetch",
    );

    // C. Control with idempotent setScope("host-b") during in-flight refresh keeps busy state and surfaces error + toast on rejection.
    let releaseControl!: () => void;
    const controlGate = new Promise<void>(resolve => { releaseControl = resolve; });
    rpcHandler = async (hostId, method, input) => {
      if (hostId === "host-b" && method === "usage.report") {
        if (input?.refresh) {
          await controlGate;
          throw new Error("Daemon client closed");
        }
        throw new Error("Timeout waiting for message (30000ms)");
      }
      return sampleReport;
    };
    sidebarScopeStore.setScope("host-b");
    mountPopover("idempotent-inflight-control");
    await settle();
    findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.onPress();
    await settle();
    assert.equal(findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.accessibilityState.busy, true);

    sidebarScopeStore.setScope("host-b");
    await settle();
    assert.equal(findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.accessibilityState.busy, true);

    releaseControl();
    await settle();
    assert.equal(findAll(lastTree, n => n.props.testID === "ccusage-refresh-button")[0]!.props.accessibilityState.busy, false);
    assert.match(textContent(lastTree), /主机连接已断开/);
    assert.deepEqual(toasts, ["刷新用量失败"]);
  } finally {
    renderRoot = null;
    for (const entry of externalStoreEntries.values()) entry.unsub?.();
    for (const unsub of observerCleanups) unsub();
    queryClient.clear();
    sidebarScopeStore.setScope("all");
    stopAlpha();
    stopBeta();
  }
});

test("SessionList jump buttons catch sync throw and async reject with localized host-attributed or unattributed toasts", async () => {
  const { QueryClient, QueryObserver, QueriesObserver } = pluginRequire("@tanstack/react-query");

  const result = await build({
    stdin: {
      contents: 'export { SessionList } from "./session-list";',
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

  const hostA = { serverId: "host-a", label: "Alpha", status: "online" as const };
  const hostB = { serverId: "host-b", label: "10.0.0.2:6767", status: "online" as const };
  let configuredHosts: Array<{ serverId: string; label: string; status: "online" | "offline" }> = [hostA, hostB];
  let activeLocale = "zh-CN";
  const toasts: string[] = [];

  const sampleUsage = {
    inputTokens: 1200,
    outputTokens: 400,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 1600,
    cost: 0.08,
  };
  const makeSessionPage = (hostId: string, title: string, paseoAgentId: string, ts: string) => ({
    sessions: [{
      id: `sess-${hostId}`,
      agent: "codex",
      title,
      paseoAgentId,
      lastActivity: ts,
      usage: sampleUsage,
      models: [{ model: "gpt-6.2-sol", usage: sampleUsage }],
    }],
    agents: ["codex"],
    total: 1,
    offset: 0,
    complete: true,
  });
  const baseReport = {
    today: "2026-12-16",
    timezone: "UTC",
    generatedAt: Date.parse("2026-12-16T12:00:00Z"),
    usageRefreshedAt: Date.parse("2026-12-16T12:00:00Z"),
    agents: ["codex"],
    daily: [],
    weekly: [],
    monthly: [],
    recentSessions: [],
    refreshError: null,
  };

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
        };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useHosts: () => configuredHosts,
          useAgent: () => null,
          useSettings: () => ({ status: "ready", values: { showSessionSpeed: false, speedWindowSeconds: 5 } }),
          useRpc: (contract: { name: string }) => async () => {
            if (contract.name === "usage.sessions.list") {
              return makeSessionPage("host-a", "Chat A", "agent-A", "2026-12-16T10:00:00Z");
            }
            return { turns: [], active: false, status: "unavailable", hasOlder: false };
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
        return {
          Icon: hostComponent("Icon"),
          ProviderIcon: hostComponent("ProviderIcon"),
          useToast: () => ({
            show: (message: string) => toasts.push(message),
            error: (message: string) => toasts.push(message),
          }),
        };
      }
      return pluginRequire(id);
    },
  });

  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopA = peerStore.register({
    rpc: async (contract: { name: string }) => {
      if (contract.name === "usage.sessions.list") {
        return makeSessionPage("host-a", "Chat A", "agent-A", "2026-12-16T10:00:00Z");
      }
      return { turns: [], active: false, status: "unavailable", hasOlder: false };
    },
    paseo: { hosts: { list: async () => ({ self: hostA }) } },
  });
  const stopB = peerStore.register({
    rpc: async (contract: { name: string }) => {
      if (contract.name === "usage.sessions.list") {
        return makeSessionPage("host-b", "Chat B", "agent-B", "2026-12-16T11:00:00Z");
      }
      return { turns: [], active: false, status: "unavailable", hasOlder: false };
    },
    paseo: { hosts: { list: async () => ({ self: hostB }) } },
  });

  function expand(el: any, path: string): RenderedNode[] {
    if (el === null || el === undefined || typeof el === "boolean") return [];
    if (typeof el === "string" || typeof el === "number") return [{ type: "#text", props: {}, children: [], text: String(el) }];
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

  const settle = () => new Promise(resolve => setTimeout(resolve, 15));
  await settle();

  const { SessionList } = module.exports;
  const unhandled: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandledRejection);

  try {
    const scenarios = [
      {
        name: "multi-all",
        hosts: [hostA, hostB],
        scope: "all" as const,
        multiHost: true,
        targetHost: hostB,
        targetTitle: "Chat B",
        targetAgentId: "agent-B",
        attributed: true,
      },
      {
        name: "multi-selected",
        hosts: [hostA, hostB],
        scope: "host-b" as const,
        multiHost: false,
        targetHost: hostB,
        targetTitle: "Chat B",
        targetAgentId: "agent-B",
        attributed: false,
      },
      {
        name: "single-host",
        hosts: [hostA],
        scope: "all" as const,
        multiHost: false,
        targetHost: hostA,
        targetTitle: "Chat A",
        targetAgentId: "agent-A",
        attributed: false,
      },
    ];

    const failureKinds = ["success", "throw", "reject", "blank-throw", "blank-reject"] as const;

    for (const locale of ["zh-CN", "en-US"] as const) {
      activeLocale = locale;
      const isZh = locale === "zh-CN";
      const sep = isZh ? "：" : ": ";

      for (const scenario of scenarios) {
        configuredHosts = scenario.hosts;
        queryClient.clear();
        hookStores.clear();

        for (const kind of failureKinds) {
          const calls: Array<{ agentId: string; serverId?: string }> = [];
          const navigation = {
            openAgent(input: { agentId: string; serverId?: string }) {
              calls.push(input);
              if (kind === "throw") throw new Error("Daemon client closed");
              if (kind === "reject") return Promise.reject(new Error("Daemon client closed"));
              if (kind === "blank-throw") throw new Error("");
              if (kind === "blank-reject") return Promise.reject(new Error(""));
            },
          };

          const mountKey = `session-jump-${locale}-${scenario.name}-${kind}`;
          const renderList = () => ({
            type: "root",
            props: {},
            children: expand(
              jsx(SessionList, {
                theme: DARK_THEME,
                host: { id: hostA.serverId, label: hostA.label },
                scope: scenario.scope,
                multiHost: scenario.multiHost,
                navigation,
                report: baseReport,
                agent: null,
                swatchOrder: ["codex"],
                clock: new Intl.DateTimeFormat(locale),
                narrow: false,
                lifetime: false,
              }),
              mountKey,
            ),
          });

          renderList();
          await settle();
          let tree = renderList();

          const expectedDisconnected = `${scenario.attributed ? scenario.targetHost.label + sep : ""}${
            isZh ? "主机连接已断开，请稍后重试" : "Host disconnected, please retry"
          }`;
          const expectedFallback = `${scenario.attributed ? scenario.targetHost.label + sep : ""}${
            isZh ? "主机未能完成请求，请稍后重试" : "The host could not complete the request. Please retry."
          }`;
          const expectedToasts = kind === "success"
            ? []
            : kind === "throw" || kind === "reject"
              ? [expectedDisconnected]
              : [expectedFallback];

          const verifyButton = async (testID: string) => {
            const btn = findAll(tree, n => n.props.testID === testID)[0];
            assert.ok(btn, `missing ${testID} in ${mountKey}`);
            const startCalls = calls.length;
            const startToasts = toasts.length;
            const startUnhandled = unhandled.length;
            let syncError: unknown = null;
            try {
              btn.props.onPress();
            } catch (err) {
              syncError = err;
            }
            await settle();
            assert.equal(syncError, null, `sync error escaped on ${testID} (${mountKey})`);
            assert.deepEqual(
              unhandled.slice(startUnhandled),
              [],
              `unhandledRejection escaped on ${testID} (${mountKey})`,
            );
            assert.deepEqual(
              calls.slice(startCalls).map(({ agentId, serverId }) => ({ agentId, serverId })),
              [{ agentId: scenario.targetAgentId, serverId: scenario.targetHost.serverId }],
              `unexpected openAgent args on ${testID} (${mountKey})`,
            );
            assert.deepEqual(
              toasts.slice(startToasts),
              expectedToasts,
              `unexpected toast on ${testID} (${mountKey})`,
            );
          };

          // 1. Row right-side quick jump button.
          await verifyButton(`session-row-open-${scenario.targetAgentId}`);

          // 2. Expand session drawer and test the drawer "Open session" button.
          const expandRow = findAll(
            tree,
            n => n.props["aria-expanded"] === false && String(n.props.accessibilityLabel ?? "").includes(scenario.targetTitle),
          )[0];
          assert.ok(expandRow, `missing expandable row for ${scenario.targetTitle} in ${mountKey}`);
          expandRow.props.onPress();
          tree = renderList();
          await verifyButton(`session-open-agent-${scenario.targetAgentId}`);
        }
      }
    }
  } finally {
    process.off("unhandledRejection", onUnhandledRejection);
    for (const unsub of observerCleanups) unsub();
    queryClient.clear();
    stopA();
    stopB();
  }
});

test("v0.10.0 Roster single-layer tree, Diagnostics 6-card grid with semantic reasons & 14d baselines, and SessionUsageContent pinned header", async () => {
  const result = await build({
    stdin: {
      contents: 'export { PerformancePanel } from "./performance"; export { SessionUsageContent } from "./session";',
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

  let activeLocale = "en";
  let rosterResponse: any = { members: [], partial: false };
  let diagnosticsResponse: any = { turn: null, baseline: {} };
  let agyResponse: any = null;
  let sessionUsageResponse: any = null;
  const rosterCalls: { host: string; input: any }[] = [];
  const pendingRosterQueries: (() => Promise<unknown>)[] = [];

  const interpolate = (template: string, options?: Record<string, string | number>) =>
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
          ScrollView: hostComponent("ScrollView"),
          Text: hostComponent("Text"),
          View: hostComponent("View"),
        };
      }
      if (id === "@tanstack/react-query") {
        return {
          useQuery(opts: any) {
            if (opts.enabled === false) {
              return { data: undefined, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            }
            const tag = String(opts.queryKey?.[0] ?? "");
            if (tag === "usage-roster") {
              pendingRosterQueries.push(() => opts.queryFn());
              return { data: rosterResponse, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            }
            if (tag === "usage-diagnostics") {
              return { data: diagnosticsResponse, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            }
            if (tag === "usage-agy-request-metrics") {
              return { data: agyResponse, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            }
            if (tag === "usage-session-speed") {
              if (opts.queryKey?.includes("diagnostics")) {
                return { data: diagnosticsResponse, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
              }
              return { data: { turns: [], active: false }, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            }
            if (tag === "session-usage") {
              return { data: sessionUsageResponse, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            }
            return { data: undefined, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
          },
          useMutation: () => ({ mutate: () => {}, isPending: false, isError: false }),
          useQueryClient: () => ({ invalidateQueries: () => {}, setQueryData: () => {} }),
        };
      }
      if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
      if (id === "@getpaseo/plugin/client") {
        return {
          useHosts: () => [
            { serverId: "host-local", label: "Local", status: "online" },
            { serverId: "host-remote", label: "Remote Box", status: "online" },
          ],
          useRpc: (contract: any) => async (input: any) => {
            if (contract?.name === "usage.session.agents") {
              rosterCalls.push({ host: "local", input });
              return rosterResponse;
            }
            if (contract?.name === "usage.session.diagnostics") return diagnosticsResponse;
            if (contract?.name === "usage.session.diagnostics.agy") return agyResponse;
            return {};
          },
          useAgent: (_id: string, sel?: (a: any) => any) => sel ? sel({ status: "idle", provider: "antigravity" }) : null,
          useSettings: () => ({ status: "ready", values: { showSessionSpeed: true, speedWindowSeconds: 5, speedPillBasis: "live" } }),
          defineTranslations: ({ resources }: { resources: Record<string, Record<string, string>> }) => ({
            resources,
            message: (k: string) => resources.en?.[k] ?? k,
          }),
          useTranslation: (def: { resources: Record<string, Record<string, string>> }) => ({
            locale: activeLocale,
            t: (k: string, opts?: Record<string, string | number>) =>
              interpolate(def.resources[activeLocale]?.[k] ?? def.resources.en?.[k] ?? k, opts),
          }),
        };
      }
      if (id === "@getpaseo/plugin/client/ui") {
        return {
          Icon: hostComponent("Icon"),
          ScrollView: hostComponent("HostScrollView"),
          ProviderIcon: hostComponent("ProviderIcon"),
        };
      }
      return pluginRequire(id);
    },
  }, { filename: "client/v0100-ui.tsx" });

  const { PerformancePanel, SessionUsageContent } = module.exports;

  // Register a remote peer to verify usePeerRpc routing for rosterRpc with { agentId, scope: "session" }.
  const peerStore = localGlobal[Symbol.for("ms903.ccusage-stats.host-peers.v1")];
  const stopRemote = peerStore.register({
    rpc: async (contract: any, input: any) => {
      if (contract?.name === "usage.session.agents") {
        rosterCalls.push({ host: "host-remote", input });
        return rosterResponse;
      }
      return {};
    },
    paseo: { hosts: { list: async () => ({ self: { serverId: "host-remote", label: "Remote Box" } }) } },
  });
  await new Promise(resolve => setTimeout(resolve, 0));

  function flattenStyle(style: any): Record<string, any> {
    if (!style) return {};
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
    return typeof style === "object" ? style : {};
  }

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
    return [{
      type: el.type,
      props: el.props,
      children: expand(childrenProp, `${path}.${String(el.type)}`),
    }];
  }

  try {
    // ── 1. Roster: single-layer session tree, no "Active on this daemon" tab, inset borderWidth === 0 ──
    activeLocale = "zh-CN";
    rosterResponse = {
      partial: false,
      members: [
        {
          id: "root-1",
          parent: null,
          title: "Main Lead Session",
          phase: "generating",
          provider: "antigravity",
          model: "gemini-4-neon",
          mode: "Fast",
          effort: "xhigh",
          thinking: { value: 48.2, weight: 1000, samples: 1, basis: "requests" },
        },
        {
          id: "child-a",
          parent: "root-1",
          title: "Stage 2 Worker",
          phase: "tool",
          provider: "codex",
          model: "gpt-6.2-sol",
          mode: null,
          effort: "high",
          thinking: null,
        },
        {
          id: "grand-1",
          parent: "child-a",
          title: "Deep Helper",
          phase: "idle",
          provider: "codex",
          model: "gpt-6.2-astra",
          mode: null,
          effort: null,
          thinking: null,
        },
        {
          id: "child-b",
          parent: "root-1",
          title: "Finished Validator",
          phase: "archived",
          provider: "antigravity",
          model: "gemini-4-hydrogen",
          mode: null,
          effort: null,
          thinking: null,
        },
      ],
    };

    const renderRosterPanel = (mountKey: string, surface: "inset" | "raised" = "inset") =>
      expand(
        jsx(PerformancePanel, {
          theme: DARK_THEME,
          hostId: "host-remote",
          currentHost: { id: "host-local", label: "Local" },
          agentId: "root-1",
          target: { agentId: "root-1" },
          active: true,
          provider: "antigravity",
          dense: surface === "inset",
          surface,
        }),
        mountKey,
      )[0]!;

    let tree = renderRosterPanel("roster-tree");
    const rosterTab = findAll(tree, n => n.props.testID === "usage-agent-roster")[0]!;
    assert.ok(rosterTab, "expected top-level usage-agent-roster tab");
    rosterCalls.length = 0;
    pendingRosterQueries.length = 0;
    rosterTab.props.onPress();
    tree = renderRosterPanel("roster-tree");
    for (const run of pendingRosterQueries) await run();

    // Verify remote peer RPC received { agentId: "root-1", scope: "session" } and no hostActive switcher exists.
    assert.equal(rosterCalls.length, 1);
    assert.equal(rosterCalls[0]!.host, "host-remote");
    assert.deepEqual(JSON.parse(JSON.stringify(rosterCalls[0]!.input)), { agentId: "root-1", scope: "session" });
    assert.equal(findAll(tree, n => n.props.accessibilityRole === "tablist").length, 1, "only top-level section tablist must render");
    assert.doesNotMatch(textContent(tree), /本机正在工作|Active on this daemon|主 AGENT|主 Agent/);

    // Primary card: borderWidth === 0, no left 3px border stripe, displays title + metadata.
    const primaryCard = findAll(tree, n => n.props.testID === "usage-roster-primary")[0]!;
    assert.ok(primaryCard);
    const primaryStyle = flattenStyle(primaryCard.props.style);
    assert.equal(primaryStyle.borderWidth, 0);
    assert.equal(primaryStyle.borderLeftWidth, undefined);
    assert.match(textContent(primaryCard), /Main Lead Session/);
    assert.match(textContent(primaryCard), /gemini-4-neon · Fast · xhigh/);

    // Single aggregated subagent list: header shows counts, list has borderWidth === 0, direct child has zero marginLeft, grandchild has ↳ L2.
    const subHeader = findAll(tree, n => n.props.testID === "usage-roster-subagents-header")[0]!;
    assert.match(textContent(subHeader), /子代理/);
    assert.match(textContent(subHeader), /1 活跃 · 共 3 · 1 已归档/);

    const subList = findAll(tree, n => n.props.testID === "usage-roster-subagents-list")[0]!;
    const subListStyle = flattenStyle(subList.props.style);
    assert.equal(subListStyle.borderWidth, 0);
    assert.equal(subListStyle.borderLeftWidth, undefined);

    const childA = findAll(subList, n => n.props.testID === "usage-roster-child-child-a")[0]!;
    const grand1 = findAll(subList, n => n.props.testID === "usage-roster-child-grand-1")[0]!;
    const childB = findAll(subList, n => n.props.testID === "usage-roster-child-child-b")[0]!;
    assert.equal(flattenStyle(childA.props.style).marginLeft, undefined);
    assert.equal(flattenStyle(childA.props.style).borderTopWidth, 0);
    assert.equal(flattenStyle(grand1.props.style).marginLeft, undefined);
    assert.equal(flattenStyle(grand1.props.style).borderTopWidth, 1);
    assert.match(textContent(grand1), /↳L2Deep Helper/);
    assert.match(textContent(childB), /已归档/);

    // Zero-subagent state: compact subtle hint line, no bulky EmptyState.
    rosterResponse = { partial: false, members: [rosterResponse.members[0]] };
    tree = renderRosterPanel("roster-tree");
    const noSub = findAll(tree, n => n.props.testID === "usage-roster-no-subagents")[0]!;
    assert.ok(noSub, "expected subtle no-subagents line when primary has no children");
    assert.match(textContent(noSub), /当前会话暂无子代理/);
    assert.equal(findAll(tree, n => n.props.testID === "usage-roster-subagents-list").length, 0);

    // Empty roster renders EmptyState only when even the primary session is absent.
    rosterResponse = { partial: false, members: [] };
    tree = renderRosterPanel("roster-tree");
    assert.match(textContent(tree), /当前会话暂无 Agent/);
    assert.equal(findAll(tree, n => n.props.testID === "usage-roster-primary").length, 0);

    // ── 2. Diagnostics: fixed 6-card grid, zero bare "—", stepFirst merged into note, English placeholder unsplit, 14d baseline retained ──
    const now = Date.parse("2026-12-18T12:00:00Z");
    const pt = (value: number, basis: string, samples = 1, approximate?: boolean) => ({
      value, weight: 1, samples, basis, ...(approximate ? { approximate: true } : {}),
    });

    diagnosticsResponse = {
      turn: {
        id: "turn-1",
        at: now,
        model: "gemini-4-neon",
        values: {
          first: pt(420, "provider"),
          stepFirst: pt(300, "provider", 3),
          output: pt(64.5, "decode"),
          cache: pt(0.82, "reportedCache"),
        },
        missing: {
          thinking: "no-thinking",
          toolTime: "no-tools",
          // success intentionally omitted to verify cross-metric no-tools inference
        },
      },
      baseline: {
        first: pt(500, "provider", 12),
        output: pt(50, "whole-turn", 9), // different basis from decode -> footer shown, NO delta badge!
        thinking: pt(38.4, "requests", 7), // current missing ("no-thinking") -> 14d avg STILL shown!
        toolTime: pt(1800, "observed", 5, true), // current missing ("no-tools") -> 14d avg STILL shown with ≈!
        cache: pt(0.75, "reportedCache", 10),
      },
      backfilling: false,
    };
    agyResponse = null;

    const renderDiag = (mountKey: string, opts: { active?: boolean; provider?: string } = {}) => {
      let node = expand(
        jsx(PerformancePanel, {
          theme: DARK_THEME,
          hostId: "host-local",
          currentHost: { id: "host-local", label: "Local" },
          agentId: "root-1",
          target: { agentId: "root-1" },
          active: opts.active ?? false,
          provider: opts.provider ?? "codex",
          dense: true,
          surface: "inset",
        }),
        mountKey,
      )[0]!;
      if (!findAll(node, n => n.props.testID === "usage-diagnostics-grid").length) {
        const diagTab = findAll(node, n => n.props.testID === "usage-performance")[0]!;
        diagTab.props.onPress();
        node = expand(
          jsx(PerformancePanel, {
            theme: DARK_THEME,
            hostId: "host-local",
            currentHost: { id: "host-local", label: "Local" },
            agentId: "root-1",
            target: { agentId: "root-1" },
            active: opts.active ?? false,
            provider: opts.provider ?? "codex",
            dense: true,
            surface: "inset",
          }),
          mountKey,
        )[0]!;
      }
      return node;
    };

    // English check: verifies placeholder strings like "No tools used" & "No thinking" do NOT split on spaces!
    activeLocale = "en";
    let diagTree = renderDiag("diag-en");
    const gridEn = findAll(diagTree, n => n.props.testID === "usage-diagnostics-grid")[0]!;
    const cardsEn = findAll(gridEn, n => typeof n.props.testID === "string" && n.props.testID.startsWith("usage-metric-") && !n.props.testID.startsWith("usage-metric-value-"));
    assert.equal(cardsEn.length, 6, "diagnostics must strictly render 6 cards even when stepFirst is present");
    assert.deepEqual(
      cardsEn.map(c => c.props.testID),
      ["usage-metric-first", "usage-metric-output", "usage-metric-thinking", "usage-metric-toolTime", "usage-metric-success", "usage-metric-cache"],
    );
    assert.ok(!textContent(gridEn).includes("—"), "diagnostics 6-card grid must never render bare em-dash");

    // Inset borderless check on all 6 diagnostic cards.
    for (const card of cardsEn) {
      assert.equal(flattenStyle(card.props.style).borderWidth, 0, `${card.props.testID} must be borderless under inset surface`);
    }

    // stepFirst merged as note inside first card.
    const firstCard = findAll(gridEn, n => n.props.testID === "usage-metric-first")[0]!;
    assert.match(textContent(firstCard), /Step avg 300 ms/);
    assert.match(textContent(firstCard), /−16%/, "same-basis first metric must render delta badge");

    // Different-basis output metric keeps 14d avg footer but omits delta badge.
    const outputCard = findAll(gridEn, n => n.props.testID === "usage-metric-output")[0]!;
    assert.match(textContent(outputCard), /14d avg 50 tokens\/s · 9 samples/);
    assert.doesNotMatch(textContent(outputCard), /[+−]\d+%/, "mismatched basis must not render delta badge");

    // Placeholder cards render full phrase in single unsplit Text node AND keep 14d avg footer when baseline exists.
    const thinkingVal = findAll(gridEn, n => n.props.testID === "usage-metric-value-thinking")[0]!;
    assert.equal(textContent(thinkingVal), "No thinking");
    assert.equal(thinkingVal.children.length, 1, "placeholder value must not split on spaces into nested Text");
    assert.equal(thinkingVal.children[0]!.type, "#text");
    assert.equal(flattenStyle(thinkingVal.props.style).fontSize, 13);
    assert.equal(flattenStyle(thinkingVal.props.style).fontWeight, "500");
    assert.match(textContent(findAll(gridEn, n => n.props.testID === "usage-metric-thinking")[0]!), /14d avg 38\.4 tokens\/s · 7 samples/);

    const toolVal = findAll(gridEn, n => n.props.testID === "usage-metric-value-toolTime")[0]!;
    assert.equal(textContent(toolVal), "No tools used");
    assert.equal(toolVal.children.length, 1, "English multi-word placeholder must stay unsplit");
    assert.match(textContent(findAll(gridEn, n => n.props.testID === "usage-metric-toolTime")[0]!), /14d avg ≈1\.8 s · 5 samples/);

    const successVal = findAll(gridEn, n => n.props.testID === "usage-metric-value-success")[0]!;
    assert.equal(textContent(successVal), "No tools used");
    assert.match(textContent(findAll(gridEn, n => n.props.testID === "usage-metric-success")[0]!), /No 14d baseline yet/);

    // At least one metric has baseline -> bottom noComparison Notice must NOT appear.
    assert.equal(findAll(diagTree, n => n.props.testID === "usage-diagnostics-no-comparison").length, 0);

    // Chinese check + approximate toolTime + unreported + noComparison banner gating.
    activeLocale = "zh-CN";
    diagnosticsResponse = {
      turn: {
        id: "turn-2",
        at: now,
        model: "gpt-6.2-sol",
        values: {
          first: pt(400, "provider"),
          stepFirst: pt(1200, "provider", 2),
          toolTime: pt(2400, "observed", 1, true),
        },
        missing: { thinking: "no-thinking", output: "unreported" },
      },
      baseline: {},
      backfilling: false,
    };
    let diagZh = renderDiag("diag-zh");
    assert.match(textContent(findAll(diagZh, n => n.props.testID === "usage-metric-first")[0]!), /步均 1\.2 秒/);
    assert.equal(textContent(findAll(diagZh, n => n.props.testID === "usage-metric-value-toolTime")[0]!), "≈2.4 秒");
    assert.equal(textContent(findAll(diagZh, n => n.props.testID === "usage-metric-value-thinking")[0]!), "本回合无思考");
    assert.equal(textContent(findAll(diagZh, n => n.props.testID === "usage-metric-value-output")[0]!), "未上报");
    assert.match(textContent(findAll(diagZh, n => n.props.testID === "usage-metric-cache")[0]!), /近 14 天暂无同模型样本/);
    assert.equal(findAll(diagZh, n => n.props.testID === "usage-diagnostics-no-comparison").length, 1);

    // While backfilling, noComparison banner must NOT appear.
    diagnosticsResponse = { ...diagnosticsResponse, backfilling: true };
    diagZh = renderDiag("diag-zh");
    assert.equal(findAll(diagZh, n => n.props.testID === "usage-diagnostics-no-comparison").length, 0);
    assert.equal(findAll(diagZh, n => n.props.testID === "usage-diagnostics-backfilling").length, 1);

    // Active turn with no completed sample renders 6 cards with "测量中…" and no idle noTurn banner.
    diagnosticsResponse = { turn: null, baseline: {}, backfilling: false };
    const diagActive = renderDiag("diag-active", { active: true });
    assert.equal(textContent(findAll(diagActive, n => n.props.testID === "usage-metric-value-first")[0]!), "测量中…");
    assert.equal(textContent(findAll(diagActive, n => n.props.testID === "usage-metric-value-cache")[0]!), "测量中…");
    assert.equal(findAll(diagActive, n => n.props.testID === "usage-diagnostics-no-turn").length, 0);

    // Idle session with no completed sample still renders the fixed 6-card grid in both zh-CN and en,
    // with unsplit placeholder values, zero bare "—", borderless inset cards, and a single noTurn Notice.
    const expectedMetricIds = [
      "usage-metric-first",
      "usage-metric-output",
      "usage-metric-thinking",
      "usage-metric-toolTime",
      "usage-metric-success",
      "usage-metric-cache",
    ];
    for (const cfg of [
      {
        locale: "zh-CN",
        mountKey: "diag-idle-zh",
        placeholder: "暂无测量",
        footer: /近 14 天暂无同模型样本/,
        noTurn: /暂无已完成的回合测量。/,
      },
      {
        locale: "en",
        mountKey: "diag-idle-en",
        placeholder: "No sample yet",
        footer: /No 14d baseline yet/,
        noTurn: /No completed measurement yet\./,
      },
    ]) {
      activeLocale = cfg.locale;
      diagnosticsResponse = { turn: null, baseline: {}, backfilling: false };
      agyResponse = null;
      const idleTree = renderDiag(cfg.mountKey, { active: false });
      const idleGrid = findAll(idleTree, n => n.props.testID === "usage-diagnostics-grid")[0]!;
      assert.ok(idleGrid, `expected fixed diagnostics grid when idle (${cfg.locale})`);
      const idleCards = findAll(
        idleGrid,
        n => typeof n.props.testID === "string" && n.props.testID.startsWith("usage-metric-") && !n.props.testID.startsWith("usage-metric-value-"),
      );
      assert.equal(idleCards.length, 6, `idle diagnostics must render all 6 KpiCards (${cfg.locale})`);
      assert.deepEqual(idleCards.map(c => c.props.testID), expectedMetricIds);
      assert.ok(!textContent(idleGrid).includes("—"), `idle diagnostics grid must never render bare em-dash (${cfg.locale})`);

      for (const card of idleCards) {
        assert.equal(flattenStyle(card.props.style).borderWidth, 0, `${card.props.testID} must be borderless under inset surface (${cfg.locale})`);
        assert.match(textContent(card), cfg.footer);
        const metricKey = String(card.props.testID).replace("usage-metric-", "");
        const valNode = findAll(card, n => n.props.testID === `usage-metric-value-${metricKey}`)[0]!;
        assert.equal(textContent(valNode), cfg.placeholder);
        assert.equal(valNode.children.length, 1, `placeholder value must stay unsplit in a single Text node (${cfg.locale})`);
        assert.equal(valNode.children[0]!.type, "#text");
        assert.equal(flattenStyle(valNode.props.style).fontSize, 13);
        assert.equal(flattenStyle(valNode.props.style).fontWeight, "500");
      }

      const noTurnNotices = findAll(idleTree, n => n.props.testID === "usage-diagnostics-no-turn");
      assert.equal(noTurnNotices.length, 1, `expected single noTurn Notice below idle 6-card grid (${cfg.locale})`);
      assert.match(textContent(noTurnNotices[0]!), cfg.noTurn);
      const noTurnIcon = findAll(noTurnNotices[0]!, n => n.type === "Icon")[0];
      assert.equal(noTurnIcon?.props.name, "Info");
      assert.equal(findAll(idleTree, n => n.props.testID === "usage-diagnostics-no-comparison").length, 0, `noComparison must not stack with noTurn (${cfg.locale})`);
      assert.equal(findAll(idleTree, n => n.props.testID === "usage-diagnostics-backfilling").length, 0);
    }

    // Idle session with 14d baseline retains per-metric 14d avg footer while keeping placeholder values.
    activeLocale = "zh-CN";
    diagnosticsResponse = {
      turn: null,
      baseline: { first: pt(450, "provider", 6) },
      backfilling: false,
    };
    const diagIdleWithBaseline = renderDiag("diag-idle-baseline", { active: false });
    assert.equal(textContent(findAll(diagIdleWithBaseline, n => n.props.testID === "usage-metric-value-first")[0]!), "暂无测量");
    assert.match(textContent(findAll(diagIdleWithBaseline, n => n.props.testID === "usage-metric-first")[0]!), /14 天均值 450 毫秒 · 6 个样本/);
    assert.match(textContent(findAll(diagIdleWithBaseline, n => n.props.testID === "usage-metric-cache")[0]!), /近 14 天暂无同模型样本/);
    assert.equal(findAll(diagIdleWithBaseline, n => n.props.testID === "usage-diagnostics-no-turn").length, 1);
    assert.equal(findAll(diagIdleWithBaseline, n => n.props.testID === "usage-diagnostics-no-comparison").length, 0);

    // Legacy v0.9.0 remote peer fallback in Paseo turn view merges same-model AGY cache/thinking + baselines;
    // switching to AGY requests view shows 6 cards with "仅回合视图统计" for toolTime & success.
    diagnosticsResponse = {
      turn: {
        id: "legacy-turn",
        at: now,
        model: "gemini-4-neon",
        values: { first: pt(320, "provider"), output: pt(58, "decode") },
      },
      baseline: { first: pt(350, "provider", 4) },
      backfilling: false,
    };
    agyResponse = {
      model: "gemini-4-neon",
      at: now,
      mode: "Fast",
      requests: 3,
      values: {
        first: pt(300, "requests"),
        output: pt(60, "decode"),
        thinking: pt(44, "requests"),
        cache: pt(0.91, "countedCache"),
      },
      baseline: {
        thinking: pt(40, "requests", 6),
        cache: pt(0.85, "countedCache", 8),
      },
    };
    const diagAgy = renderDiag("diag-agy", { provider: "antigravity" });
    assert.match(textContent(findAll(diagAgy, n => n.props.testID === "usage-metric-thinking")[0]!), /44 token\/秒/);
    assert.match(textContent(findAll(diagAgy, n => n.props.testID === "usage-metric-thinking")[0]!), /14 天均值 40 token\/秒 · 6 个样本/);
    assert.match(textContent(findAll(diagAgy, n => n.props.testID === "usage-metric-cache")[0]!), /91%/);
    assert.match(textContent(findAll(diagAgy, n => n.props.testID === "usage-metric-cache")[0]!), /14 天均值 85% · 8 个样本/);

    // Explicit v0.10.0 missing verdict ("no-thinking") must not be clobbered by AGY fallback values, while 14d baseline remains visible.
    diagnosticsResponse = {
      turn: {
        id: "v0100-no-thinking",
        at: now,
        model: "gemini-4-neon",
        values: { first: pt(320, "provider") },
        missing: { thinking: "no-thinking", cache: "unreported" },
      },
      baseline: {},
      backfilling: false,
    };
    const diagNoClobber = renderDiag("diag-agy-noclover", { provider: "antigravity" });
    assert.equal(textContent(findAll(diagNoClobber, n => n.props.testID === "usage-metric-value-thinking")[0]!), "本回合无思考");
    assert.match(textContent(findAll(diagNoClobber, n => n.props.testID === "usage-metric-thinking")[0]!), /14 天均值 40 token\/秒 · 6 个样本/);

    // Different-model AGY payload must not merge into turn values or baselines.
    diagnosticsResponse = {
      turn: {
        id: "other-model-turn",
        at: now,
        model: "gemini-4-hydrogen",
        values: { first: pt(200, "provider") },
      },
      baseline: {},
      backfilling: false,
    };
    const diagOtherModel = renderDiag("diag-agy-other-model", { provider: "antigravity" });
    assert.equal(textContent(findAll(diagOtherModel, n => n.props.testID === "usage-metric-value-thinking")[0]!), "未上报");
    assert.match(textContent(findAll(diagOtherModel, n => n.props.testID === "usage-metric-thinking")[0]!), /近 14 天暂无同模型样本/);

    // Restore matching turn for AGY requests sub-tab toggle test.
    diagnosticsResponse = {
      turn: {
        id: "legacy-turn",
        at: now,
        model: "gemini-4-neon",
        values: { first: pt(320, "provider"), output: pt(58, "decode") },
      },
      baseline: { first: pt(350, "provider", 4) },
      backfilling: false,
    };
    // Switch to "AGY 请求" sub-tab -> toolTime & success show "仅回合视图统计" (still 6 cards).
    const agyTab = findAll(diagAgy, n => n.props.accessibilityRole === "tab" && textContent(n) === "AGY 请求")[0]!;
    agyTab.props.onPress();
    const diagAgyReq = renderDiag("diag-agy", { provider: "antigravity" });
    assert.equal(textContent(findAll(diagAgyReq, n => n.props.testID === "usage-metric-value-toolTime")[0]!), "仅回合视图统计");
    assert.equal(textContent(findAll(diagAgyReq, n => n.props.testID === "usage-metric-value-success")[0]!), "仅回合视图统计");

    // ── 3. SessionUsageContent: PopoverShell fixes header & footer outside HostScrollView, inset cards borderless ──
    sessionUsageResponse = {
      match: {
        status: "matched",
        agentId: "root-1",
        providerSessionId: "sess-agy-1",
        session: {
          id: "sess-agy-1",
          agent: "antigravity",
          lastActivity: "2026-12-18T12:00:00Z",
          usage: { inputTokens: 1000, outputTokens: 500, cacheCreationTokens: 0, cacheReadTokens: 4000, totalTokens: 5500, cost: 0.02 },
          models: [],
        },
      },
      checkedAt: now,
    };
    const popTree = expand(
      jsx(SessionUsageContent, {
        theme: DARK_THEME,
        host: { id: "host-local", label: "Local" },
        layout: { compact: false, platform: "web" },
        context: "agent",
        agentId: "root-1",
        close: () => {},
        onUpdate: () => {},
        onOpenRecords: () => {},
        requestProvider: "antigravity",
      }),
      "session-popover",
    )[0]!;

    assert.equal(popTree.props.testID, "session-usage-popover");
    const scrollNode = findAll(popTree, n => n.type === "HostScrollView")[0]!;
    assert.ok(scrollNode, "PopoverShell must wrap body in HostScrollView");
    // Header ("session-usage-header") and footer ("session-open-records") must live OUTSIDE HostScrollView so scrolling never clips them!
    assert.equal(findAll(popTree, n => n.props.testID === "session-usage-header").length, 1);
    assert.equal(findAll(scrollNode, n => n.props.testID === "session-usage-header").length, 0, "header must stay pinned outside ScrollView");
    assert.equal(findAll(popTree, n => n.props.testID === "session-open-records").length, 1);
    assert.equal(findAll(scrollNode, n => n.props.testID === "session-open-records").length, 0, "footer must stay pinned outside ScrollView");
    // Overview KPI cards inside popover must have borderWidth === 0.
    const overviewFirstCard = findAll(scrollNode, n => n.props.testID === "usage-first-token")[0]!;
    assert.equal(flattenStyle(overviewFirstCard.props.style).borderWidth, 0);
  } finally {
    stopRemote();
  }
});

test("PopoverShell bounds viewport height and preserves scroll/header/footer invariants across desktop web, mobile sheets, and stripped RN mocks", async () => {
  const result = await build({
    stdin: {
      contents: [
        'export { POPOVER, PopoverShell, resolvePopoverMaxHeight } from "./ui-kit";',
        'export { SessionUsageContent } from "./session";',
        'export { UsagePopover } from "./sidebar";',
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

  const code = result.outputFiles[0]!.text;

  function flattenStyle(style: any): Record<string, any> {
    if (!style) return {};
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
    return typeof style === "object" ? style : {};
  }

  function createEnv(options: {
    os: "web" | "android" | "ios";
    windowApi: "hook" | "dimensions" | "none";
    windowSize?: { width: number; height: number };
  }) {
    const hookStores = new Map<string, any[]>();
    let activePath = "";
    let hookIndex = 0;
    let currentSize = options.windowSize ?? { width: 390, height: 844 };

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

    const rnMock: Record<string, any> = {
      ActivityIndicator: hostComponent("ActivityIndicator"),
      Platform: { OS: options.os },
      Pressable: hostComponent("Pressable"),
      ScrollView: hostComponent("ScrollView"),
      Text: hostComponent("Text"),
      View: hostComponent("View"),
    };
    if (options.windowApi === "hook") {
      rnMock.useWindowDimensions = () => currentSize;
      rnMock.Dimensions = { get: () => currentSize };
    } else if (options.windowApi === "dimensions") {
      rnMock.Dimensions = { get: () => currentSize };
    }

    const sampleUsage = {
      inputTokens: 326000,
      outputTokens: 28900,
      cacheCreationTokens: 0,
      cacheReadTokens: 3290000,
      totalTokens: 3644900,
      cost: 2.54,
    };
    const sampleReport = {
      today: "2026-12-22",
      timezone: "UTC",
      generatedAt: Date.parse("2026-12-22T15:29:00Z"),
      usageRefreshedAt: Date.parse("2026-12-22T15:29:00Z"),
      agents: ["antigravity"],
      daily: [{ period: "2026-12-22", usage: sampleUsage, agents: [{ agent: "antigravity", usage: sampleUsage, models: [] }] }],
      weekly: [],
      monthly: [],
      recentSessions: [],
      refreshError: null,
    };
    const sampleSessionUsage = {
      match: {
        status: "matched",
        agentId: "agent-mobile-1",
        providerSessionId: "sess-mobile-1",
        session: {
          id: "sess-mobile-1",
          agent: "antigravity",
          lastActivity: "2026-12-22T15:29:00Z",
          usage: sampleUsage,
          models: [{ model: "gemini-4-neon", usage: sampleUsage }],
        },
      },
      context: { used: 327000, limit: 1050000 },
      checkedAt: Date.parse("2026-12-22T15:29:00Z"),
    };

    const module = { exports: {} as any };
    const localGlobal = Object.create(globalThis);
    runInNewContext(code, {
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
            useQuery(opts: any) {
              const tag = String(opts.queryKey?.[0] ?? "");
              if (tag === "session-usage") return { data: sampleSessionUsage, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
              if (tag === "usage-session-speed") return { data: { turns: [], active: false }, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
              if (tag === "usage-report") return { data: sampleReport, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
              return { data: undefined, isPending: false, isFetching: false, isError: false, refetch: async () => {} };
            },
            useQueries: ({ queries }: { queries: any[] }) => queries.map(() => ({
              data: sampleReport,
              error: null,
              isError: false,
              isPending: false,
              isFetching: false,
              refetch: async () => {},
            })),
            useMutation: () => ({ mutate: () => {}, isPending: false, isError: false }),
            useIsMutating: () => 0,
            useQueryClient: () => ({ invalidateQueries: () => {}, setQueryData: () => {}, getQueryData: () => undefined }),
          };
        }
        if (id === "@getpaseo/plugin") return pluginRequire("@getpaseo/plugin");
        if (id === "@getpaseo/plugin/client") {
          return {
            useHosts: () => [{ serverId: "host-local", label: "Local", status: "online" }],
            useRpc: () => async () => ({}),
            useAgent: (_id: string, sel?: (a: any) => any) => sel ? sel({ status: "idle", provider: "antigravity" }) : null,
            useSettings: () => ({ status: "ready", values: { showSessionSpeed: true, speedWindowSeconds: 5, speedPillBasis: "live" } }),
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
    }, { filename: `client/popover-${options.os}-${options.windowApi}.tsx` });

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

    return {
      exports: module.exports,
      jsx,
      expand,
      setWindowSize(size: { width: number; height: number }) { currentSize = size; },
    };
  }

  function assertScrollFlexInvariants(scrollNode: RenderedNode, label: string) {
    assert.equal(scrollNode.type, "HostScrollView", `${label}: must use HostScrollView`);
    assert.equal(scrollNode.props.keyboardShouldPersistTaps, "handled", `${label}: must keep keyboardShouldPersistTaps="handled"`);
    assert.equal(scrollNode.props.nestedScrollEnabled, true, `${label}: must enable nestedScrollEnabled for Android sheets`);
    const style = flattenStyle(scrollNode.props.style);
    assert.equal(style.flex, undefined, `${label}: must not set bare flex: 1 (flexBasis: 0 collapses short popovers)`);
    assert.equal(style.height, undefined, `${label}: must not force fixed height (short popovers must shrink-wrap)`);
    assert.equal(style.flexGrow, 0, `${label}: must keep flexGrow: 0 so short content does not stretch into blank space`);
    assert.equal(style.flexShrink, 1, `${label}: must keep flexShrink: 1 to fit within bounded viewport`);
    assert.equal(style.flexBasis, "auto", `${label}: must keep flexBasis: "auto" so short content wraps naturally`);
    assert.equal(style.minHeight, 0, `${label}: must set minHeight: 0 so flex item can shrink and scroll`);
  }

  function assertHeaderFooterPinned(root: RenderedNode, expectedMaxHeight: number, expectedWidth: number | "100%", label: string) {
    assert.equal(root.type, "View", `${label}: header/footer shell root must be View`);
    const rootStyle = flattenStyle(root.props.style);
    assert.equal(rootStyle.maxHeight, expectedMaxHeight, `${label}: root maxHeight`);
    assert.equal(rootStyle.height, undefined, `${label}: root must not force fixed height`);
    assert.equal(rootStyle.overflow, "hidden", `${label}: root must clip overflow when header/footer present`);
    assert.equal(rootStyle.width, expectedWidth, `${label}: root width`);
    assert.equal(rootStyle.flexShrink, 1, `${label}: root flexShrink`);
    assert.equal(rootStyle.minHeight, 0, `${label}: root minHeight`);

    const headerWrapper = root.children.find(child => findAll(child, n => n.props.testID === "session-usage-header").length > 0);
    const scrollNode = root.children.find(child => child.type === "HostScrollView");
    const footerWrapper = root.children.find(child => findAll(child, n => n.props.testID === "session-open-records").length > 0);
    assert.ok(headerWrapper, `${label}: header wrapper must be direct child outside HostScrollView`);
    assert.ok(scrollNode, `${label}: body HostScrollView must be direct child`);
    assert.ok(footerWrapper, `${label}: footer wrapper must be direct child outside HostScrollView`);
    assert.equal(flattenStyle(headerWrapper.props.style).flexShrink, 0, `${label}: header wrapper must stay pinned (flexShrink: 0)`);
    assert.equal(flattenStyle(footerWrapper.props.style).flexShrink, 0, `${label}: footer wrapper must stay pinned (flexShrink: 0)`);
    assert.equal(findAll(scrollNode, n => n.props.testID === "session-usage-header").length, 0);
    assert.equal(findAll(scrollNode, n => n.props.testID === "session-open-records").length, 0);
    assertScrollFlexInvariants(scrollNode, `${label} body`);
  }

  // 1. Desktop web (compact: false, platform: "web"): exact 440px cap, short-wrap & pinned header/footer invariants.
  const desktop = createEnv({ os: "web", windowApi: "hook", windowSize: { width: 1440, height: 900 } });
  const { POPOVER, PopoverShell, resolvePopoverMaxHeight } = desktop.exports;

  assert.equal(resolvePopoverMaxHeight({ compact: false, platform: "web", windowHeight: 900 }), 440);
  assert.equal(resolvePopoverMaxHeight({ compact: false, platform: "web", windowHeight: null }), 440);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 857 }), 541);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "ios", windowHeight: 667 }), 389);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 390 }), 214);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 200 }), 120);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: null }), POPOVER.compactFallbackMaxHeight);
  assert.equal(resolvePopoverMaxHeight({ compact: false, platform: "ios", windowHeight: 900 }), 440);
  assert.equal(resolvePopoverMaxHeight({ compact: false, platform: "android", windowHeight: 390 }), 214);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 857, maxHeight: 320 }), 320);

  const desktopSession = desktop.expand(
    desktop.jsx(desktop.exports.SessionUsageContent, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: false, platform: "web" },
      context: "agent",
      agentId: "agent-mobile-1",
      close: () => {},
      onUpdate: () => {},
      onOpenRecords: () => {},
      requestProvider: "antigravity",
    }),
    "desktop-session",
  )[0]!;
  assertHeaderFooterPinned(desktopSession, 440, 392, "desktop SessionUsageContent");

  const desktopUsage = desktop.expand(
    desktop.jsx(desktop.exports.UsagePopover, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: false, platform: "web" },
      close: () => {},
      openScreen: () => {},
    }),
    "desktop-usage",
  )[0]!;
  assertScrollFlexInvariants(desktopUsage, "desktop UsagePopover");
  assert.equal(flattenStyle(desktopUsage.props.style).maxHeight, 440);
  assert.equal(flattenStyle(desktopUsage.props.style).width, 376);

  // Short-content single-layer PopoverShell wraps without fixed height or flexBasis: 0 collapse.
  const desktopShort = desktop.expand(
    desktop.jsx(PopoverShell, {
      theme: DARK_THEME,
      compact: false,
      testID: "short-popover",
      children: desktop.jsx("Text", { children: "1 task" }),
    }),
    "desktop-short",
  )[0]!;
  assertScrollFlexInvariants(desktopShort, "desktop short PopoverShell");
  assert.equal(flattenStyle(desktopShort.props.style).maxHeight, 440);

  // 2. Android mobile (compact: true, platform: "android", useWindowDimensions portrait 857dp -> landscape 386dp).
  const android = createEnv({ os: "android", windowApi: "hook", windowSize: { width: 386, height: 857 } });
  const androidSessionPortrait = android.expand(
    android.jsx(android.exports.SessionUsageContent, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "android" },
      context: "agent",
      agentId: "agent-mobile-1",
      close: () => {},
      onUpdate: () => {},
      onOpenRecords: () => {},
      requestProvider: "antigravity",
    }),
    "android-session",
  )[0]!;
  assertHeaderFooterPinned(androidSessionPortrait, 541, "100%", "android portrait SessionUsageContent");
  assert.ok(flattenStyle(androidSessionPortrait.props.style).maxHeight < 857 * 0.8);

  const androidUsagePortrait = android.expand(
    android.jsx(android.exports.UsagePopover, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "android" },
      close: () => {},
      openScreen: () => {},
    }),
    "android-usage",
  )[0]!;
  assertScrollFlexInvariants(androidUsagePortrait, "android portrait UsagePopover");
  assert.equal(flattenStyle(androidUsagePortrait.props.style).maxHeight, 541);
  assert.equal(flattenStyle(androidUsagePortrait.props.style).width, "100%");

  // Rotate Android phone to landscape (386dp tall): maxHeight dynamically shrinks below 80% sheet budget.
  android.setWindowSize({ width: 857, height: 386 });
  const androidSessionLandscape = android.expand(
    android.jsx(android.exports.SessionUsageContent, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "android" },
      context: "agent",
      agentId: "agent-mobile-1",
      close: () => {},
      onUpdate: () => {},
      onOpenRecords: () => {},
      requestProvider: "antigravity",
    }),
    "android-session",
  )[0]!;
  assertHeaderFooterPinned(androidSessionLandscape, 211, "100%", "android landscape SessionUsageContent");
  assert.ok(flattenStyle(androidSessionLandscape.props.style).maxHeight < 386 * 0.8);

  // 3. iOS mobile with Dimensions.get("window") only (no useWindowDimensions hook exported).
  const ios = createEnv({ os: "ios", windowApi: "dimensions", windowSize: { width: 375, height: 667 } });
  const iosSession = ios.expand(
    ios.jsx(ios.exports.SessionUsageContent, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "ios" },
      context: "agent",
      agentId: "agent-mobile-1",
      close: () => {},
      onUpdate: () => {},
      onOpenRecords: () => {},
      requestProvider: "antigravity",
    }),
    "ios-session",
  )[0]!;
  assertHeaderFooterPinned(iosSession, 389, "100%", "ios SE SessionUsageContent");

  const iosUsage = ios.expand(
    ios.jsx(ios.exports.UsagePopover, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "ios" },
      close: () => {},
      openScreen: () => {},
    }),
    "ios-usage",
  )[0]!;
  assertScrollFlexInvariants(iosUsage, "ios SE UsagePopover");
  assert.equal(flattenStyle(iosUsage.props.style).maxHeight, 389);

  // 4. Stripped react-native mock (no useWindowDimensions, no Dimensions): zero errors and bounded fallback.
  const stripped = createEnv({ os: "android", windowApi: "none" });
  const strippedSession = stripped.expand(
    stripped.jsx(stripped.exports.SessionUsageContent, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "android" },
      context: "agent",
      agentId: "agent-mobile-1",
      close: () => {},
      onUpdate: () => {},
      onOpenRecords: () => {},
      requestProvider: "antigravity",
    }),
    "stripped-session",
  )[0]!;
  assertHeaderFooterPinned(strippedSession, POPOVER.compactFallbackMaxHeight, "100%", "stripped RN mock SessionUsageContent");

  const strippedUsage = stripped.expand(
    stripped.jsx(stripped.exports.UsagePopover, {
      theme: DARK_THEME,
      host: { id: "host-local", label: "Local" },
      layout: { compact: true, platform: "android" },
      close: () => {},
      openScreen: () => {},
    }),
    "stripped-usage",
  )[0]!;
  assertScrollFlexInvariants(strippedUsage, "stripped RN mock UsagePopover");
  assert.equal(flattenStyle(strippedUsage.props.style).maxHeight, POPOVER.compactFallbackMaxHeight);

  // 5. Tiny positive windowHeight (0.5, 1, 2, 3, 40) and invalid maxHeight / windowHeight boundaries
  // must always yield a strictly positive finite maxHeight > 0 on both helper and rendered PopoverShell.
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 800 }), 496);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 386 }), 211);
  assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: 40 }), 22);
  for (const tinyHeight of [Number.MIN_VALUE, 0.5, 1, 2, 3, 40]) {
    for (const platform of ["android", "ios", "web"] as const) {
      for (const compact of [true, false]) {
        const resolved = resolvePopoverMaxHeight({ compact, platform, windowHeight: tinyHeight });
        assert.ok(
          Number.isFinite(resolved) && resolved >= 1,
          `expected finite maxHeight >= 1 for compact=${compact} platform=${platform} windowHeight=${tinyHeight}, got ${resolved}`,
        );
      }
    }
  }
  for (const tinyHeight of [0.5, 1, 2, 3]) {
    assert.equal(resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: tinyHeight }), 1);
    assert.equal(resolvePopoverMaxHeight({ compact: false, platform: "ios", windowHeight: tinyHeight }), 1);
  }
  for (const invalidWindow of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.equal(
      resolvePopoverMaxHeight({ compact: true, platform: "android", windowHeight: invalidWindow }),
      POPOVER.compactFallbackMaxHeight,
    );
    assert.equal(
      resolvePopoverMaxHeight({ compact: false, platform: "web", windowHeight: invalidWindow }),
      POPOVER.maxHeight,
    );
  }
  for (const invalidMaxHeight of [0, -50, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const mobileFallback = resolvePopoverMaxHeight({
      compact: true,
      platform: "android",
      windowHeight: 857,
      maxHeight: invalidMaxHeight,
    });
    assert.equal(mobileFallback, 541);
    const tinyFallback = resolvePopoverMaxHeight({
      compact: true,
      platform: "ios",
      windowHeight: 1,
      maxHeight: invalidMaxHeight,
    });
    assert.equal(tinyFallback, 1);
    const desktopFallback = resolvePopoverMaxHeight({
      compact: false,
      platform: "web",
      windowHeight: 900,
      maxHeight: invalidMaxHeight,
    });
    assert.equal(desktopFallback, 440);
  }

  for (const tinyHeight of [0.5, 1, 2, 3, 40]) {
    android.setWindowSize({ width: 320, height: tinyHeight });
    const tinySingle = android.expand(
      android.jsx(android.exports.PopoverShell, {
        theme: DARK_THEME,
        compact: true,
        maxHeight: -50,
        testID: `tiny-single-${tinyHeight}`,
        children: android.jsx("Text", { children: "compact" }),
      }),
      `tiny-single-${tinyHeight}`,
    )[0]!;
    const tinySingleMax = flattenStyle(tinySingle.props.style).maxHeight;
    assert.ok(Number.isFinite(tinySingleMax) && tinySingleMax > 0, `single PopoverShell maxHeight must be > 0 for h=${tinyHeight}`);

    const tinyWithChrome = android.expand(
      android.jsx(android.exports.PopoverShell, {
        theme: DARK_THEME,
        compact: true,
        maxHeight: Number.NaN,
        header: android.jsx("Text", { children: "H" }),
        footer: android.jsx("Text", { children: "F" }),
        testID: `tiny-chrome-${tinyHeight}`,
        children: android.jsx("Text", { children: "body" }),
      }),
      `tiny-chrome-${tinyHeight}`,
    )[0]!;
    const tinyChromeMax = flattenStyle(tinyWithChrome.props.style).maxHeight;
    assert.ok(Number.isFinite(tinyChromeMax) && tinyChromeMax > 0, `header/footer PopoverShell maxHeight must be > 0 for h=${tinyHeight}`);

    const tinyNativeNonCompact = android.expand(
      android.jsx(android.exports.PopoverShell, {
        theme: DARK_THEME,
        compact: false,
        maxHeight: 0,
        testID: `tiny-native-${tinyHeight}`,
        children: android.jsx("Text", { children: "native" }),
      }),
      `tiny-native-${tinyHeight}`,
    )[0]!;
    const tinyNativeMax = flattenStyle(tinyNativeNonCompact.props.style).maxHeight;
    assert.ok(Number.isFinite(tinyNativeMax) && tinyNativeMax > 0, `native non-compact PopoverShell maxHeight must be > 0 for h=${tinyHeight}`);
  }
});
