import {
  displayFormula,
  extractDomMarkdown,
  extractNodesMarkdown,
  inlineFormulas,
  markdownTables,
  matchMarkdownBlock,
  nestedDisplays,
  plainTextSkippingIgnored,
  projectTable,
  renderCell,
  type Typeset,
} from "./project";

const SURFACE = "[data-bcselection]";
const BLOCK = "[data-bcblock]";
const TABLE = '[data-testid="markdown-table-frame"]';
const CELL = '[data-testid="markdown-table-cell"]';
const INPUT_ZONE =
  '[data-composer-input], textarea, input, [contenteditable="true"], [contenteditable=""], [role="textbox"]';
const CODE_ZONE =
  'code, pre, [data-pmono], [data-bccode], [data-paseo-markdown-tag="code"], [data-paseo-markdown-tag="pre"], [data-paseo-markdown-fence-source]';
const NATIVE_MATH =
  'math, mjx-container, .MathJax, .katex, [data-math-source], [role="math"], [data-paseo-latex], [data-testid="better-paseo-formula-image"]';
const UI_SKIP =
  '[data-pbl-output], [data-paseo-markdown-ignore="true"], [data-enrm-admonition-title], [aria-hidden="true"], button, [role="button"], svg, script, style';
const NATIVE_UNIT =
  'p, li, blockquote, h1, h2, h3, h4, h5, h6, table, [data-message-text="true"], [data-enrm-admonition-type]';
const NESTED_BLOCK =
  'p, li, ul, ol, blockquote, h1, h2, h3, h4, h5, h6, table, pre, [data-paseo-markdown-tag="pre"], [data-enrm-admonition-type], [data-enrm-admonition-title]';
const STREAM_POLL_MS = 150;
const OUTPUT = "data-pbl-output";
const SOURCE = "data-pbl-source";
const HIDDEN = "data-pbl-hidden";

type Props = Record<string, unknown>;
interface Fiber {
  return?: Fiber;
  alternate?: Fiber;
  memoizedProps?: Props;
  stateNode?: Node;
}

interface BlockSource { raw: string; open: boolean }
type Undo = () => void;

// Better Paseo's GFM table tokenizer discards surplus cells, and Paseo native
// md4c disables latexMath. Read only current render props when available.
// No React or host objects are ever mutated.
function fiberFor(element: Element): Fiber | undefined {
  const keys = Object.keys(element);
  const fiberKey = keys.find(key => key.startsWith("__reactFiber$"));
  if (!fiberKey) return;
  const internals = element as unknown as Record<string, unknown>;
  const fiber = internals[fiberKey] as Fiber;
  const currentProps = internals["__reactProps$" + fiberKey.slice("__reactFiber$".length)];
  if (currentProps && fiber.alternate?.memoizedProps === currentProps) return fiber.alternate;
  return fiber;
}

