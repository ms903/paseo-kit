import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { betterPaseoRow, observeBetterPaseo } from "../plugins/paseo-latex-companion/client/overlay";

const katex: {
  renderToString(tex: string, options: { displayMode: boolean; throwOnError: boolean; strict: string }): string;
} = createRequire(new URL("../plugins/paseo-latex-companion/package.json", import.meta.url))("katex");

interface MockNode {
  nodeType: number;
  parentNode: MockContainer | null;
  parentElement: MockElement | null;
  ownerDocument: MockDocument;
  textContent: string;
  remove(): void;
  before(...nodes: Array<MockNode | string | null | undefined>): void;
}

interface MockText extends MockNode {
  nodeType: 3;
  data: string;
  nodeValue: string;
}

interface MockContainer extends MockNode {
  childNodes: MockNode[];
  children: MockElement[];
  firstChild: MockNode | null;
  lastChild: MockNode | null;
  firstElementChild: MockElement | null;
  appendChild<T extends MockNode>(child: T): T;
  insertBefore<T extends MockNode>(child: T, ref: MockNode | null): T;
  removeChild<T extends MockNode>(child: T): T;
  append(...items: Array<MockNode | string | null | undefined>): void;
  prepend(...items: Array<MockNode | string | null | undefined>): void;
  querySelectorAll(selector: string): MockElement[];
  querySelector(selector: string): MockElement | null;
  contains(other: MockNode | null): boolean;
}

interface MockElement extends MockContainer {
  nodeType: 1;
  tagName: string;
  style: Record<string, string>;
  dataset: Record<string, string | undefined>;
  className: string;
  title: string;
  isConnected: boolean;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  matches(selector: string): boolean;
  closest(selector: string): MockElement | null;
  [key: string]: unknown;
}

interface MockMutationRecord {
  type: "childList" | "characterData" | "attributes";
  target: MockNode;
  addedNodes: MockNode[];
  removedNodes?: MockNode[];
  attributeName?: string | null;
}

interface MockDocument {
  documentElement: MockElement;
  head: MockElement;
  body: MockElement;
  createElement(tag: string): MockElement;
  createTextNode(data?: string): MockText;
  createDocumentFragment(): MockContainer;
  createTreeWalker(root: MockNode, whatToShow: number): { nextNode(): MockNode | null };
  defaultView: {
    MutationObserver: new (cb: (records: MockMutationRecord[]) => void) => {
      observe(target: MockNode, opts?: unknown): void;
      disconnect(): void;
    };
    requestAnimationFrame(cb: () => void): number;
    cancelAnimationFrame(id: number): void;
    setTimeout(cb: () => void, ms?: number): number;
    clearTimeout(id: number): void;
  };
  emitMutation(records: MockMutationRecord[]): void;
  flushFrames(): void;
  flushTimers(): void;
  activeTimers(): number;
}

