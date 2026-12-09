import { Lexer, Marked, type Token } from "marked";

export interface Formula {
  start: number;
  end: number;
  tex: string;
  raw: string;
  display?: boolean;
}

export type Typeset = (tex: string, display: boolean) => HTMLElement | null;

function escaped(text: string, at: number): boolean {
  let i = at;
  while (i > 0 && text[i - 1] === "\\") i--;
  return (at - i) % 2 !== 0;
}

function formulaAt(text: string, start: number, dollar: boolean): Formula | null {
  const body = start + (dollar ? 1 : 2);
  if (dollar && /\s/.test(text[body] ?? "")) return null;
  const close = dollar ? "$" : "\\)";
  for (let i = body; i < text.length && i - body < 16000; i++) {
    if (text[i] === "\n" || text[i] === "\r" || text[i] === "`") return null;
    if (!text.startsWith(close, i) || escaped(text, i)) continue;
    if (dollar && (/\s/.test(text[i - 1]!) || /[\d$]/.test(text[i + 1] ?? ""))) return null;
    const tex = text.slice(body, i).trim();
    const end = i + close.length;
    return tex ? { start, end, tex, raw: text.slice(start, end), display: false } : null;
  }
  return null;
}

function displayFormulaAt(
  text: string,
  start: number,
  doubleDollar: boolean,
): { formula: Formula | null; skipTo?: number } {
  const body = start + 2;
  const close = doubleDollar ? "$$" : "\\]";
  for (let i = body; i < text.length && i - body < 16000; i++) {
    if (text[i] === "\n" && /^ {0,3}(?:`{3,}|~{3,})/.test(text.slice(i + 1))) return { formula: null };
    if (!text.startsWith(close, i) || escaped(text, i)) continue;
    const tex = text.slice(body, i).trim();
    const end = i + 2;
    return tex
      ? { formula: { start, end, tex, raw: text.slice(start, end), display: true } }
      : { formula: null, skipTo: end };
  }
  return { formula: null };
}

function endOfLinkDestination(text: string, start: number): number {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\n") break;
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === "(") depth++;
    if (text[i] === ")" && --depth === 0) return i + 1;
  }
  return start;
}

const SCAN_MARKERS = /`+|~{3,}|\$+|\\(?:\(|\[)|\]\(|<\/?[a-zA-Z][^<>\n]*>/g;

function skipNonMathMarker(text: string, marker: string, index: number, lastIndex: number): number | null {
  if ((marker[0] === "`" || marker[0] === "~") && marker.length >= 3) {
    const lineStart = text.lastIndexOf("\n", index - 1) + 1;
    const lineEnd = text.indexOf("\n", lastIndex);
    const info = text.slice(lastIndex, lineEnd < 0 ? undefined : lineEnd);
    if (/^ {0,3}$/.test(text.slice(lineStart, index)) && (marker[0] === "~" || !info.includes("`"))) {
      const closers = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/gm;
      closers.lastIndex = lineEnd < 0 ? text.length : lineEnd + 1;
      for (let end = closers.exec(text); end; end = closers.exec(text)) {
        if (end[1]!.startsWith(marker)) return closers.lastIndex;
      }
      return text.length;
    }
  }
  if (marker.startsWith("`")) {
    const runs = /`+/g;
    runs.lastIndex = lastIndex;
    for (let r = runs.exec(text); r; r = runs.exec(text)) {
      if (r[0] === marker) return runs.lastIndex;
    }
    return lastIndex;
  }
  if (marker === "](") return endOfLinkDestination(text, lastIndex);
  if (marker.startsWith("<")) {
    const rawTag = /^<(code|pre|script|style|textarea)(?=[\s>])/i.exec(marker)?.[1];
    if (rawTag) {
      const closer = new RegExp("</" + rawTag + "\\s*>", "ig");
      closer.lastIndex = lastIndex;
      return closer.exec(text) ? closer.lastIndex : text.length;
    }
    return lastIndex;
  }
  return null;
}

/** Offsets refer to the original Markdown and include both delimiters. */
export function inlineFormulas(text: string): Formula[] {
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return [];
  const result: Formula[] = [];
  const markers = new RegExp(SCAN_MARKERS.source, "g");
  for (let m = markers.exec(text); m; m = markers.exec(text)) {
    const marker = m[0];
    if (escaped(text, m.index)) continue;
    const skipped = skipNonMathMarker(text, marker, m.index, markers.lastIndex);
    if (skipped !== null) {
      markers.lastIndex = skipped;
      continue;
    }
    if (marker === "$$" || marker === "\\[") {
      const { formula, skipTo } = displayFormulaAt(text, m.index, marker === "$$");
      if (formula) {
        result.push(formula);
        markers.lastIndex = formula.end;
      } else if (skipTo !== undefined) {
        markers.lastIndex = skipTo;
      }
      continue;
    }
    if (marker !== "$" && marker !== "\\(") continue;
    const formula = formulaAt(text, m.index, marker === "$");
    if (formula) {
      result.push(formula);
      markers.lastIndex = formula.end;
    }
  }
  return result;
}

function openMathState(text: string): "$$" | "\\[" | "\\(" | "$" | null {
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return null;
  const markers = new RegExp(SCAN_MARKERS.source, "g");
  for (let m = markers.exec(text); m; m = markers.exec(text)) {
    const marker = m[0];
    if (escaped(text, m.index)) continue;
    const skipped = skipNonMathMarker(text, marker, m.index, markers.lastIndex);
    if (skipped !== null) {
      markers.lastIndex = skipped;
      continue;
    }
    if (marker === "$$" || marker === "\\[") {
      const { formula, skipTo } = displayFormulaAt(text, m.index, marker === "$$");
      if (formula) {
        markers.lastIndex = formula.end;
        continue;
      }
      if (skipTo !== undefined) {
        markers.lastIndex = skipTo;
        continue;
      }
      return marker;
    }
    if (marker === "\\(") {
      const formula = formulaAt(text, m.index, false);
      if (formula) {
        markers.lastIndex = formula.end;
        continue;
      }
      if (!/[\n\r`]/.test(text.slice(m.index + 2))) return "\\(";
      continue;
    }
    if (marker === "$") {
      const formula = formulaAt(text, m.index, true);
      if (formula) {
        markers.lastIndex = formula.end;
        continue;
      }
      const rest = text.slice(m.index + 1);
      const hasLaterDollar = /(?:^|[^\\])(?:\\\\)*\$/.test(rest);
      if (!hasLaterDollar && (rest === "" || (!/^\s/.test(rest) && !/[\n\r`]/.test(rest) &&
          !/^\d+(?:,\d{3})*(?:\.\d+)?(?:\s|$|[.,;:!?])(?![\s\S]*[\\^{}=+\-*/<>|])/.test(rest)))) {
        return "$";
      }
    }
  }
  return null;
}

export function displayFormula(raw: string): string | null {
  const source = raw.trim();
  const close = source.startsWith("$$") ? "$$" : source.startsWith("\\[") ? "\\]" : "";
  if (!close || !source.endsWith(close)) return null;
  for (let i = source.indexOf(close, 2); i >= 0; i = source.indexOf(close, i + 1)) {
    if (escaped(source, i)) continue;
    return i === source.length - 2 ? source.slice(2, i).trim() || null : null;
  }
  return null;
}

// The Markdown lexer removes list indentation and quote markers before it
// offers a block token. Code spans and fenced examples keep their own tokens.
const displayLexer = new Marked({ extensions: [{
  name: "kitDisplayMath",
  level: "block",
  start(source) {
    const match = /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(source);
    return match ? match.index + Number(match[0].startsWith("\n")) : undefined;
  },
  tokenizer(source) {
    const raw = /^ {0,3}(?:\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\])[ \t]*(?:\r?\n+|$)/.exec(source)?.[0];
    const tex = raw && displayFormula(raw);
    if (tex) return { type: "kitDisplayMath", raw, tex };
  },
}] });

export function nestedDisplays(markdown: string): Set<string> {
  const found = new Set<string>();
  if (!markdown.includes("$$") && !markdown.includes("\\[")) return found;
  displayLexer.walkTokens(displayLexer.lexer(markdown), token => {
    if (token.type === "kitDisplayMath") found.add(token.tex);
  });
  return found;
}

function splitRow(line: string, math: readonly Formula[]): string[] {
  const cells: string[] = [];
  let start = 0;
  let formulaIndex = 0;
  for (let i = 0; i < line.length; i++) {
    if (i === math[formulaIndex]?.start) {
      i = math[formulaIndex++]!.end - 1;
    } else if (line[i] === "|" && !escaped(line, i)) {
      cells.push(line.slice(start, i).trim());
      start = i + 1;
    }
  }
  cells.push(line.slice(start).trim());
  if (line.startsWith("|")) cells.shift();
  if (start === line.length && line.endsWith("|")) cells.pop();
  return cells;
}

function tableCells(raw: string, width: number): string[] {
  const line = raw.trim();
  const ordinary = splitRow(line, []);
  // A complete, correctly sized row can have literal dollars in neighboring cells.
  if (ordinary.length === width || !line.includes("|")) return ordinary;
  return splitRow(line, inlineFormulas(line));
}

/** Read an original GFM table before the host's Markdown lexer has discarded surplus cells. */
export function projectTable(raw: string): { header: string[]; rows: string[][] } | null {
  const lines = raw.trim().split(/\r?\n/);
  if (lines.length < 2 || !lines[0]!.includes("|")) return null;
  const delimiter = splitRow(lines[1]!.trim(), []);
  if (!delimiter.length || !delimiter.every(cell => /^:?-+:?$/.test(cell))) return null;
  const header = tableCells(lines[0]!, delimiter.length);
  if (header.length !== delimiter.length) return null;
  const rows: string[][] = [];
  for (const line of lines.slice(2)) {
    if (!line.trim()) break;
    const cells = tableCells(line, header.length);
    // GFM pads short rows and ignores surplus columns.
    rows.push(header.map((_, index) => cells[index] ?? ""));
  }
  return { header, rows };
}

export function markdownTables(markdown: string): Array<{ header: string[]; rows: string[][] }> {
  if (!markdown.includes("|")) return [];
  const lines = markdown.split(/\r?\n/);
  const result: Array<{ header: string[]; rows: string[][] }> = [];
  let fence = "";
  const stripQuote = (s: string) => s.replace(/^(?:\s*>\s?)+/, "").trim();
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/.test(rawLine)) {
        fence = "";
      }
      continue;
    }
    if (fence) continue;
    const next = lines[i + 1];
    const headerLine = stripQuote(rawLine);
    if (!next || !headerLine.includes("|")) continue;
    const delimLine = stripQuote(next);
    const delim = splitRow(delimLine, []);
    if (!delim.length || !delim.every(cell => /^:?-+:?$/.test(cell))) continue;
    const blockLines = [headerLine, delimLine];
    let j = i + 2;
    for (; j < lines.length; j++) {
      const rowRaw = lines[j]!;
      if (/^ {0,3}(?:`{3,}|~{3,})/.test(rowRaw)) break;
      const rowLine = stripQuote(rowRaw);
      if (!rowLine || !rowLine.includes("|")) break;
      blockLines.push(rowLine);
    }
    const projected = projectTable(blockLines.join("\n"));
    if (projected) result.push(projected);
    i = j - 1;
  }
  return result;
}

function normalizeForMatch(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)\n]*\)/g, "$1")
    .replace(/[\\*_~`\s]+/g, "");
}

function collectMarkdownBlocks(tokens: readonly Token[], out: string[]): void {
  for (const token of tokens) {
    if (token.type === "paragraph" || token.type === "heading" || token.type === "text") {
      if (typeof token.text === "string" && token.text.trim()) out.push(token.text);
    } else if (token.type === "blockquote" && Array.isArray(token.tokens)) {
      collectMarkdownBlocks(token.tokens, out);
    } else if (token.type === "list" && Array.isArray(token.items)) {
      for (const item of token.items) {
        if (Array.isArray(item.tokens)) collectMarkdownBlocks(item.tokens, out);
        else if (typeof item.text === "string" && item.text.trim()) out.push(item.text);
      }
    }
  }
}

export function matchMarkdownBlock(markdown: string, domText: string): string | null {
  const trimmedDom = domText.trim();
  if (!trimmedDom) return null;
  const target = normalizeForMatch(trimmedDom);
  if (!target) return null;
  const prefixMatch = /^(\s*(?:\d+[.)]|[-*+])\s+)/.exec(domText);
  const strippedTarget = prefixMatch ? normalizeForMatch(domText.slice(prefixMatch[1]!.length)) : "";
  const candidates: string[] = [];
  collectMarkdownBlocks(Lexer.lex(markdown, { gfm: true }), candidates);
  let matched: string | null = null;
  for (const candidate of candidates) {
    const key = normalizeForMatch(candidate);
    if (!key) continue;
    if (key === target) {
      if (matched !== null && matched !== candidate) return null;
      matched = candidate;
    } else if (prefixMatch && strippedTarget && key === strippedTarget) {
      const prefixed = prefixMatch[1]! + candidate;
      if (matched !== null && matched !== prefixed) return null;
      matched = prefixed;
    }
  }
  return matched;
}

const EXTRACT_SKIP =
  '[data-pbl-output], [data-paseo-markdown-ignore="true"], [aria-hidden="true"], button, [role="button"], svg, script, style';
const EXTRACT_CODE = 'code, [data-paseo-markdown-tag="code"]';
const EXTRACT_PRE = 'pre, [data-paseo-markdown-tag="pre"]';

function wrapInlineCode(text: string): string {
  const runs = text.match(/`+/g);
  const max = runs ? Math.max(...runs.map(run => run.length)) : 0;
  const fence = "`".repeat(max + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return fence + pad + text + pad + fence;
}

export function plainTextSkippingIgnored(node: Node): string {
  if (node.nodeType === 3) return (node as Text).data;
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (el.matches(EXTRACT_SKIP)) return "";
  if (el.tagName.toLowerCase() === "br") return "\n";
  let out = "";
  for (const child of el.childNodes) out += plainTextSkippingIgnored(child);
  return out;
}

function leadingTextAfter(nodes: readonly Node[], startIndex: number, fallback: string): string {
  for (let i = startIndex; i < nodes.length; i++) {
    const text = plainTextSkippingIgnored(nodes[i]!);
    if (text) return text.slice(0, 4);
  }
  return fallback;
}

export function extractNodesMarkdown(
  nodes: readonly Node[],
  blockHasMath: boolean,
  mathEm: "_" | "*" = "_",
): string {
  const state = { out: "" };

  function visit(list: readonly Node[], afterText: string): void {
    for (let i = 0; i < list.length; i++) {
      const node = list[i]!;
      if (node.nodeType === 3) {
        state.out += (node as Text).data;
        continue;
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      if (el.matches(EXTRACT_SKIP)) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === "br") {
        state.out += "\n";
        continue;
      }
      if (el.matches(EXTRACT_PRE)) {
        const text = el.textContent ?? "";
        state.out += "\n```\n" + text + "\n```\n";
        continue;
      }
      if (el.matches(EXTRACT_CODE)) {
        state.out += wrapInlineCode(el.textContent ?? "");
        continue;
      }
      const nextText = leadingTextAfter(list, i + 1, afterText);
      if (tag === "em" || tag === "i") {
        const innerText = plainTextSkippingIgnored(el);
        if (!innerText && !el.querySelector("br")) continue;
        const open = openMathState(state.out);
        const inMath = open !== null || (blockHasMath && (/[\\^{}]$/.test(state.out) || /^[\\^{}]/.test(nextText)));
        let delim: "_" | "*" = "*";
        if (inMath) {
          if (mathEm === "*" || /(?:\^|\^\{)$/.test(state.out) || /^[\s}]*(?:\$|\})/.test(innerText) || innerText.endsWith("^")) {
            delim = "*";
          } else {
            delim = "_";
          }
        }
        state.out += delim;
        visit(Array.from(el.childNodes), nextText);
        state.out += delim;
        continue;
      }
      if (tag === "strong" || tag === "b") {
        const innerText = plainTextSkippingIgnored(el);
        if (!innerText && !el.querySelector("br")) continue;
        state.out += "**";
        visit(Array.from(el.childNodes), nextText);
        state.out += "**";
        continue;
      }
      if (tag === "del" || tag === "s") {
        const innerText = plainTextSkippingIgnored(el);
        if (!innerText && !el.querySelector("br")) continue;
        state.out += "~~";
        visit(Array.from(el.childNodes), nextText);
        state.out += "~~";
        continue;
      }
      if (tag === "a") {
        const href = el.getAttribute("href") ?? "";
        const innerText = plainTextSkippingIgnored(el);
        const open = openMathState(state.out);
        if (!open && /^(?:https?:\/\/|mailto:)/i.test(href) && !/[)\n\r]/.test(href) && !/[\]\n\r]/.test(innerText)) {
          state.out += "[";
          visit(Array.from(el.childNodes), "]");
          state.out += "](" + href + ")";
          continue;
        }
      }
      visit(Array.from(el.childNodes), nextText);
    }
  }

  visit(nodes, "");
  return state.out;
}