function walkFibers<T>(
  element: Element,
  maxDepth: number,
  visit: (props: Props, fiber: Fiber, owner: Element) => T | undefined,
): T | undefined {
  const visited = new Set<Fiber>();
  const scan = (start: Fiber | undefined, owner: Element): T | undefined => {
    let fiber = start;
    for (let i = 0; fiber && i < maxDepth; i++, fiber = fiber.return) {
      if (visited.has(fiber)) break;
      visited.add(fiber);
      const props = fiber.memoizedProps;
      if (!props) continue;
      const hit = visit(props, fiber, owner);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const direct = scan(fiberFor(element), element);
  if (direct !== undefined) return direct;
  let cur = element.parentElement;
  for (let depth = 0; cur && depth < 12; depth++, cur = cur.parentElement) {
    const hit = scan(fiberFor(cur), cur);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

function isBlock(props: Props): props is Props & BlockSource {
  return typeof props.raw === "string" && typeof props.open === "boolean" &&
    typeof props.first === "boolean" && typeof props.id === "string" && !!props.context;
}

function blockSource(element: Element): BlockSource | undefined {
  let fiber = fiberFor(element);
  for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
    const props = fiber.memoizedProps;
    if (props && isBlock(props)) return props;
  }
}

export function betterPaseoRow(id: string | null): boolean {
  if (!id) return false;
  if (id.startsWith("better-paseo/")) return true;
  try {
    // Paseo 0.18.2 encodes plugin, item and block IDs as a JSON array.
    const key: unknown = JSON.parse(id);
    return Array.isArray(key) && key.length >= 2 && key[0] === "better-paseo";
  } catch { return false; }
}

function isExcluded(element: Element): boolean {
  if (element.closest(INPUT_ZONE)) return true;
  if (element.closest(CODE_ZONE)) return true;
  if (element.closest(UI_SKIP)) return true;
  if (element.closest(NATIVE_MATH)) return true;
  if ((element as HTMLElement).isContentEditable === true) return true;
  const doc = element.ownerDocument;
  if (doc.head && doc.head.contains(element)) return true;
  return false;
}

function checkUserProps(props: Props): boolean | undefined {
  const item = props.item as { kind?: unknown; type?: unknown } | undefined;
  if (item?.kind === "omp-user" || item?.type === "user_message") return true;
  if (typeof item?.kind === "string") return false;
  if (typeof item?.type === "string") return false;
  if (props.kind === "omp-user" || props.type === "user_message") return true;
  return undefined;
}

function isUserMessage(element: Element): boolean {
  const scope = element.closest("[data-bctlkind]");
  if (scope?.getAttribute("data-bctlkind") === "user_message") return true;
  const hit = walkFibers(element, 75, props => checkUserProps(props));
  if (hit !== undefined) return hit;
  const row = element.closest("[data-history-row-id]");
  if (row && row !== element) {
    const rowHit = walkFibers(row, 45, props => checkUserProps(props));
    if (rowHit !== undefined) return rowHit;
  }
  return false;
}

function isStreaming(element: Element): boolean {
  if (element.closest('[data-bctlstreaming="1"]')) return true;
  const hit = walkFibers(element, 45, props => {
    if (typeof props.streaming === "boolean") return props.streaming;
    const item = props.item as { data?: { phase?: unknown } } | undefined;
    if (item?.data?.phase === "streaming") return true;
    if (isBlock(props) && props.open) return true;
    return undefined;
  });
  return Boolean(hit);
}

interface EnrichedSource {
  markdown: string;
  container: Element | null;
}

function enrichedMarkdown(element: Element): EnrichedSource | undefined {
  return walkFibers(element, 45, (props, fiber, owner) => {
    if (typeof props.markdown !== "string") return undefined;
    const node = fiber.stateNode?.nodeType === 1 ? (fiber.stateNode as Element) : owner;
    return { markdown: props.markdown, container: node };
  });
}

function textNodes(root: Element): Text[] {
  const result: Text[] = [];
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) result.push(n as Text);
  return result;
}

function textNodesIn(nodes: readonly Node[]): Text[] {
  const result: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      result.push(node as Text);
      return;
    }
    if (node.nodeType !== 1) return;
    for (const child of node.childNodes) walk(child);
  };
  for (const node of nodes) walk(node);
  return result;
}

// Only change the value of an existing text node. It stays where React placed
// it, so later reconciliation can update or remove it normally.
function emptyText(text: Text): Undo {
  const before = text.data;
  text.data = "";
  return () => { if (text.data === "") text.data = before; };
}

function appendMirror(host: Element, fragment: DocumentFragment | HTMLElement, undos: Undo[]): void {
  const mirror = host.ownerDocument.createElement("span");
  mirror.setAttribute(OUTPUT, "");
  mirror.append(fragment);
  const restore = Array.from(host.childNodes).filter(node => node.nodeType === 3).map(node => emptyText(node as Text));
  host.setAttribute(SOURCE, "");
  host.append(mirror);
  undos.push(() => {
    mirror.remove();
    host.removeAttribute(SOURCE);
    restore.forEach(fn => fn());
  });
}