function createMockDocument(): MockDocument {
  const toAttr = (prop: string) => "data-" + prop.replace(/[A-Z]/g, m => "-" + m.toLowerCase());
  const matchesSingle = (el: MockElement, sel: string): boolean => {
    const part = sel.trim();
    if (!part) return false;
    if (part.startsWith(".")) {
      const cls = el.getAttribute("class") ?? "";
      return cls.split(/\s+/).includes(part.slice(1));
    }
    if (part.startsWith("[") && part.endsWith("]")) {
      const inner = part.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq < 0) return el.hasAttribute(inner);
      const name = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
      return el.getAttribute(name) === val;
    }
    return el.tagName.toLowerCase() === part.toLowerCase();
  };
  const detach = (child: MockNode) => {
    if (!child.parentNode) return;
    const list = child.parentNode.childNodes;
    const idx = list.indexOf(child);
    if (idx >= 0) list.splice(idx, 1);
    child.parentNode = null;
    child.parentElement = null;
  };

  const insertBeforeImpl = (parent: MockContainer, ref: MockNode | null, items: Array<MockNode | string | null | undefined>) => {
    const idx = ref ? parent.childNodes.indexOf(ref) : parent.childNodes.length;
    const at = idx < 0 ? parent.childNodes.length : idx;
    const inserted: MockNode[] = [];
    for (const item of items) {
      if (item == null) continue;
      const child = typeof item === "string" ? doc.createTextNode(item) : item;
      if (child.nodeType === 11) {
        const frag = child as MockContainer;
        for (const nested of [...frag.childNodes]) {
          detach(nested);
          nested.parentNode = parent;
          nested.parentElement = parent.nodeType === 1 ? (parent as MockElement) : null;
          inserted.push(nested);
        }
      } else {
        detach(child);
        child.parentNode = parent;
        child.parentElement = parent.nodeType === 1 ? (parent as MockElement) : null;
        inserted.push(child);
      }
    }
    parent.childNodes.splice(at, 0, ...inserted);
  };

  const createTextNode = (data = ""): MockText => {
    const text: MockText = {
      nodeType: 3,
      data: String(data),
      parentNode: null,
      parentElement: null,
      ownerDocument: null as unknown as MockDocument,
      get nodeValue() { return this.data; },
      set nodeValue(v: string) { this.data = String(v ?? ""); },
      get textContent() { return this.data; },
      set textContent(v: string) { this.data = String(v ?? ""); },
      remove() { detach(this); },
      before(...nodes) {
        if (!this.parentNode) return;
        insertBeforeImpl(this.parentNode, this, nodes);
      },
    };
    text.ownerDocument = doc;
    return text;
  };

  const addContainerMethods = <T extends Record<string, unknown>>(raw: T): T & MockContainer => {
    const node = raw as T & MockContainer;
    node.childNodes = [];
    Object.defineProperty(node, "children", {
      get: () => node.childNodes.filter((c): c is MockElement => c.nodeType === 1),
    });
    Object.defineProperty(node, "firstChild", { get: () => node.childNodes[0] ?? null });
    Object.defineProperty(node, "lastChild", { get: () => node.childNodes[node.childNodes.length - 1] ?? null });
    Object.defineProperty(node, "firstElementChild", {
      get: () => node.childNodes.find((c): c is MockElement => c.nodeType === 1) ?? null,
    });
    Object.defineProperty(node, "textContent", {
      get: () => node.childNodes.map(c => c.textContent).join(""),
      set: (value: string) => {
        for (const c of [...node.childNodes]) detach(c);
        if (value !== "" && value != null) node.appendChild(doc.createTextNode(String(value)));
      },
    });
    node.appendChild = <C extends MockNode>(child: C): C => {
      insertBeforeImpl(node, null, [child]);
      return child;
    };
    node.insertBefore = <C extends MockNode>(child: C, ref: MockNode | null): C => {
      insertBeforeImpl(node, ref, [child]);
      return child;
    };
    node.removeChild = <C extends MockNode>(child: C): C => {
      detach(child);
      return child;
    };
    node.append = (...items) => insertBeforeImpl(node, null, items);
    node.prepend = (...items) => insertBeforeImpl(node, node.childNodes[0] ?? null, items);
    node.querySelectorAll = (selector: string): MockElement[] => {
      const out: MockElement[] = [];
      const walk = (parent: MockContainer) => {
        for (const child of parent.childNodes) {
          if (child.nodeType !== 1) continue;
          const el = child as MockElement;
          if (el.matches(selector)) out.push(el);
          walk(el);
        }
      };
      walk(node);
      return out;
    };
    node.querySelector = (selector: string) => node.querySelectorAll(selector)[0] ?? null;
    node.contains = (other: MockNode | null) => {
      for (let cur = other; cur; cur = cur.parentNode) if (cur === node) return true;
      return false;
    };
    return node;
  };

  const createElement = (tag: string): MockElement => {
    const attrs = new Map<string, string>();
    const el = addContainerMethods({
      nodeType: 1 as const,
      tagName: String(tag).toUpperCase(),
      parentNode: null as MockContainer | null,
      parentElement: null as MockElement | null,
      ownerDocument: null as unknown as MockDocument,
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string | undefined>,
      className: "",
      title: "",
      isConnected: false,
      setAttribute(name: string, value: string) { attrs.set(name, String(value)); },
      getAttribute(name: string) { return attrs.has(name) ? attrs.get(name)! : null; },
      removeAttribute(name: string) { attrs.delete(name); },
      hasAttribute(name: string) { return attrs.has(name); },
      remove() { detach(this as unknown as MockNode); },
      before(...nodes: Array<MockNode | string | null | undefined>) {
        if (!this.parentNode) return;
        insertBeforeImpl(this.parentNode, this as unknown as MockNode, nodes);
      },
      matches(selector: string) {
        return selector.split(",").some(part => matchesSingle(this as unknown as MockElement, part));
      },
      closest(selector: string) {
        for (let cur: MockElement | null = this as unknown as MockElement; cur; cur = cur.parentElement) {
          if (cur.matches(selector)) return cur;
        }
        return null;
      },
    }) as unknown as MockElement;
    el.ownerDocument = doc;
    el.dataset = new Proxy({}, {
      get: (_t, prop) => (typeof prop === "string" ? el.getAttribute(toAttr(prop)) ?? undefined : undefined),
      set: (_t, prop, value) => {
        if (typeof prop === "string") el.setAttribute(toAttr(prop), String(value));
        return true;
      },
    });
    Object.defineProperty(el, "className", {
      get: () => el.getAttribute("class") ?? "",
      set: (v: string) => el.setAttribute("class", String(v)),
    });
    Object.defineProperty(el, "title", {
      get: () => el.getAttribute("title") ?? "",
      set: (v: string) => el.setAttribute("title", String(v)),
    });
    Object.defineProperty(el, "isConnected", {
      get: () => {
        for (let cur: MockNode | null = el; cur; cur = cur.parentNode) if (cur === doc.documentElement) return true;
        return false;
      },
    });
    return el;
  };

  const createDocumentFragment = (): MockContainer => {
    const frag = addContainerMethods({
      nodeType: 11 as const,
      parentNode: null as MockContainer | null,
      parentElement: null as MockElement | null,
      ownerDocument: null as unknown as MockDocument,
      remove() {},
      before() {},
    });
    frag.ownerDocument = doc;
    return frag;
  };

  const observers = new Set<{ cb: (records: MockMutationRecord[]) => void; active: boolean }>();
  const frames = new Map<number, () => void>();
  const timers = new Map<number, () => void>();
  let nextFrameId = 1;
  let nextTimerId = 1;

  function MockMutationObserver(this: { observe(): void; disconnect(): void }, cb: (records: MockMutationRecord[]) => void) {
    const entry = { cb, active: false };
    observers.add(entry);
    this.observe = () => { entry.active = true; };
    this.disconnect = () => { entry.active = false; };
  }

  const doc: MockDocument = {
    documentElement: null as unknown as MockElement,
    head: null as unknown as MockElement,
    body: null as unknown as MockElement,
    createElement,
    createTextNode,
    createDocumentFragment,
    createTreeWalker(root, whatToShow) {
      const nodes: MockNode[] = [];
      const walk = (parent: MockNode) => {
        const container = parent as MockContainer;
        for (const child of container.childNodes ?? []) {
          if (whatToShow === 4 && child.nodeType === 3) nodes.push(child);
          if ("childNodes" in child) walk(child);
        }
      };
      walk(root);
      let cursor = 0;
      return { nextNode: () => (cursor < nodes.length ? nodes[cursor++]! : null) };
    },
    defaultView: {
      MutationObserver: MockMutationObserver as unknown as MockDocument["defaultView"]["MutationObserver"],
      requestAnimationFrame(cb) {
        const id = nextFrameId++;
        frames.set(id, cb);
        return id;
      },
      cancelAnimationFrame(id) {
        frames.delete(id);
      },
      setTimeout(cb) {
        const id = nextTimerId++;
        timers.set(id, cb);
        return id;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
    emitMutation(records) {
      for (const entry of [...observers]) {
        if (entry.active) entry.cb(records);
      }
    },
    flushFrames() {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, cb] of pending) cb();
    },
    flushTimers() {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, cb] of pending) cb();
    },
    activeTimers() {
      return timers.size;
    },
  };
  doc.documentElement = createElement("html");
  doc.head = createElement("head");
  doc.body = createElement("body");
  doc.documentElement.append(doc.head, doc.body);
  return doc;
}

