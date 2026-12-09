import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { defaults, parsePreferences } from "../client/preferences.ts";
import {
  displayFormula,
  extractDomMarkdown,
  inlineFormulas,
  markdownTables,
  matchMarkdownBlock,
  nestedDisplays,
  projectTable,
  renderCell,
} from "../client/project.ts";

test("extracts complete math without interpreting code, URLs, currency or escaped dollars", () => {
  const line = String.raw`**$q_E/q_K$** and \(v=1\) and [the $x$](https://example.org/$u$)`
    + " and `$code$`"
    + String.raw` <code>$source$</code> $10 and $20, \$a\$ and unfinished $z.`;
  const formulas = inlineFormulas(line);
  assert.deepEqual(formulas.map(({ tex }) => tex), ["q_E/q_K", "v=1", "x"]);
  for (const formula of formulas) assert.equal(line.slice(formula.start, formula.end), formula.raw);
  assert.deepEqual(inlineFormulas("~~~text\n$x$\n~~~~\n$y$\n```js\n$z$").map(f => f.tex), ["y"]);
});

test("recovers raw table columns before Better Paseo splits pipes inside TeX", () => {
  const tex = String.raw`\eta\lambda_E \ge |X_E^\top r_K|_\infty/n`;
  const lines = ["| 指标 | 条件 $|x|$ | 结果 |", "| --- | :--- | ---: |",
    "| KKT | **$" + tex + "$** | EMG 归零 |",
    String.raw`| 转义 \| | \(\|x\|\) | 保留 |`];
  assert.deepEqual(projectTable(lines.join("\r\n")), {
    header: ["指标", "条件 $|x|$", "结果"],
    rows: [["KKT", "**$" + tex + "$**", "EMG 归零"], [String.raw`转义 \|`, String.raw`\(\|x\|\)`, "保留"]]
  });
  assert.deepEqual(projectTable("A | B\n--|--\n$x | y$"), { header: ["A", "B"], rows: [["$x", "y$"]] });
  assert.equal(projectTable("| paragraph | with pipes |\nnext line"), null);
});

test("recognizes standalone display delimiters and waits for a close", () => {
  assert.equal(displayFormula("$$\r\nx^2\r\n$$\n"), "x^2");
  assert.equal(displayFormula(String.raw`\[a=b\]`), "a=b");
  assert.equal(displayFormula("$$\nx^"), null);
  assert.equal(displayFormula("plain $$x$$"), null);
  assert.equal(displayFormula("$$x$$ and $$y$$"), null);
});

test("projects emphasis and formula nodes while keeping raw HTML inert", () => {
  const node = (tag) => ({ tag, children: [], append(...children) { this.children.push(...children.filter(Boolean)); } });
  const document = { createDocumentFragment: () => node("#fragment"), createElement: node };
  const fragment = renderCell('**$a*b$** and `$code$` <img src=x> [a](javascript:alert)', document,
    (tex, display) => ({ tex, display }));
  const first = fragment.children[0];
  assert.equal(first.tag, "strong");
  assert.deepEqual(first.children, [{ tex: "a*b", display: false }]);
  assert.equal(fragment.children.find(child => child.tag === "code").textContent, "$code$");
  assert.ok(fragment.children.includes("<img src=x>"));
  assert.ok(!fragment.children.some(child => child.tag === "a"));
});

test("extracts mixed inline and multiline display formulas inside paragraphs and list items", () => {
  const sample =
    String.raw`2. 受试者级有放回抽样，用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:` + "\n" +
    String.raw`$$R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}_{i_m})^2}{\sum_{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$`;
  const formulas = inlineFormulas(sample);
  assert.equal(formulas.length, 3);
  assert.deepEqual(formulas.map(f => ({ tex: f.tex, display: Boolean(f.display) })), [
    { tex: String.raw`\bar{y}^*`, display: false },
    { tex: "R^{2}", display: false },
    {
      tex: String.raw`R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}_{i_m})^2}{\sum_{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}`,
      display: true,
    },
  ]);
  for (const f of formulas) assert.equal(sample.slice(f.start, f.end), f.raw);

  const multiline =
    "Intro:\n\\[\na^2 + b^2\n= c^2\n\\]\n`$$literal$$` and $0.10 and $$   $$ and $$ok$$";
  const multi = inlineFormulas(multiline);
  assert.deepEqual(multi.map(f => ({ tex: f.tex, display: Boolean(f.display) })), [
    { tex: "a^2 + b^2\n= c^2", display: true },
    { tex: "ok", display: true },
  ]);

  const node = (tag) => ({ tag, children: [], append(...children) { this.children.push(...children.filter(Boolean)); } });
  const doc = { createDocumentFragment: () => node("#fragment"), createElement: node };
  const frag = renderCell(sample, doc, (tex, display) => ({ tex, display }));
  const rendered = frag.children.filter(child => typeof child === "object" && "tex" in child);
  assert.deepEqual(rendered.map(r => r.display), [false, false, true]);
});