function replaceSliceWithMirror(
  host: Element,
  nodes: readonly Node[],
  fragment: DocumentFragment | HTMLElement,
  undos: Undo[],
): void {
  const anchor = nodes[0];
  if (!anchor) return;
  const mirror = host.ownerDocument.createElement("span");
  mirror.setAttribute(OUTPUT, "");
  mirror.append(fragment);
  const hidden: Element[] = [];
  const restoredText: Undo[] = [];
  for (const node of nodes) {
    if (node.nodeType === 3) {
      restoredText.push(emptyText(node as Text));
    } else if (node.nodeType === 1) {
      const el = node as Element;
      if (!el.matches(UI_SKIP)) {
        el.setAttribute(HIDDEN, "");
        hidden.push(el);
      }
    }
  }
  if ("before" in anchor && typeof (anchor as ChildNode).before === "function") {
    (anchor as ChildNode).before(mirror);
  } else if (typeof host.insertBefore === "function") {
    host.insertBefore(mirror, anchor);
  } else {
    host.append(mirror);
  }
  undos.push(() => {
    mirror.remove();
    for (const el of hidden) el.removeAttribute(HIDDEN);
    for (const fn of restoredText) fn();
  });
}

function renderRuns(
  host: Element,
  raw: string,
  typeset: Typeset,
  undos: Undo[],
  prefix = "",
  nodes?: readonly Node[],
  fallbackRaw?: () => string | null,
): boolean {
  const formulas = inlineFormulas(raw);
  if (!formulas.length) return false;
  // Keep host rich text, file links and handlers whenever the delimiter text
  // survived Markdown parsing intact within the original text nodes.
  let matched = 0;
  const drafts: Array<{ node: Text; mirror: HTMLElement }> = [];
  // Only the Markdown source distinguishes an escaped dollar from a real
  // delimiter when the same expression also appears literally in the prose.
  const candidates = raw.includes("\\$")
    ? []
    : (nodes ? textNodesIn(nodes) : textNodes(host));
  for (const node of candidates) {
    const parent = node.parentElement;
    if (!parent) continue;
    const code = parent.closest(CODE_ZONE);
    if (code && code !== host && host.contains(code)) continue;
    const skipped = parent.closest(UI_SKIP);
    if (skipped && skipped !== host && host.contains(skipped)) continue;
    const math = parent.closest(NATIVE_MATH);
    if (math && math !== host && host.contains(math)) continue;
    const value = node.data;
    const mirror = host.ownerDocument.createElement("span");
    let offset = 0;
    for (; matched < formulas.length; matched++) {
      const formula = formulas[matched]!;
      const at = value.indexOf(formula.raw, offset);
      if (at < 0) break;
      mirror.append(value.slice(offset, at), typeset(formula.tex, Boolean(formula.display)) ?? formula.raw);
      offset = at + formula.raw.length;
    }
    if (offset) {
      mirror.setAttribute(OUTPUT, "");
      mirror.append(value.slice(offset));
      drafts.push({ node, mirror });
    }
    if (matched === formulas.length) break;
  }
  if (matched !== formulas.length) {
    // Markdown may have eaten a backslash or treated a TeX underscore as
    // emphasis, or split multiline display math across elements. Rebuild just
    // this minimal block/cell from its source.
    let projection = renderCell(raw, host.ownerDocument, typeset);
    let renderedCount = projection.querySelectorAll("[data-paseo-latex]").length;
    if (renderedCount < formulas.length && fallbackRaw) {
      const alt = fallbackRaw();
      if (alt && alt !== raw && inlineFormulas(alt).length) {
        const altProjection = renderCell(alt, host.ownerDocument, typeset);
        const altCount = altProjection.querySelectorAll("[data-paseo-latex]").length;
        if (altCount > renderedCount) {
          projection = altProjection;
          renderedCount = altCount;
        }
      }
    }
    if (!renderedCount) return false;
    if (prefix) projection.prepend(prefix);
    if (nodes) replaceSliceWithMirror(host, nodes, projection, undos);
    else appendMirror(host, projection, undos);
    return true;
  }
  let appliedAny = false;
  for (const { node, mirror } of drafts) {
    if (!mirror.querySelector("[data-paseo-latex]")) continue;
    node.before(mirror);
    const restore = emptyText(node);
    undos.push(() => { mirror.remove(); restore(); });
    appliedAny = true;
  }
  return appliedAny;
}

interface OriginalCell { text: string }
interface OriginalTable { raw: string; header: OriginalCell[]; rows: OriginalCell[][] }

function tableSource(frame: Element): OriginalTable | undefined {
  let fiber = fiberFor(frame);
  for (let i = 0; fiber && i < 35; i++, fiber = fiber.return) {
    const token = fiber.memoizedProps?.token as (OriginalTable & { type?: unknown }) | undefined;
    if (token?.type === "table" && typeof token.raw === "string" &&
        Array.isArray(token.header) && Array.isArray(token.rows)) return token;
  }
}