function makeTypeset(doc: MockDocument) {
  return (tex: string, display: boolean): HTMLElement | null => {
    try {
      katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: "ignore" });
    } catch {
      return null;
    }
    const wrapper = doc.createElement("span");
    wrapper.setAttribute("data-pmono", "");
    wrapper.setAttribute("data-paseo-latex", display ? "display" : "inline");
    wrapper.setAttribute("data-tex", tex);
    const k = doc.createElement("span");
    k.className = "katex";
    k.textContent = tex;
    wrapper.append(k);
    return wrapper as unknown as HTMLElement;
  };
}

const SCREENSHOT_DISPLAY_TEX =
  String.raw`R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}_{i_m})^2}{\sum_{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}`;
const SCREENSHOT_RAW =
  String.raw`2. 受试者级有放回抽样（bootstrap）从 32 个受试者里有放回抽 32 次，用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:` + "\n" +
  `$$${SCREENSHOT_DISPLAY_TEX}$$`;

test("recognizes Better Paseo ownership on both sides of the 0.18.2 row ID change", () => {
  for (const key of ["better-paseo/reply/0", JSON.stringify(["better-paseo", 'reply/"a"', "reply/0"])]) {
    assert.equal(betterPaseoRow(key), true);
  }
  for (const key of [null, "", '["better-paseo"', "better-paseo-tools/0", '["tools","better-paseo","0"]']) {
    assert.equal(betterPaseoRow(key), false);
  }
});

test("renders exact screenshot list item in Paseo native DOM with md4c broken <em> (2 inline + 1 display) and restores cleanly", () => {
  const doc = createMockDocument();
  const row = doc.createElement("div");
  row.setAttribute("data-history-row-id", "native-assistant-1");
  const ol = doc.createElement("ol");
  const li = doc.createElement("li");
  const span = doc.createElement("span");
  const em = doc.createElement("em");
  em.textContent = String.raw`{i_m})^2}{\sum`;
  span.append(
    String.raw`2. 受试者级有放回抽样（bootstrap）从 32 个受试者里有放回抽 32 次，用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:` + "\n" +
    String.raw`$$R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}`,
    em,
    String.raw`{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$`,
  );
  li.append(span);
  ol.append(li);
  row.append(ol);
  doc.body.append(row);

  // Also test the real CommonMark double-<em> split variant in a second list item.
  const li2 = doc.createElement("li");
  const span2 = doc.createElement("span");
  const emStar = doc.createElement("em");
  emStar.textContent = "$ 重新算一次 $R^{2}$:\n$$R^{2";
  const emSub = doc.createElement("em");
  emSub.textContent = String.raw`{i_m})^2}{\sum`;
  span2.append(
    String.raw`2. 受试者级有放回抽样，用均值 $\bar{y}^`,
    emStar,
    String.raw`} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}`,
    emSub,
    String.raw`{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$`,
  );
  li2.append(span2);
  ol.append(li2);

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    for (const target of [span, span2]) {
      const inlines = target.querySelectorAll('[data-paseo-latex="inline"]');
      const displays = target.querySelectorAll('[data-paseo-latex="display"]');
      assert.equal(inlines.length, 2);
      assert.equal(displays.length, 1);
      assert.equal(inlines[0]!.getAttribute("data-tex"), String.raw`\bar{y}^*`);
      assert.equal(inlines[1]!.getAttribute("data-tex"), "R^{2}");
      assert.equal(displays[0]!.getAttribute("data-tex"), SCREENSHOT_DISPLAY_TEX);
    }
  } finally {
    handle.stop();
  }
  assert.equal(ol.querySelector("[data-paseo-latex]"), null);
  assert.equal(span.hasAttribute("data-pbl-source"), false);
  assert.equal(span2.hasAttribute("data-pbl-source"), false);
  assert.ok(span.textContent.includes(String.raw`\hat{y}{i_m}`));
});

