import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { discoverPlugins } from "./plugin-projects.mjs";

const browserOnly =
  /\b(?:document|window|navigator)\s*(?:\?\.|\.|\[)|\blocalStorage\b|\bglobalThis\s*(?:\??\.\s*(?:document|window|navigator|localStorage)\b|\?\.\[\s*["'`](?:document|window|navigator|localStorage)["'`]\s*\]|\[\s*["'`](?:document|window|navigator|localStorage)["'`]\s*\])|\b(?:className|onClick)\s*=/;
const esClassSyntax = /\bclass\s+(?:[A-Za-z_$]|\{)/;
const outlineNone = /\boutlineStyle\s*:\s*["']none["']/;
const companionId = "paseo-latex-companion";
// The companion's build packages these modules in a separate web-only IIFE.
const companionWeb = new Set(["client/web.ts", "client/project.ts", "client/overlay.ts"]);

const regexKeywords = new Set([
  "return", "case", "throw", "typeof", "void", "delete", "in", "of",
  "new", "else", "do", "yield", "await", "export", "default",
]);

/**
 * Strips string, template, regex literals and comments from JS output while preserving
 * template `${...}` expressions and newlines so syntax checks only inspect real code.
 */
function stripJsLiteralsAndComments(source) {
  let out = "";
  let i = 0;
  let lastToken = "";
  let lastWord = "";
  const templateBraceStack = [];

  const canStartRegex = () => {
    if (!lastToken) return true;
    if (lastToken === "++" || lastToken === "--") return false;
    if ("([,{;:!?,=&|^~*+%<>".includes(lastToken)) return true;
    if (lastToken === "=>") return true;
    return lastWord !== "" && regexKeywords.has(lastWord);
  };

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < source.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    // String literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += " ";
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          out += source[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        out += c === "\n" ? "\n" : " ";
        i += 1;
        if (c === quote) break;
      }
      lastToken = "str";
      lastWord = "";
      continue;
    }
    // Template literal
    if (ch === "`") {
      out += " ";
      i += 1;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          out += source[i + 1] === "\n" ? " \n" : "  ";
          i += 2;
          continue;
        }
        if (c === "$" && source[i + 1] === "{") {
          out += "  ";
          i += 2;
          templateBraceStack.push(1);
          lastToken = "{";
          lastWord = "";
          break;
        }
        out += c === "\n" ? "\n" : " ";
        i += 1;
        if (c === "`") {
          lastToken = "str";
          lastWord = "";
          break;
        }
      }
      continue;
    }
    // Track braces inside template `${...}` expressions
    if (templateBraceStack.length > 0) {
      if (ch === "{") {
        templateBraceStack[templateBraceStack.length - 1] += 1;
      } else if (ch === "}") {
        templateBraceStack[templateBraceStack.length - 1] -= 1;
        if (templateBraceStack[templateBraceStack.length - 1] === 0) {
          templateBraceStack.pop();
          out += " ";
          i += 1;
          while (i < source.length) {
            const c = source[i];
            if (c === "\\") {
              out += source[i + 1] === "\n" ? " \n" : "  ";
              i += 2;
              continue;
            }
            if (c === "$" && source[i + 1] === "{") {
              out += "  ";
              i += 2;
              templateBraceStack.push(1);
              lastToken = "{";
              lastWord = "";
              break;
            }
            out += c === "\n" ? "\n" : " ";
            i += 1;
            if (c === "`") {
              lastToken = "str";
              lastWord = "";
              break;
            }
          }
          continue;
        }
      }
    }
    // Regex literal
    if (ch === "/" && canStartRegex()) {
      out += " ";
      i += 1;
      let inCharClass = false;
      while (i < source.length) {
        const c = source[i];
        if (c === "\\") {
          out += "  ";
          i += 2;
          continue;
        }
        if (c === "[") inCharClass = true;
        else if (c === "]") inCharClass = false;
        out += c === "\n" ? "\n" : " ";
        i += 1;
        if (c === "/" && !inCharClass) break;
      }
      while (i < source.length && /[a-z]/i.test(source[i])) {
        out += " ";
        i += 1;
      }
      lastToken = "regex";
      lastWord = "";
      continue;
    }

    // Track last token for regex disambiguation
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < source.length && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
      const word = source.slice(i, end);
      out += word;
      lastToken = word;
      lastWord = word;
      i = end;
      continue;
    }
    if (!/\s/.test(ch)) {
      if ((ch === "+" && next === "+") || (ch === "-" && next === "-") || (ch === "=" && next === ">")) {
        out += ch + next;
        lastToken = ch + next;
        lastWord = "";
        i += 2;
        continue;
      }
      lastToken = ch;
      lastWord = "";
    }
    out += ch;
    i += 1;
  }
  return out;
}