function drawTable(frame: Element, typeset: Typeset, undos: Undo[]): void {
  const original = tableSource(frame);
  if (!original || !inlineFormulas(original.raw).length) return;
  const table = projectTable(original.raw);
  if (!table) return;
  const rows = [table.header, ...table.rows];
  const originalRows = [original.header, ...original.rows];
  const cells = [...frame.querySelectorAll(CELL)].filter(cell => cell.closest(TABLE) === frame);
  if (cells.length !== rows.length * table.header.length) return;
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.some(cell => inlineFormulas(cell).length)) continue;
    for (const [column, source] of row.entries()) {
      const cell = cells[rowIndex * row.length + column]!;
      if (originalRows[rowIndex]?.[column]?.text === source) {
        renderRuns(cell, source, typeset, undos);
        continue;
      }
      // A malformed original row may have lost the remainder of a math cell
      // AND the next column. Restore every affected cell from the same raw row.
      const run = renderCell(source, frame.ownerDocument, typeset);
      if (!run.querySelector("[data-paseo-latex]") && run.textContent === cell.textContent) continue;
      appendMirror(cell, run, undos);
    }
  }
}

function drawProse(block: Element, raw: string, typeset: Typeset, undos: Undo[]): void {
  const seen = new Set<Element>();
  const displays = nestedDisplays(raw);
  for (const node of textNodes(block)) {
    const element = node.parentElement;
    if (!element || element.closest(TABLE)) continue;
    let fiber = fiberFor(element);
    let host: Element | undefined;
    for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
      if (fiber.stateNode?.nodeType === 1) host = fiber.stateNode as Element;
      const props = fiber.memoizedProps;
      if (!props || isBlock(props)) break;
      if (!host || !props.context || (!Array.isArray(props.tokens) && typeof props.text !== "string")) continue;
      if (seen.has(host) || !block.contains(host)) break;
      seen.add(host);
      if (Array.isArray(props.tokens)) {
        const runs = props.tokens as Array<{ raw?: unknown }>;
        if (!runs.every(token => typeof token.raw === "string")) break;
        const markdown = runs.map(token => token.raw).join("");
        const display = displayFormula(markdown);
        if (display && displays.has(display)) {
          const formula = typeset(display, true);
          if (formula) appendMirror(host, formula, undos);
        } else renderRuns(host, markdown, typeset, undos, typeof props.prefix === "string" ? props.prefix : "");
      } else if (typeof props.text === "string" && displays.has(props.text) && host.hasAttribute("data-pmono")) {
        // Better Paseo renders a nested math token as one source-only prose node.
        const formula = typeset(props.text, true);
        if (formula) appendMirror(host, formula, undos);
      }
      break;
    }
  }
}

interface InlineTarget {
  host: Element;
  nodes?: Node[];
}

function isNestedBlockNode(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return el.matches(NESTED_BLOCK) || Boolean(el.querySelector(NESTED_BLOCK));
}

function singleSpanHost(nodes: readonly Node[]): Element | null {
  let candidate: Element | null = null;
  for (const node of nodes) {
    if (node.nodeType === 3) {
      if ((node as Text).data.trim()) return null;
      continue;
    }
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (el.matches(UI_SKIP)) continue;
    if (candidate || el.tagName.toLowerCase() !== "span" || el.matches(CODE_ZONE)) return null;
    candidate = el;
  }
  return candidate;
}

function inlineTargets(block: Element): InlineTarget[] {
  const children = Array.from(block.childNodes);
  if (!children.some(isNestedBlockNode)) {
    if (block.tagName.toLowerCase() === "li" || block.hasAttribute("data-enrm-admonition-type")) {
      const span = singleSpanHost(children);
      if (span) return [{ host: span }];
    }
    return [{ host: block }];
  }
  const targets: InlineTarget[] = [];
  let slice: Node[] = [];
  const flushSlice = () => {
    const meaningful = slice.some(node =>
      (node.nodeType === 3 && Boolean((node as Text).data.trim())) ||
      (node.nodeType === 1 && !(node as Element).matches(UI_SKIP)));
    if (meaningful) {
      const span = singleSpanHost(slice);
      if (span) targets.push({ host: span });
      else targets.push({ host: block, nodes: slice });
    }
    slice = [];
  };
  for (const child of children) {
    if (isNestedBlockNode(child)) flushSlice();
    else slice.push(child);
  }
  flushSlice();
  return targets;
}