test("renders exact screenshot list item in Better Paseo DOM (2 inline + 1 display)", () => {
  const doc = createMockDocument();
  const row = doc.createElement("div");
  row.setAttribute("data-plugin-row", "");
  row.setAttribute("data-history-row-id", "better-paseo/reply/1");
  row.setAttribute("data-bctlkind", "assistant_message");
  row.setAttribute("data-bctlstreaming", "0");
  const surface = doc.createElement("div");
  surface.setAttribute("data-bcselection", "");
  const block = doc.createElement("div");
  block.setAttribute("data-bcblock", "");
  const itemHost = doc.createElement("div");
  const em = doc.createElement("em");
  em.textContent = String.raw`{i_m})^2}{\sum`;
  itemHost.append(
    String.raw`2. 受试者级有放回抽样（bootstrap）从 32 个受试者里有放回抽 32 次，用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:` + "\n" +
    String.raw`$$R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}`,
    em,
    String.raw`{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$`,
  );
  const blockFiber = {
    memoizedProps: { raw: SCREENSHOT_RAW, open: false, first: true, id: "b1", context: {} },
  };
  const proseFiber = {
    stateNode: itemHost,
    return: blockFiber,
    memoizedProps: { context: {}, tokens: [{ raw: SCREENSHOT_RAW }] },
  };
  block.__reactFiber$test = blockFiber;
  itemHost.__reactFiber$test = proseFiber;
  em.__reactFiber$test = { return: proseFiber, memoizedProps: {} };
  block.append(itemHost);
  surface.append(block);
  row.append(surface);
  doc.body.append(row);

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    const inlines = itemHost.querySelectorAll('[data-paseo-latex="inline"]');
    const displays = itemHost.querySelectorAll('[data-paseo-latex="display"]');
    assert.equal(inlines.length, 2);
    assert.equal(displays.length, 1);
    assert.equal(inlines[0]!.getAttribute("data-tex"), String.raw`\bar{y}^*`);
    assert.equal(inlines[1]!.getAttribute("data-tex"), "R^{2}");
    assert.equal(displays[0]!.getAttribute("data-tex"), SCREENSHOT_DISPLAY_TEX);
  } finally {
    handle.stop();
  }
  assert.equal(itemHost.querySelector("[data-paseo-latex]"), null);
});

test("preserves Paseo interactive file links in-place and avoids hiding nested lists or duplicating blockquotes", () => {
  const doc = createMockDocument();
  const p = doc.createElement("p");
  const fileLink = doc.createElement("span");
  fileLink.className = "file-link";
  fileLink.textContent = "main.tex";
  p.append("See ", fileLink, " for $\\alpha + \\beta = 1$.");

  const ul = doc.createElement("ul");
  const parentLi = doc.createElement("li");
  const em = doc.createElement("em");
  em.textContent = "{1} + \\hat{y}";
  const childUl = doc.createElement("ul");
  const childLi = doc.createElement("li");
  childLi.textContent = "Nested $\\gamma_0$";
  childUl.append(childLi);
  parentLi.append("Parent $\\hat{y}", em, "{2}$ ", childUl);
  ul.append(parentLi);

  const bq = doc.createElement("blockquote");
  const bqP = doc.createElement("p");
  bqP.textContent = "Quoted $x^2$";
  bq.append(bqP);

  doc.body.append(p, ul, bq);

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    // File link paragraph used surgical text replacement, keeping fileLink untouched!
    assert.equal(p.hasAttribute("data-pbl-source"), false);
    assert.equal(p.querySelector(".file-link"), fileLink);
    assert.equal(p.querySelectorAll('[data-paseo-latex="inline"]').length, 1);

    // Parent li used slice mirror so childUl stays visible and childLi renders once.
    assert.equal(parentLi.hasAttribute("data-pbl-source"), false);
    assert.equal(childUl.hasAttribute("data-pbl-hidden"), false);
    assert.equal(parentLi.querySelectorAll('[data-paseo-latex="inline"]').length, 2);
    assert.equal(childLi.querySelectorAll('[data-paseo-latex="inline"]').length, 1);

    // Blockquote delegated to child <p> without double rendering.
    assert.equal(bq.querySelectorAll('[data-paseo-latex="inline"]').length, 1);
  } finally {
    handle.stop();
  }
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
  assert.equal(em.hasAttribute("data-pbl-hidden"), false);
});

test("renders thought summaries (native and Better Paseo thought) and plugin <Markdown> panels", () => {
  const doc = createMockDocument();

  // Native thought block
  const nativeThoughtRow = doc.createElement("div");
  nativeThoughtRow.setAttribute("data-history-row-id", "native-thought-1");
  const nativeThoughtText = doc.createElement("div");
  nativeThoughtText.setAttribute("data-message-text", "true");
  nativeThoughtText.textContent = "Checking ratio $-63/961$ now.";
  nativeThoughtRow.append(nativeThoughtText);

  // Better Paseo thought card (data-bctlkind="thought", no blockSource)
  const bpThoughtRow = doc.createElement("div");
  bpThoughtRow.setAttribute("data-plugin-row", "");
  bpThoughtRow.setAttribute("data-history-row-id", "better-paseo/thought/1");
  bpThoughtRow.setAttribute("data-bctlkind", "thought");
  bpThoughtRow.setAttribute("data-bctlstreaming", "0");
  const bpSurface = doc.createElement("div");
  bpSurface.setAttribute("data-bcselection", "");
  bpSurface.textContent = "Better Paseo thought: $-63/961$.";
  bpThoughtRow.append(bpSurface);

  // Plugin <Markdown> preview panel (outside timeline rows)
  const panel = doc.createElement("section");
  const h2 = doc.createElement("h2");
  h2.textContent = "Summary $R^2$";
  const panelP = doc.createElement("p");
  panelP.textContent = "Panel formula $\\sigma^2 = 1$.";
  panel.append(h2, panelP);

  doc.body.append(nativeThoughtRow, bpThoughtRow, panel);

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    assert.equal(nativeThoughtText.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "-63/961");
    assert.equal(bpSurface.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "-63/961");
    assert.equal(h2.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "R^2");
    assert.equal(panelP.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), String.raw`\sigma^2 = 1`);
  } finally {
    handle.stop();
  }
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
});