export function extractDomMarkdown(block: Element, mathEm: "_" | "*" = "_"): string {
  const nodes = Array.from(block.childNodes);
  let plain = "";
  for (const node of nodes) plain += plainTextSkippingIgnored(node);
  return extractNodesMarkdown(nodes, /\$|\\[([]/.test(plain), mathEm);
}

const namedEntities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][\da-fA-F]+|#\d+|[a-z]+);/g, (entity, body: string) => {
    if (!body.startsWith("#")) return Object.hasOwn(namedEntities, body) ? namedEntities[body]! : entity;
    const hex = /^#x/i.test(body);
    const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : entity;
  });
}

/** Mask TeX before lexing bold/italic text. Append only DOM nodes we create. */
export function renderCell(markdown: string, document: Document, typeset: Typeset): DocumentFragment {
  const math = inlineFormulas(markdown);
  let marker = "\uE000";
  while (markdown.includes(marker)) marker += "\uE000";
  let at = 0;
  let masked = "";
  math.forEach((formula, i) => {
    masked += markdown.slice(at, formula.start) + marker + i + marker;
    at = formula.end;
  });
  masked += markdown.slice(at);

  function appendText(parent: ParentNode, text: string): void {
    const pattern = new RegExp(marker + "(\\d+)" + marker, "g");
    let start = 0;
    for (const match of text.matchAll(pattern)) {
      const formula = math[Number(match[1])];
      if (!formula) continue;
      parent.append(decodeEntities(text.slice(start, match.index)));
      parent.append(typeset(formula.tex, Boolean(formula.display)) ?? formula.raw);
      start = match.index + match[0].length;
    }
    parent.append(decodeEntities(text.slice(start)));
  }

  function draw(parent: ParentNode, runs: readonly Token[]): void {
    for (const token of runs) {
      switch (token.type) {
        case "strong":
        case "em":
        case "del": {
          const element = document.createElement(token.type);
          draw(element, token.tokens ?? []);
          parent.append(element);
          break;
        }
        case "link": {
          const href = decodeEntities(token.href);
          // Keep external links clickable; workspace-local paths remain readable.
          const link = document.createElement("a");
          if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
            link.href = href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            draw(link, token.tokens ?? []);
            parent.append(link);
          } else {
            draw(parent, token.tokens ?? []);
          }
          break;
        }
        case "codespan": {
          const code = document.createElement("code");
          code.textContent = token.text;
          parent.append(code);
          break;
        }
        case "br": parent.append(document.createElement("br")); break;
        case "image": parent.append(token.text); break;
        case "escape": parent.append(token.text); break;
        case "text": appendText(parent, token.text); break;
        default: parent.append(token.raw);
      }
    }
  }

  const fragment = document.createDocumentFragment();
  draw(fragment, Lexer.lexInline(masked, { gfm: true }));
  return fragment;
}