function nodesContain(nodes: readonly Node[], selector: string): boolean {
  for (const node of nodes) {
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (el.matches(selector) || el.querySelector(selector)) return true;
  }
  return false;
}

function drawNativeBlock(block: Element, typeset: Typeset, undos: Undo[], pendingStreaming?: Set<Element>): void {
  if (isExcluded(block) || isUserMessage(block)) return;
  if (isStreaming(block)) {
    pendingStreaming?.add(block);
    return;
  }
  for (const { host, nodes } of inlineTargets(block)) {
    if (isExcluded(host)) continue;
    if (nodes ? nodesContain(nodes, NATIVE_MATH) : Boolean(host.querySelector(NATIVE_MATH))) continue;
    const targetNodes = nodes ?? Array.from(host.childNodes);
    let plainText = "";
    for (const node of targetNodes) plainText += plainTextSkippingIgnored(node);
    const enriched = enrichedMarkdown(host);
    if (enriched && /\$|\\[([]/.test(enriched.markdown)) {
      const matchedRaw = matchMarkdownBlock(enriched.markdown, plainText);
      if (matchedRaw !== null) {
        if (!/\$|\\[([]/.test(matchedRaw)) continue;
        const display = displayFormula(matchedRaw);
        if (display) {
          const formula = typeset(display, true);
          if (formula) {
            if (nodes) replaceSliceWithMirror(host, nodes, formula, undos);
            else appendMirror(host, formula, undos);
          }
          continue;
        }
        renderRuns(host, matchedRaw, typeset, undos, "", nodes);
        continue;
      }
    }
    if (!/\$|\\[([]/.test(plainText)) continue;
    const raw = nodes ? extractNodesMarkdown(nodes, true, "_") : extractDomMarkdown(host, "_");
    const hasEm = nodes ? nodesContain(nodes, "em, i") : Boolean(host.querySelector("em, i"));
    const display = displayFormula(raw);
    if (display) {
      let formula = typeset(display, true);
      if (!formula && hasEm) {
        const alt = nodes ? extractNodesMarkdown(nodes, true, "*") : extractDomMarkdown(host, "*");
        const altDisplay = displayFormula(alt);
        if (altDisplay) formula = typeset(altDisplay, true);
      }
      if (formula) {
        if (nodes) replaceSliceWithMirror(host, nodes, formula, undos);
        else appendMirror(host, formula, undos);
      }
      continue;
    }
    renderRuns(
      host,
      raw,
      typeset,
      undos,
      "",
      nodes,
      hasEm
        ? () => (nodes ? extractNodesMarkdown(nodes, true, "*") : extractDomMarkdown(host, "*"))
        : undefined,
    );
  }
}

function drawNativeTable(table: Element, typeset: Typeset, undos: Undo[], pendingStreaming?: Set<Element>): void {
  if (isExcluded(table) || isUserMessage(table)) return;
  if (isStreaming(table)) {
    pendingStreaming?.add(table);
    return;
  }
  const trs = [...table.querySelectorAll("tr")].filter(tr => tr.closest("table") === table);
  if (!trs.length) return;
  const rowCells = trs.map(tr => [...tr.querySelectorAll("th, td")].filter(cell => cell.closest("table") === table));
  const width = rowCells[0]?.length ?? 0;
  if (!width) return;

  const enriched = enrichedMarkdown(table);
  if (enriched && /\$|\\[([]/.test(enriched.markdown)) {
    const parsedTables = markdownTables(enriched.markdown);
    if (parsedTables.length) {
      const containerTables: Element[] = enriched.container
        ? [...enriched.container.querySelectorAll("table")].filter(t => !t.closest(SURFACE))
        : [];
      const tableIndex = containerTables.indexOf(table);
      const shaped = parsedTables.filter(t => t.header.length === width && 1 + t.rows.length === rowCells.length);
      const indexed = tableIndex >= 0 ? parsedTables[tableIndex] : undefined;
      const projected = (indexed && indexed.header.length === width && 1 + indexed.rows.length === rowCells.length)
        ? indexed
        : shaped.length === 1
          ? shaped[0]
          : undefined;
      if (projected) {
        const allRows = [projected.header, ...projected.rows];
        for (const [rowIndex, row] of allRows.entries()) {
          if (!row.some(cell => inlineFormulas(cell).length)) continue;
          const cells = rowCells[rowIndex]!;
          for (const [column, source] of row.entries()) {
            const cell = cells[column];
            if (!cell || isExcluded(cell) || cell.querySelector(NATIVE_MATH)) continue;
            if (inlineFormulas(source).length) {
              renderRuns(cell, source, typeset, undos);
            } else {
              const run = renderCell(source, table.ownerDocument, typeset);
              if ((run.textContent ?? "").trim() !== (cell.textContent ?? "").trim()) {
                appendMirror(cell, run, undos);
              }
            }
          }
        }
        return;
      }
    }
  }

  for (const cells of rowCells) {
    for (const cell of cells) {
      if (isExcluded(cell) || cell.querySelector(NATIVE_MATH)) continue;
      drawNativeBlock(cell, typeset, undos, pendingStreaming);
    }
  }
}

function drawNativeContainer(
  container: Element,
  typeset: Typeset,
  undos: Undo[],
  tables: boolean,
  pendingStreaming?: Set<Element>,
): void {
  if (isExcluded(container) || isUserMessage(container)) return;
  if (isStreaming(container)) {
    pendingStreaming?.add(container);
    return;
  }
  if (container.tagName.toLowerCase() === "table") {
    if (tables) drawNativeTable(container, typeset, undos, pendingStreaming);
    return;
  }
  const semantic = [...container.querySelectorAll(NATIVE_UNIT)];
  if (!semantic.length) {
    drawNativeBlock(container, typeset, undos, pendingStreaming);
    return;
  }
  const seen = new Set<Element>();
  for (const el of semantic) {
    if (seen.has(el)) continue;
    const outerTable = el.closest("table");
    if (outerTable && outerTable !== el && container.contains(outerTable)) continue;
    seen.add(el);
    if (el.tagName.toLowerCase() === "table") {
      if (tables) drawNativeTable(el, typeset, undos, pendingStreaming);
    } else {
      drawNativeBlock(el, typeset, undos, pendingStreaming);
    }
  }
  // Also handle any direct inline content on the container itself outside nested blocks.
  if (inlineTargets(container).length) {
    drawNativeBlock(container, typeset, undos, pendingStreaming);
  }
}

function drawSurface(
  surface: Element,
  typeset: Typeset,
  undos: Undo[],
  tables: boolean,
  pendingStreaming: Set<Element>,
): void {
  if (surface.parentElement?.closest(SURFACE)) return;
  if (isExcluded(surface) || isUserMessage(surface)) return;
  if (isStreaming(surface)) {
    pendingStreaming.add(surface);
    return;
  }
  const blocks = Array.from(surface.children);
  if (!blocks.length) {
    drawNativeBlock(surface, typeset, undos, pendingStreaming);
    return;
  }
  let anyBlockSource = false;
  for (const block of blocks) {
    if (blockSource(block)) {
      anyBlockSource = true;
      break;
    }
  }
  if (!anyBlockSource) {
    drawNativeContainer(surface, typeset, undos, tables, pendingStreaming);
    return;
  }
  for (const block of blocks) {
    if (isExcluded(block) || block.querySelector(NATIVE_MATH)) continue;
    const source = blockSource(block);
    if (!source) {
      drawNativeContainer(block, typeset, undos, tables, pendingStreaming);
      continue;
    }
    if (source.open) {
      pendingStreaming.add(block);
      continue;
    }
    if (!/\$|\\[([]/.test(source.raw) || /^\s*(?:`{3,}|~{3,})/.test(source.raw)) continue;
    const display = displayFormula(source.raw);
    if (display) {
      const formula = typeset(display, true);
      if (formula) appendMirror(block.matches(BLOCK) ? block.firstElementChild ?? block : block, formula, undos);
      continue;
    }
    if (tables) {
      for (const frame of block.querySelectorAll(TABLE)) drawTable(frame, typeset, undos);
    }
    const before = undos.length;
    drawProse(block, source.raw, typeset, undos);
    if (undos.length === before && inlineFormulas(source.raw).length && !block.querySelector(TABLE)) {
      drawNativeContainer(block, typeset, undos, tables, pendingStreaming);
    }
  }
}

function outermostSurface(el: Element): Element | null {
  const first = el.closest(SURFACE);
  if (!first) return null;
  let cur: Element = first;
  while (cur.parentElement) {
    const upper: Element | null = cur.parentElement.closest(SURFACE);
    if (!upper) break;
    cur = upper;
  }
  return cur;
}

function closestUnit(el: Element | null): Element | null {
  if (!el) return null;
  const surface = outermostSurface(el);
  if (surface) return surface;
  const table = el.closest("table");
  if (table && !table.closest(SURFACE)) return table;
  const unit = el.closest(NATIVE_UNIT);
  if (unit && !unit.closest(SURFACE)) {
    const outerTable = unit.closest("table");
    return outerTable && !outerTable.closest(SURFACE) ? outerTable : unit;
  }
  return null;
}

/** Observe Better Paseo and Paseo native Markdown surfaces. React keeps ownership of all of its nodes. */
export function observeBetterPaseo(document: Document, typeset: Typeset, tables: () => boolean) {
  const view = document.defaultView;
  if (!view || !document.documentElement) return { refresh() {}, stop() {} };
  const style = document.createElement("style");
  style.textContent =
    `[${SOURCE}] > :not([${OUTPUT}]) { display: none !important; }\n` +
    `[${HIDDEN}] { display: none !important; }`;
  document.head.append(style);

  const applied = new Map<Element, Undo[]>();
  const dirty = new Set<Element>();
  const pendingStreaming = new Set<Element>();
  let frame: number | undefined;
  let streamTimer: unknown;
  let stopped = false;

  const scheduleTimer = (cb: () => void, ms: number): unknown =>
    typeof view.setTimeout === "function" ? view.setTimeout(cb, ms) : globalThis.setTimeout(cb, ms);
  const cancelTimer = (id: unknown): void => {
    if (typeof view.clearTimeout === "function") view.clearTimeout(id as number);
    else globalThis.clearTimeout(id as ReturnType<typeof setTimeout>);
  };

  function stopStreamPoll() {
    if (streamTimer !== undefined) {
      cancelTimer(streamTimer);
      streamTimer = undefined;
    }
  }

  function drainPendingStreaming(): boolean {
    let woken = false;
    for (const target of [...pendingStreaming]) {
      if (!target.isConnected) {
        pendingStreaming.delete(target);
      } else if (!isStreaming(target)) {
        pendingStreaming.delete(target);
        dirty.add(closestUnit(target) ?? target);
        woken = true;
      }
    }
    return woken;
  }

  function syncStreamPoll() {
    if (stopped || !pendingStreaming.size) {
      stopStreamPoll();
      return;
    }
    if (streamTimer === undefined) {
      streamTimer = scheduleTimer(pollStreaming, STREAM_POLL_MS);
    }
  }

  function pollStreaming() {
    streamTimer = undefined;
    if (stopped) return;
    const woken = drainPendingStreaming();
    if (woken || [...applied.keys()].some(unit => !unit.isConnected)) {
      flush();
    } else {
      syncStreamPoll();
    }
  }

  function collect(root: Element) {
    const surface = outermostSurface(root);
    if (surface) {
      dirty.add(surface);
      return;
    }
    if (root.matches(SURFACE)) {
      dirty.add(root);
      return;
    }
    for (const s of root.querySelectorAll(SURFACE)) {
      if (!s.parentElement?.closest(SURFACE)) dirty.add(s);
    }
    const enclosing = closestUnit(root);
    if (enclosing) dirty.add(enclosing);
    for (const el of root.querySelectorAll(NATIVE_UNIT)) {
      if (el.closest(SURFACE)) continue;
      const outerTable = el.closest("table");
      if (outerTable && outerTable !== el) continue;
      dirty.add(el);
    }
  }

  function restore(unit: Element) {
    for (const undo of applied.get(unit) ?? []) undo();
    applied.delete(unit);
  }

  const observer = new view.MutationObserver(records => {
    if (stopped) return;
    for (const mutation of records) {
      const target = mutation.target.nodeType === 1
        ? (mutation.target as Element)
        : mutation.target.parentElement;
      if (target) {
        const unit = closestUnit(target);
        if (unit) dirty.add(unit);
        else if (mutation.type === "attributes") collect(target);
      }
      for (const node of mutation.addedNodes) {
        if (node.nodeType === 1) collect(node as Element);
        else if (node.nodeType === 3 && target) {
          const unit = closestUnit(target);
          if (unit) dirty.add(unit);
        }
      }
    }
    drainPendingStreaming();
    syncStreamPoll();
    if (dirty.size || [...applied.keys()].some(unit => !unit.isConnected)) schedule();
  });

  const watch = () => {
    if (stopped) return;
    observer.observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: [
        "data-bctlstreaming",
        "data-bctlkind",
        "data-history-row-id",
        "data-message-text",
        "data-enrm-admonition-type",
        "contenteditable",
      ],
    });
  };

  function drawUnit(unit: Element, undos: Undo[], renderTables: boolean): void {
    if (unit.matches(SURFACE)) {
      if (isExcluded(unit) || isUserMessage(unit)) return;
      if (isStreaming(unit)) { pendingStreaming.add(unit); return; }
      drawSurface(unit, typeset, undos, renderTables, pendingStreaming);
      return;
    }
    if (unit.closest(SURFACE)) return;
    if (isExcluded(unit) || isUserMessage(unit)) return;
    if (isStreaming(unit)) { pendingStreaming.add(unit); return; }
    if (unit.tagName.toLowerCase() === "table") {
      if (renderTables) drawNativeTable(unit, typeset, undos, pendingStreaming);
      return;
    }
    if (unit.closest("table")) return;
    drawNativeBlock(unit, typeset, undos, pendingStreaming);
  }

  function flush() {
    if (frame !== undefined) {
      view!.cancelAnimationFrame(frame);
      frame = undefined;
    }
    if (stopped) return;
    observer.disconnect();
    try {
      for (const unit of [...applied.keys()]) {
        if (!unit.isConnected) restore(unit);
      }
      for (const unit of [...pendingStreaming]) {
        if (!unit.isConnected) pendingStreaming.delete(unit);
      }
      const toDraw = new Set<Element>(dirty);
      dirty.clear();
      // Pass 1: restore all dirty units (and any applied descendants/ancestors)
      // so stale mirrors never interfere with extraction or nested-block checks.
      for (const unit of [...toDraw]) {
        restore(unit);
        for (const existing of [...applied.keys()]) {
          if (unit.contains(existing) || existing.contains(unit)) {
            restore(existing);
            toDraw.add(existing);
          }
        }
      }
      const renderTables = tables();
      // Pass 2: render connected units.
      for (const unit of toDraw) {
        if (stopped) break;
        if (!unit.isConnected) continue;
        const undos: Undo[] = [];
        try { drawUnit(unit, undos, renderTables); }
        catch { for (const undo of undos.splice(0)) undo(); }
        if (undos.length) applied.set(unit, undos);
      }
    } finally {
      if (!stopped) {
        watch();
        syncStreamPoll();
      }
    }
  }

  function schedule() {
    if (stopped) return;
    frame ??= view!.requestAnimationFrame(() => {
      frame = undefined;
      flush();
    });
  }

  function cleanup() {
    if (stopped) return;
    stopped = true;
    stopStreamPoll();
    observer.disconnect();
    if (frame !== undefined) {
      view!.cancelAnimationFrame(frame);
      frame = undefined;
    }
    for (const unit of [...applied.keys()]) restore(unit);
    dirty.clear();
    pendingStreaming.clear();
    style.remove();
  }

  try {
    collect(document.body ?? document.documentElement);
    flush();
  } catch (error) {
    cleanup();
    throw error;
  }

  return {
    refresh() {
      if (stopped) return;
      for (const unit of applied.keys()) dirty.add(unit);
      for (const target of pendingStreaming) dirty.add(closestUnit(target) ?? target);
      pendingStreaming.clear();
      stopStreamPoll();
      collect(document.body ?? document.documentElement);
      schedule();
    },
    stop: cleanup,
  };
}