test("supports tables toggle (true/false) and full DOM restore for native HTML tables and Better Paseo table frames", () => {
  const doc = createMockDocument();

  // Prose outside table should remain rendered even when tables=false.
  const prose = doc.createElement("p");
  prose.textContent = "Prose $x^2$";

  // Native HTML table (including EnrichedMarkdownText Fiber pipe recovery)
  const mdWrap = doc.createElement("div");
  const tableMd = [
    "| 指标 | 条件 $|x|$ | 结果 |",
    "| --- | :--- | ---: |",
    String.raw`| KKT | **$\eta\lambda_E \ge |X_E^\top r_K|_\infty/n$** | EMG 归零 |`,
  ].join("\n");
  mdWrap.__reactFiber$test = { stateNode: mdWrap, memoizedProps: { markdown: tableMd } };
  const nativeTable = doc.createElement("table");
  const tr1 = doc.createElement("tr");
  const th1 = doc.createElement("th"); th1.textContent = "指标";
  const th2 = doc.createElement("th"); th2.textContent = "条件 $|x|$";
  const th3 = doc.createElement("th"); th3.textContent = "结果";
  tr1.append(th1, th2, th3);
  const tr2 = doc.createElement("tr");
  const td1 = doc.createElement("td"); td1.textContent = "KKT";
  // Simulate md4c pipe truncation in row 2
  const td2 = doc.createElement("td"); td2.textContent = String.raw`**$\eta\lambda_E \ge`;
  const td3 = doc.createElement("td"); td3.textContent = String.raw`X_E^\top r_K`;
  tr2.append(td1, td2, td3);
  nativeTable.append(tr1, tr2);
  mdWrap.append(nativeTable);

  // Better Paseo table frame
  const bpRow = doc.createElement("div");
  bpRow.setAttribute("data-plugin-row", "");
  bpRow.setAttribute("data-history-row-id", "better-paseo/reply/table");
  bpRow.setAttribute("data-bctlkind", "assistant_message");
  bpRow.setAttribute("data-bctlstreaming", "0");
  const bpSurface = doc.createElement("div");
  bpSurface.setAttribute("data-bcselection", "");
  const bpBlock = doc.createElement("div");
  bpBlock.setAttribute("data-bcblock", "");
  const bpTableRaw = "| A | B |\n| - | - |\n| $a_1$ | $b_1$ |";
  bpBlock.__reactFiber$test = {
    memoizedProps: { raw: bpTableRaw, open: false, first: true, id: "t1", context: {} },
  };
  const frame = doc.createElement("div");
  frame.setAttribute("data-testid", "markdown-table-frame");
  frame.__reactFiber$test = {
    memoizedProps: {
      token: {
        type: "table",
        raw: bpTableRaw,
        header: [{ text: "A" }, { text: "B" }],
        rows: [[{ text: "$a_1$" }, { text: "$b_1$" }]],
      },
    },
  };
  const bpCells = ["A", "B", "$a_1$", "$b_1$"].map(text => {
    const c = doc.createElement("div");
    c.setAttribute("data-testid", "markdown-table-cell");
    c.textContent = text;
    frame.append(c);
    return c;
  });
  bpBlock.append(frame);
  bpSurface.append(bpBlock);
  bpRow.append(bpSurface);

  doc.body.append(prose, mdWrap, bpRow);

  let renderTables = true;
  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => renderTables);
  try {
    assert.equal(prose.querySelectorAll('[data-paseo-latex="inline"]').length, 1);
    assert.equal(th2.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "|x|");
    assert.equal(
      td2.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"),
      String.raw`\eta\lambda_E \ge |X_E^\top r_K|_\infty/n`,
    );
    assert.equal(td3.querySelector("[data-pbl-output]")?.textContent, "EMG 归零");
    assert.equal(bpCells[2]!.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "a_1");
    assert.equal(bpCells[3]!.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "b_1");

    // Toggle tables off -> both native & Better Paseo tables restore, prose stays rendered.
    renderTables = false;
    handle.refresh();
    doc.flushFrames();
    assert.equal(nativeTable.querySelector("[data-paseo-latex]"), null);
    assert.equal(td3.textContent, String.raw`X_E^\top r_K`);
    assert.equal(frame.querySelector("[data-paseo-latex]"), null);
    assert.equal(bpCells[2]!.textContent, "$a_1$");
    assert.equal(prose.querySelectorAll('[data-paseo-latex="inline"]').length, 1);
  } finally {
    handle.stop();
  }
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
  assert.equal(prose.textContent, "Prose $x^2$");
});