test("extractDomMarkdown restores md4c underscore/asterisk em splits while skipping chrome and inline code", () => {
  const doc = createMockDocument();

  // Case 1: md4c split _..._ inside $$...$$ into <em>{i_m})^2}{\sum</em>
  const span1 = doc.createElement("span");
  const em1 = doc.createElement("em");
  em1.textContent = String.raw`{i_m})^2}{\sum`;
  const ignoredBtn = doc.createElement("button");
  ignoredBtn.textContent = "$ignored$";
  const code = doc.createElement("span");
  code.setAttribute("data-paseo-markdown-tag", "code");
  code.textContent = "$PATH";
  const br = doc.createElement("br");
  span1.append(
    String.raw`2. 用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:`,
    br,
    String.raw`$$R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}`,
    em1,
    String.raw`{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$ `,
    code,
    ignoredBtn,
  );
  const extracted1 = extractDomMarkdown(span1);
  assert.equal(
    extracted1,
    String.raw`2. 用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:` + "\n" +
    String.raw`$$R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}_{i_m})^2}{\sum_{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$ ` +
    "`$PATH`",
  );
  const f1 = inlineFormulas(extracted1);
  assert.equal(f1.length, 3);
  assert.deepEqual(f1.map(f => Boolean(f.display)), [false, false, true]);

  // Case 2: real CommonMark/md4c splits BOTH ^*$...2*} AND _..._ into <em>
  const span2 = doc.createElement("span");
  const emStar = doc.createElement("em");
  emStar.textContent = "$ 重新算一次 $R^{2}$:\n$$R^{2";
  const emSub = doc.createElement("em");
  emSub.textContent = String.raw`{i_m})^2}{\sum`;
  span2.append(
    String.raw`2. 用均值 $\bar{y}^`,
    emStar,
    String.raw`} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}`,
    emSub,
    String.raw`{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$`,
  );
  const extracted2 = extractDomMarkdown(span2);
  const f2 = inlineFormulas(extracted2);
  assert.equal(f2.length, 3);
  assert.equal(f2[0].tex, String.raw`\bar{y}^*`);
  assert.equal(f2[1].tex, "R^{2}");
  assert.equal(f2[2].display, true);
  assert.equal(
    f2[2].tex,
    String.raw`R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}_{i_m})^2}{\sum_{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}`,
  );

  // Case 3: currency $0.10 before normal <em> must not treat <em> as math subscript
  const p = doc.createElement("p");
  const emNormal = doc.createElement("em");
  emNormal.textContent = "cheap";
  p.append("Cost is $0.10 and ", emNormal, " today.");
  assert.equal(extractDomMarkdown(p), "Cost is $0.10 and *cheap* today.");
});

test("markdownTables and matchMarkdownBlock recover tables with pipes and escaped markdown blocks", () => {
  const md = [
    "Intro",
    "",
    "```md",
    "| fake | table |",
    "| --- | --- |",
    "| $x$ | $y$ |",
    "```",
    "",
    "| 指标 | 条件 $|x|$ | 结果 |",
    "| --- | :--- | ---: |",
    String.raw`| KKT | **$\eta\lambda_E \ge |X_E^\top r_K|_\infty/n$** | EMG 归零 |`,
    "",
    String.raw`Price is \$10 and \$20.`,
    "",
    String.raw`\[E = mc^2\]`,
  ].join("\n");
  const tables = markdownTables(md);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].header, ["指标", "条件 $|x|$", "结果"]);
  assert.deepEqual(tables[0].rows[0], ["KKT", String.raw`**$\eta\lambda_E \ge |X_E^\top r_K|_\infty/n$**`, "EMG 归零"]);

  assert.equal(matchMarkdownBlock(md, "Price is $10 and $20."), String.raw`Price is \$10 and \$20.`);
  assert.equal(matchMarkdownBlock(md, "[E = mc^2]"), String.raw`\[E = mc^2\]`);
});