async function checkEsClass(id, file, text, errors) {
  const loader = file.endsWith(".tsx") ? "tsx" : "ts";
  const { code } = await transform(text, {
    loader,
    jsx: "automatic",
    target: "esnext",
    format: "esm",
  });
  const stripped = stripJsLiteralsAndComments(code);
  if (!esClassSyntax.test(stripped)) return;
  const sourceLines = text.split("\n");
  const matched = [];
  for (const [index, line] of sourceLines.entries()) {
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) continue;
    if (esClassSyntax.test(line)) matched.push(`${id}/${file}:${index + 1}: ES class syntax breaks Hermes bundling: ${line.trim()}`);
  }
  if (matched.length) errors.push(...matched);
  else errors.push(`${id}/${file}: ES class syntax breaks Hermes bundling`);
}

async function clientFiles(project, directory = "client") {
  let entries;
  try {
    entries = await readdir(join(project, directory), { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) files.push(...await clientFiles(project, path));
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
  return files;
}

async function checkCompanionNativeEntrypoint(project) {
  const entry = await readFile(join(project, "index.client.ts"), "utf8");
  const { code } = await transform(entry, { format: "cjs", loader: "ts", target: "es2020" });
  for (const OS of ["ios", "android"]) {
    const module = { exports: {} };
    const sandbox = {
      module,
      require(id) {
        if (id === "react-native") return { Platform: { OS } };
        // Settings components import only host modules. They must not render on native.
        assert.ok(["react", "react/jsx-runtime", "@getpaseo/plugin/client", "@getpaseo/plugin/client/ui"].includes(id), id);
        return {};
      },
      get document() { throw new Error(`The companion accessed a DOM global on ${OS}`); },
      Function() { throw new Error(`The companion initialized the web bundle on ${OS}`); },
    };
    runInNewContext(code, sandbox, { filename: "index.client.ts", timeout: 1000 });
    const stop = module.exports.default();
    assert.equal(typeof stop, "function");
    stop();
  }
}

const errors = [];
for (const { id, project } of await discoverPlugins()) {
  const companion = id === companionId;
  const files = await clientFiles(project);
  if (!companion) {
    const entries = await readdir(project);
    files.push(...entries.filter((file) => /^index\.client\.tsx?$/.test(file)));
  }
  for (const file of files) {
    const text = await readFile(join(project, file), "utf8");
    if (!companion) {
      await checkEsClass(id, file, text, errors);
    }
    if (file === "client/web.ts" || (companion && companionWeb.has(file))) continue;
    const lines = text.split("\n");
    for (const [index, line] of lines.entries()) {
      if (/^\s*(?:\/\/|\*|\/\*)/.test(line)) continue;
      if (browserOnly.test(line)) errors.push(`${id}/${file}:${index + 1}: ${line.trim()}`);
      if (outlineNone.test(line)) {
        const context = lines.slice(Math.max(0, index - 3), index + 1).join("\n");
        if (!/\bPlatform\??\.OS\b/.test(context)) {
          errors.push(`${id}/${file}:${index + 1}: unguarded web-only outlineStyle: "none": ${line.trim()}`);
        }
      }
    }
  }
  if (companion) await checkCompanionNativeEntrypoint(project);
  console.log(`Checked mobile entrypoints and client code for ${id}`);
}
if (errors.length) {
  throw new Error(`Mobile safety check failed:\n${errors.join("\n")}`);
}