test("strictly skips code, inputs, user messages, currency, and streaming blocks until stabilized", () => {
  const doc = createMockDocument();

  // Code and pre elements
  const pCode = doc.createElement("p");
  const code = doc.createElement("code"); code.textContent = "$x^2$";
  const paseoCode = doc.createElement("span");
  paseoCode.setAttribute("data-paseo-markdown-tag", "code");
  paseoCode.textContent = "$y^2$";
  pCode.append("Code: ", code, " and ", paseoCode, " costs $0.10 and $20.");
  const pre = doc.createElement("pre");
  const preP = doc.createElement("p"); preP.textContent = "$$E=mc^2$$";
  pre.append(preP);
  const fenceSource = doc.createElement("div");
  fenceSource.setAttribute("data-paseo-markdown-fence-source", "");
  const fenceP = doc.createElement("p"); fenceP.textContent = "$z^2$";
  fenceSource.append(fenceP);

  // Composer / input controls
  const composer = doc.createElement("div");
  composer.setAttribute("data-composer-input", "");
  const composerP = doc.createElement("p"); composerP.textContent = "$x = 1$";
  composer.append(composerP);
  const editable = doc.createElement("div");
  editable.setAttribute("contenteditable", "true");
  const editableP = doc.createElement("p"); editableP.textContent = "$y = 2$";
  editable.append(editableP);
  const textbox = doc.createElement("div");
  textbox.setAttribute("role", "textbox");
  const textboxP = doc.createElement("p"); textboxP.textContent = "$z = 3$";
  textbox.append(textboxP);

  // Better Paseo user_message (attribute and Fiber omp-user)
  const bpUser = doc.createElement("div");
  bpUser.setAttribute("data-bctlkind", "user_message");
  const bpUserSurface = doc.createElement("div");
  bpUserSurface.setAttribute("data-bcselection", "");
  const bpUserP = doc.createElement("p"); bpUserP.textContent = "echo $PATH and $a+b$";
  bpUserSurface.append(bpUserP);
  bpUser.append(bpUserSurface);

  const bpFiberUser = doc.createElement("div");
  bpFiberUser.__reactFiber$test = { memoizedProps: { item: { kind: "omp-user" } } };
  const bpFiberSurface = doc.createElement("div");
  bpFiberSurface.setAttribute("data-bcselection", "");
  const bpFiberP = doc.createElement("p"); bpFiberP.textContent = "user $a+b$";
  bpFiberSurface.append(bpFiberP);
  bpFiberUser.append(bpFiberSurface);

  // Paseo native user_message (via Fiber on [data-history-row-id])
  const nativeUser = doc.createElement("div");
  nativeUser.setAttribute("data-history-row-id", "native-user-1");
  nativeUser.__reactFiber$test = { memoizedProps: { item: { type: "user_message" } } };
  const nativeUserP = doc.createElement("p"); nativeUserP.textContent = "Check $x^2$ please";
  nativeUser.append(nativeUserP);

  // Paseo native EnrichedMarkdownText Fiber: recovers unescaped \[...\] and skips escaped \$
  const enrichedWrap = doc.createElement("div");
  enrichedWrap.__reactFiber$test = {
    stateNode: enrichedWrap,
    memoizedProps: { markdown: String.raw`\[E = mc^2\]` + "\n\n" + String.raw`Literal \$a\$ and \$b\$.` },
  };
  const unescapedBracketP = doc.createElement("p");
  unescapedBracketP.textContent = "[E = mc^2]";
  const escapedDollarP = doc.createElement("p");
  escapedDollarP.textContent = "Literal $a$ and $b$.";
  enrichedWrap.append(unescapedBracketP, escapedDollarP);

  // Better Paseo streaming attribute -> later transitions to "0"
  const bpStreamRow = doc.createElement("div");
  bpStreamRow.setAttribute("data-bctlkind", "assistant_message");
  bpStreamRow.setAttribute("data-bctlstreaming", "1");
  const bpStreamSurface = doc.createElement("div");
  bpStreamSurface.setAttribute("data-bcselection", "");
  const bpStreamP = doc.createElement("p");
  bpStreamP.textContent = "BP stream $u + v$";
  bpStreamSurface.append(bpStreamP);
  bpStreamRow.append(bpStreamSurface);

  // Paseo native streaming block -> later transitions to streaming: false
  const streamWrap = doc.createElement("div");
  const streamFiber = { memoizedProps: { streaming: true } };
  streamWrap.__reactFiber$test = streamFiber;
  const streamP = doc.createElement("p");
  streamP.textContent = "Streaming $a^2 + b^2$";
  streamWrap.append(streamP);

  // KaTeX _ -> * fallback case: $a<em>b</em>c$ (a_b_c throws Double subscript in KaTeX)
  const starP = doc.createElement("p");
  const starEm = doc.createElement("em");
  starEm.textContent = "b";
  starP.append("Product $a", starEm, "c$");

  doc.body.append(
    pCode, pre, fenceSource, composer, editable, textbox,
    bpUser, bpFiberUser, nativeUser, enrichedWrap, bpStreamRow, streamWrap, starP,
  );

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    assert.equal(pCode.querySelector("[data-paseo-latex]"), null);
    assert.equal(pre.querySelector("[data-paseo-latex]"), null);
    assert.equal(fenceSource.querySelector("[data-paseo-latex]"), null);
    assert.equal(composer.querySelector("[data-paseo-latex]"), null);
    assert.equal(editable.querySelector("[data-paseo-latex]"), null);
    assert.equal(textbox.querySelector("[data-paseo-latex]"), null);
    assert.equal(bpUser.querySelector("[data-paseo-latex]"), null);
    assert.equal(bpFiberUser.querySelector("[data-paseo-latex]"), null);
    assert.equal(nativeUser.querySelector("[data-paseo-latex]"), null);
    assert.equal(unescapedBracketP.querySelector('[data-paseo-latex="display"]')?.getAttribute("data-tex"), "E = mc^2");
    assert.equal(escapedDollarP.querySelector("[data-paseo-latex]"), null);
    assert.equal(bpStreamP.querySelector("[data-paseo-latex]"), null);
    assert.equal(streamP.querySelector("[data-paseo-latex]"), null, "streaming block must be skipped while streaming:true");
    assert.equal(starP.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "a*b*c");

    // Transition both streaming blocks to stable and verify MutationObserver triggers rendering.
    bpStreamRow.setAttribute("data-bctlstreaming", "0");
    streamFiber.memoizedProps = { streaming: false };
    const footer = doc.createElement("div");
    doc.body.append(footer);
    doc.emitMutation([
      { type: "attributes", target: bpStreamRow, addedNodes: [], attributeName: "data-bctlstreaming" },
      { type: "childList", target: doc.body, addedNodes: [footer] },
    ]);
    doc.flushFrames();
    assert.equal(bpStreamP.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "u + v");
    assert.equal(streamP.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "a^2 + b^2");
  } finally {
    handle.stop();
  }
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
  assert.equal(doc.activeTimers(), 0);
});