test("recovers valid display preferences when a stored field is stale", () => {
  assert.deepEqual(parsePreferences(null), defaults);
  assert.deepEqual(parsePreferences("{"), defaults);
  assert.deepEqual(parsePreferences('{"scale":"500","tables":false}'), { scale: "100", tables: false });
  assert.deepEqual(parsePreferences('{"scale":"125","tables":true}'), { scale: "125", tables: true });
});

test("recovers display math inside lists and quotes without matching fenced source examples", () => {
  const source = [
    "- Model", "  1. Compute $v_t$.", "  2. Output",
    "     $$", String.raw`     z_t = \big[k_t, (1+\gamma_t)\odot v_t\big]`, "     $$",
    "", String.raw`> \[`, "> x^2", String.raw`> \]`, "",
    "```tex", "$$", "literal", "$$", "```", "",
    "- `$$also literal$$`", "", "$$unfinished"
  ].join("\n");
  assert.deepEqual([...nestedDisplays(source)], [String.raw`z_t = \big[k_t, (1+\gamma_t)\odot v_t\big]`, "x^2"]);
});

function createMockDocument() {
  const toAttr = (prop) => "data-" + prop.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
  const matchesSingle = (el, sel) => {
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
  const detach = (child) => {
    if (!child.parentNode) return;
    const list = child.parentNode.childNodes;
    const idx = list.indexOf(child);
    if (idx >= 0) list.splice(idx, 1);
    child.parentNode = null;
    child.parentElement = null;
  };
  const createTextNode = (data = "") => {
    const text = {
      nodeType: 3,
      data: String(data),
      parentNode: null,
      parentElement: null,
      ownerDocument: null,
      get nodeValue() { return this.data; },
      set nodeValue(v) { this.data = String(v ?? ""); },
      get textContent() { return this.data; },
      set textContent(v) { this.data = String(v ?? ""); },
      remove() { detach(this); },
      before(...nodes) {
        if (!this.parentNode) return;
        const parent = this.parentNode;
        const idx = parent.childNodes.indexOf(this);
        const inserted = [];
        for (const item of nodes) {
          if (item == null) continue;
          const child = typeof item === "string" ? doc.createTextNode(item) : item;
          if (child.nodeType === 11) {
            for (const nested of [...child.childNodes]) {
              detach(nested);
              nested.parentNode = parent;
              nested.parentElement = parent.nodeType === 1 ? parent : null;
              inserted.push(nested);
            }
          } else {
            detach(child);
            child.parentNode = parent;
            child.parentElement = parent.nodeType === 1 ? parent : null;
            inserted.push(child);
          }
        }
        parent.childNodes.splice(idx, 0, ...inserted);
      },
    };
    text.ownerDocument = doc;
    return text;
  };
  const addContainerMethods = (node) => {
    node.childNodes = [];
    Object.defineProperty(node, "children", { get: () => node.childNodes.filter((c) => c.nodeType === 1) });
    Object.defineProperty(node, "firstChild", { get: () => node.childNodes[0] ?? null });
    Object.defineProperty(node, "lastChild", { get: () => node.childNodes[node.childNodes.length - 1] ?? null });
    Object.defineProperty(node, "firstElementChild", { get: () => node.childNodes.find((c) => c.nodeType === 1) ?? null });
    Object.defineProperty(node, "textContent", {
      get: () => node.childNodes.map((c) => c.textContent).join(""),
      set: (value) => {
        for (const c of [...node.childNodes]) detach(c);
        if (value !== "" && value != null) node.appendChild(doc.createTextNode(String(value)));
      },
    });
    node.appendChild = (child) => {
      if (child.nodeType === 11) {
        for (const nested of [...child.childNodes]) node.appendChild(nested);
        return child;
      }
      detach(child);
      child.parentNode = node;
      child.parentElement = node.nodeType === 1 ? node : null;
      node.childNodes.push(child);
      return child;
    };
    node.removeChild = (child) => {
      detach(child);
      return child;
    };
    node.append = (...items) => {
      for (const item of items) {
        if (item == null) continue;
        node.appendChild(typeof item === "string" ? doc.createTextNode(item) : item);
      }
    };
    node.prepend = (...items) => {
      const inserted = [];
      for (const item of items) {
        if (item == null) continue;
        const child = typeof item === "string" ? doc.createTextNode(item) : item;
        if (child.nodeType === 11) {
          for (const nested of [...child.childNodes]) {
            detach(nested);
            nested.parentNode = node;
            nested.parentElement = node.nodeType === 1 ? node : null;
            inserted.push(nested);
          }
        } else {
          detach(child);
          child.parentNode = node;
          child.parentElement = node.nodeType === 1 ? node : null;
          inserted.push(child);
        }
      }
      node.childNodes.unshift(...inserted);
    };
    node.replaceChildren = (...items) => {
      for (const c of [...node.childNodes]) detach(c);
      node.append(...items);
    };
    node.querySelectorAll = (selector) => {
      const out = [];
      const walk = (parent) => {
        for (const child of parent.childNodes) {
          if (child.nodeType !== 1) continue;
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(node);
      return out;
    };
    node.querySelector = (selector) => node.querySelectorAll(selector)[0] ?? null;
    node.contains = (other) => {
      for (let cur = other; cur; cur = cur.parentNode) if (cur === node) return true;
      return false;
    };
    return node;
  };
  const createElement = (tag) => {
    const attrs = new Map();
    const el = addContainerMethods({
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      parentNode: null,
      parentElement: null,
      ownerDocument: doc,
      style: {},
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) { attrs.delete(name); },
      hasAttribute(name) { return attrs.has(name); },
      remove() { detach(this); },
      matches(selector) {
        return selector.split(",").some((part) => matchesSingle(this, part));
      },
      closest(selector) {
        for (let cur = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
        return null;
      },
    });
    el.dataset = new Proxy({}, {
      get: (_t, prop) => (typeof prop === "string" ? el.getAttribute(toAttr(prop)) ?? undefined : undefined),
      set: (_t, prop, value) => {
        if (typeof prop === "string") el.setAttribute(toAttr(prop), String(value));
        return true;
      },
    });
    Object.defineProperty(el, "className", {
      get: () => el.getAttribute("class") ?? "",
      set: (v) => el.setAttribute("class", String(v)),
    });
    Object.defineProperty(el, "title", {
      get: () => el.getAttribute("title") ?? "",
      set: (v) => el.setAttribute("title", String(v)),
    });
    Object.defineProperty(el, "isConnected", {
      get: () => {
        for (let cur = el; cur; cur = cur.parentNode) if (cur === doc.documentElement) return true;
        return false;
      },
    });
    return el;
  };
  const createDocumentFragment = () => addContainerMethods({ nodeType: 11, ownerDocument: doc });
  class MockMutationObserver {
    constructor(callback) { this.callback = callback; this.active = false; }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
  }
  const doc = {
    compatMode: "CSS1Compat",
    createElement,
    createElementNS: (_ns, tag) => createElement(tag),
    createTextNode,
    createDocumentFragment,
    createTreeWalker(root, whatToShow) {
      const nodes = [];
      const walk = (parent) => {
        for (const child of parent.childNodes) {
          if (whatToShow === 4 && child.nodeType === 3) nodes.push(child);
          if (child.childNodes) walk(child);
        }
      };
      walk(root);
      let cursor = 0;
      return { nextNode: () => (cursor < nodes.length ? nodes[cursor++] : null) };
    },
    defaultView: {
      MutationObserver: MockMutationObserver,
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      addEventListener() {},
      removeEventListener() {},
      localStorage: { getItem: () => null, setItem() {} },
    },
  };
  doc.documentElement = createElement("html");
  doc.head = createElement("head");
  doc.body = createElement("body");
  doc.documentElement.append(doc.head, doc.body);
  return doc;
}

test("bundled index.client.ts has no $& replacement pollution and renders $$E=mc^2$$ display math", async () => {
  const bundle = await readFile(new URL("../index.client.ts", import.meta.url), "utf8");
  assert.equal(bundle.includes("declare function startWebCompanion"), false);
  assert.equal((bundle.match(/function startWebCompanion/g) ?? []).length, 1);

  const { code } = await transform(bundle, { format: "cjs", loader: "ts", target: "es2020" });
  const document = createMockDocument();
  const row = document.createElement("div");
  row.setAttribute("data-plugin-row", "");
  row.setAttribute("data-history-row-id", "better-paseo/msg-1");
  row.setAttribute("data-bctlkind", "assistant_message");
  row.setAttribute("data-bctlstreaming", "0");
  const surface = document.createElement("div");
  surface.setAttribute("data-bcselection", "");
  const block = document.createElement("div");
  block.setAttribute("data-bcblock", "");
  const inner = document.createElement("div");
  inner.textContent = "$$E=mc^2$$";
  block.append(inner);
  block.__reactFiber$test = {
    memoizedProps: { raw: "$$E=mc^2$$", open: false, first: true, id: "block-1", context: {} },
  };
  surface.append(block);
  row.append(surface);
  document.body.append(row);

  const module = { exports: {} };
  const sandbox = {
    module,
    document,
    console,
    require(id) {
      if (id === "react-native") return { Platform: { OS: "web" } };
      return {};
    },
  };
  runInNewContext(code, sandbox, { filename: "index.client.ts", timeout: 5000 });
  let unregistered = false;
  const stop = module.exports.default({
    i18n: { locale: "en-US" },
    addSettingsScreen() { return () => { unregistered = true; }; },
  });
  try {
    const rendered = block.querySelector('[data-paseo-latex="display"]');
    assert.ok(rendered, "expected bundled companion to render $$E=mc^2$$ display formula");
    assert.equal(rendered.getAttribute("data-tex"), "E=mc^2");
    assert.ok(rendered.querySelector(".katex"), "expected KaTeX output inside rendered formula");
    assert.ok(rendered.textContent.includes("E") && rendered.textContent.includes("mc"));
  } finally {
    stop();
  }
  assert.equal(unregistered, true);
  assert.equal(block.querySelector('[data-paseo-latex="display"]'), null);
});

test("bundled index.client.ts renders Paseo native broken-em list item with 2 inline + 1 display KaTeX formulas", async () => {
  const bundle = await readFile(new URL("../index.client.ts", import.meta.url), "utf8");
  const { code } = await transform(bundle, { format: "cjs", loader: "ts", target: "es2020" });
  const document = createMockDocument();
  const row = document.createElement("div");
  row.setAttribute("data-history-row-id", "native-msg-1");
  const ol = document.createElement("ol");
  const li = document.createElement("li");
  const span = document.createElement("span");
  const em = document.createElement("em");
  em.textContent = String.raw`{i_m})^2}{\sum`;
  span.append(
    String.raw`2. 受试者级有放回抽样，用均值 $\bar{y}^*$ 重新算一次 $R^{2}$:` + "\n" +
    String.raw`$$R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}`,
    em,
    String.raw`{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}$$`,
  );
  li.append(span);
  ol.append(li);
  row.append(ol);
  document.body.append(row);

  const module = { exports: {} };
  const sandbox = {
    module,
    document,
    console,
    require(id) {
      if (id === "react-native") return { Platform: { OS: "web" } };
      return {};
    },
  };
  runInNewContext(code, sandbox, { filename: "index.client.ts", timeout: 5000 });
  const stop = module.exports.default({
    i18n: { locale: "zh-CN" },
    addSettingsScreen() { return () => {}; },
  });
  try {
    const inlines = span.querySelectorAll('[data-paseo-latex="inline"]');
    const displays = span.querySelectorAll('[data-paseo-latex="display"]');
    assert.equal(inlines.length, 2, "expected 2 inline KaTeX formulas");
    assert.equal(displays.length, 1, "expected 1 display KaTeX formula");
    assert.equal(inlines[0].getAttribute("data-tex"), String.raw`\bar{y}^*`);
    assert.equal(inlines[1].getAttribute("data-tex"), "R^{2}");
    assert.equal(
      displays[0].getAttribute("data-tex"),
      String.raw`R^{2*} = 1 - \frac{\sum_{m=1}^{32} (y_{i_m} - \hat{y}_{i_m})^2}{\sum_{m=1}^{32} (y_{i_m} - \bar{y}^*)^2}`,
    );
    assert.ok(displays[0].querySelector(".katex"), "expected real KaTeX DOM for display formula");
  } finally {
    stop();
  }
  assert.equal(span.querySelector("[data-paseo-latex]"), null);
  assert.equal(span.hasAttribute("data-pbl-source"), false);
  assert.ok(span.textContent.includes(String.raw`\hat{y}{i_m}`), "expected original DOM text restored");
});