test("renders native admonition containers without <p> wrappers, skips titles, avoids duplicating nested <p>, and restores cleanly", () => {
  const doc = createMockDocument();

  // Standalone admonition with <span> only (no <p>)
  const spanAdmonition = doc.createElement("div");
  spanAdmonition.setAttribute("data-enrm-admonition-type", "thought");
  const directSpan = doc.createElement("span");
  directSpan.textContent = "Direct thought $q_1$";
  spanAdmonition.append(directSpan);

  // Standalone admonition with direct text node only
  const textAdmonition = doc.createElement("div");
  textAdmonition.setAttribute("data-enrm-admonition-type", "thought");
  textAdmonition.textContent = "Direct text $q_2$";

  // Admonition with title + direct inline broken <em> fallback (title must remain untouched and visible)
  const titledDirect = doc.createElement("div");
  titledDirect.setAttribute("data-enrm-admonition-type", "thought");
  const title1 = doc.createElement("div");
  title1.setAttribute("data-enrm-admonition-title", "");
  title1.textContent = "Thought title $ignored_1$";
  const brokenEm = doc.createElement("em");
  brokenEm.textContent = "b";
  titledDirect.append(title1, "Product $a", brokenEm, "c$");

  // Admonition with title + <p> child (must render <p> once and skip title)
  const paraAdmonition = doc.createElement("div");
  paraAdmonition.setAttribute("data-enrm-admonition-type", "thought");
  const title2 = doc.createElement("div");
  title2.setAttribute("data-enrm-admonition-title", "");
  title2.textContent = "Heading $ignored_2$";
  const innerP = doc.createElement("p");
  innerP.textContent = "Thought $z_1$";
  paraAdmonition.append(title2, innerP);

  doc.body.append(spanAdmonition, textAdmonition, titledDirect, paraAdmonition);

  const snapshot = [spanAdmonition, textAdmonition, titledDirect, paraAdmonition].map(el => ({
    el,
    children: [...el.childNodes],
    text: el.textContent,
  }));

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    assert.deepEqual(
      spanAdmonition.querySelectorAll("[data-paseo-latex]").map(n => n.getAttribute("data-tex")),
      ["q_1"],
    );
    assert.deepEqual(
      textAdmonition.querySelectorAll("[data-paseo-latex]").map(n => n.getAttribute("data-tex")),
      ["q_2"],
    );
    assert.deepEqual(
      titledDirect.querySelectorAll("[data-paseo-latex]").map(n => n.getAttribute("data-tex")),
      ["a*b*c"],
    );
    assert.equal(title1.querySelector("[data-paseo-latex]"), null);
    assert.equal(title1.hasAttribute("data-pbl-hidden"), false);
    assert.equal(titledDirect.hasAttribute("data-pbl-source"), false);

    assert.deepEqual(
      paraAdmonition.querySelectorAll("[data-paseo-latex]").map(n => n.getAttribute("data-tex")),
      ["z_1"],
    );
    assert.equal(title2.querySelector("[data-paseo-latex]"), null);
  } finally {
    handle.stop();
  }

  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
  assert.equal(doc.body.querySelector("[data-pbl-output]"), null);
  assert.equal(doc.body.querySelector("[data-pbl-source]"), null);
  assert.equal(doc.body.querySelector("[data-pbl-hidden]"), null);
  for (const snap of snapshot) {
    assert.deepEqual(snap.el.childNodes, snap.children);
    assert.equal(snap.el.textContent, snap.text);
  }
});

test("wakes pending streaming units when Fiber props stabilize without DOM mutations and cleans up poll timer on completion or stop()", () => {
  const doc = createMockDocument();

  // Native streaming Fiber prop
  const nativeWrap = doc.createElement("div");
  const nativeFiber = { memoizedProps: { streaming: true } };
  nativeWrap.__reactFiber$test = nativeFiber;
  const nativeP = doc.createElement("p");
  nativeP.textContent = "Native $s_3$";
  nativeWrap.append(nativeP);

  // Better Paseo block source.open Fiber prop
  const bpOpenSurface = doc.createElement("div");
  bpOpenSurface.setAttribute("data-bcselection", "");
  const bpOpenBlock = doc.createElement("div");
  bpOpenBlock.setAttribute("data-bcblock", "");
  const bpOpenFiber = {
    memoizedProps: { raw: "$open_1$", open: true, first: true, id: "open-1", context: {} },
  };
  bpOpenBlock.__reactFiber$test = bpOpenFiber;
  const bpOpenP = doc.createElement("p");
  bpOpenP.textContent = "$open_1$";
  bpOpenBlock.append(bpOpenP);
  bpOpenSurface.append(bpOpenBlock);

  // Better Paseo phase streaming Fiber prop
  const bpPhaseSurface = doc.createElement("div");
  bpPhaseSurface.setAttribute("data-bcselection", "");
  const bpPhaseFiber = { memoizedProps: { item: { data: { phase: "streaming" } } } };
  bpPhaseSurface.__reactFiber$test = bpPhaseFiber;
  const bpPhaseP = doc.createElement("p");
  bpPhaseP.textContent = "$phase_1$";
  bpPhaseSurface.append(bpPhaseP);

  doc.body.append(nativeWrap, bpOpenSurface, bpPhaseSurface);

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
    assert.equal(doc.activeTimers(), 1, "expected exactly one bounded poll timer while streaming");

    // Polling while still streaming does not render and keeps a single timer scheduled.
    doc.flushTimers();
    assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
    assert.equal(doc.activeTimers(), 1);

    // Flip all Fiber props to non-streaming with zero DOM mutations.
    nativeFiber.memoizedProps = { streaming: false };
    bpOpenFiber.memoizedProps.open = false;
    bpPhaseFiber.memoizedProps = { item: { data: { phase: "completed" } } };

    doc.flushTimers();
    assert.equal(nativeP.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "s_3");
    assert.equal(bpOpenSurface.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "open_1");
    assert.equal(bpPhaseSurface.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "phase_1");
    assert.equal(doc.activeTimers(), 0, "poll timer must stop immediately once pendingStreaming is empty");
  } finally {
    handle.stop();
  }
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
  assert.equal(doc.activeTimers(), 0);

  // Verify stop() clears active timer even when a streaming unit never finishes.
  nativeFiber.memoizedProps = { streaming: true };
  const handle2 = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  assert.equal(doc.activeTimers(), 1);
  handle2.stop();
  assert.equal(doc.activeTimers(), 0);
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
});

test("skips Paseo 0.20+ native [data-math-source] and [role=math] placeholders before KaTeX lazy-loads without DOM interference", () => {
  const doc = createMockDocument();

  // Paseo 0.20+ pre-KaTeX placeholder with both role="math" and data-math-source (no .katex yet)
  const nativePlaceholderP = doc.createElement("p");
  const preKatexSpan = doc.createElement("span");
  preKatexSpan.setAttribute("role", "math");
  preKatexSpan.setAttribute("data-display", "block");
  preKatexSpan.setAttribute("data-math-source", "E = mc^2");
  preKatexSpan.textContent = "$$E = mc^2$$";
  nativePlaceholderP.append(preKatexSpan);

  // Node with only data-math-source
  const sourceOnlyP = doc.createElement("p");
  const sourceOnlySpan = doc.createElement("span");
  sourceOnlySpan.setAttribute("data-math-source", "a^2 + b^2");
  sourceOnlySpan.textContent = "$a^2 + b^2$";
  sourceOnlyP.append("Result: ", sourceOnlySpan);

  // Node with only role="math" inside a native table cell
  const nativeTable = doc.createElement("table");
  const tr = doc.createElement("tr");
  const roleOnlyCell = doc.createElement("td");
  const roleOnlySpan = doc.createElement("span");
  roleOnlySpan.setAttribute("role", "math");
  roleOnlySpan.textContent = "$\\alpha + \\beta$";
  roleOnlyCell.append(roleOnlySpan);
  tr.append(roleOnlyCell);
  nativeTable.append(tr);

  // Better Paseo block delegated to host <Markdown> (emits [data-math-source] before KaTeX loads)
  const bpSurface = doc.createElement("div");
  bpSurface.setAttribute("data-bcselection", "");
  const bpBlock = doc.createElement("div");
  bpBlock.setAttribute("data-bcblock", "");
  bpBlock.__reactFiber$test = {
    memoizedProps: { raw: "$$\\int_0^1 x\\,dx$$", open: false, first: true, id: "b-native", context: {} },
  };
  const bpNativeSpan = doc.createElement("span");
  bpNativeSpan.setAttribute("role", "math");
  bpNativeSpan.setAttribute("data-math-source", "\\int_0^1 x\\,dx");
  bpNativeSpan.textContent = "$$\\int_0^1 x\\,dx$$";
  bpBlock.append(bpNativeSpan);
  bpSurface.append(bpBlock);

  // Plain fallback paragraph without native math attributes still renders normally
  const fallbackP = doc.createElement("p");
  fallbackP.textContent = "Fallback $x_1 + y_1$";

  doc.body.append(nativePlaceholderP, sourceOnlyP, nativeTable, bpSurface, fallbackP);

  const untouchedSnapshots = [preKatexSpan, sourceOnlySpan, roleOnlySpan, bpNativeSpan].map(el => ({
    el,
    text: el.textContent,
    childCount: el.childNodes.length,
    firstData: (el.firstChild as MockText | null)?.data,
  }));

  const handle = observeBetterPaseo(doc as unknown as Document, makeTypeset(doc), () => true);
  try {
    for (const host of [nativePlaceholderP, sourceOnlyP, nativeTable, bpSurface]) {
      assert.equal(host.querySelector("[data-paseo-latex]"), null);
      assert.equal(host.querySelector("[data-pbl-output]"), null);
      assert.equal(host.hasAttribute("data-pbl-source"), false);
    }
    for (const snap of untouchedSnapshots) {
      assert.equal(snap.el.textContent, snap.text);
      assert.equal(snap.el.childNodes.length, snap.childCount);
      assert.equal((snap.el.firstChild as MockText | null)?.data, snap.firstData);
    }
    // Non-native fallback paragraph is still typeset
    assert.equal(fallbackP.querySelector('[data-paseo-latex="inline"]')?.getAttribute("data-tex"), "x_1 + y_1");
  } finally {
    handle.stop();
  }
  assert.equal(doc.body.querySelector("[data-paseo-latex]"), null);
});
