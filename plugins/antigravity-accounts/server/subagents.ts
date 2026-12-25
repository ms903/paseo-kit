import { constants as fs } from "node:fs";
import { lstat, open, opendir, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { isAgy } from "../shared/accounts";
import { conversation } from "./attribution";
import type { Profiles } from "./profiles";
import {
  cleanArg,
  cleanString,
  cleanStringList,
  DEFAULT_SUBAGENT_TAIL_BYTES,
  DEFAULT_TOOL_OUTPUT_CHARS,
  extractConversationIds,
  extractSwarmWorkers,
  listSubagents,
  MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENT_ENTRIES,
  MAX_SUBAGENT_FULL_ENTRIES,
  MAX_SUBAGENT_READ_BYTES,
  MAX_SUBAGENTS,
  MAX_TOOL_OUTPUT_CHARS,
  readSubagent,
  sliceCodeUnitsSafe,
  stripToolHeader,
  subagentUuid,
  type SubagentDetail,
  type SubagentEntry,
  type SubagentKind,
  type SubagentStatus,
  type SubagentSummary,
} from "../shared/subagents";

type Paseo = PluginHandlerContext["paseo"];

const DIR_FLAGS = fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW;
const FILE_FLAGS = fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK;

const TAIL_BUDGET_BYTES = DEFAULT_SUBAGENT_TAIL_BYTES;
const HEAD_CHUNK_BYTES = 64 * 1024;
const META_FILE_MAX_BYTES = 256 * 1024;
const FRESH_ACTIVE_MS = 15 * 60 * 1000;
export const MAX_ENTRIES_TEXT_BYTES = 4 * 1024 * 1024;
const ELLIPSIS = "…";
const ELLIPSIS_BYTES = Buffer.byteLength(ELLIPSIS, "utf8");

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export class UnsafeSubagentPathError extends Error {
  constructor(message = "Symbolic or hard links are not allowed inside subagent directories.") {
    super(message);
    this.name = "UnsafeSubagentPathError";
  }
}

function childPath(parent: FileHandle, name: string): string {
  return `/proc/self/fd/${parent.fd}/${name}`;
}

function isMissingError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code ?? "";
  return code === "ENOENT" || code === "ENOTDIR";
}

function isSymlinkError(error: unknown): boolean {
  return ((error as NodeJS.ErrnoException)?.code ?? "") === "ELOOP";
}

async function inDirectory<T>(
  target: string,
  segments: readonly string[],
  use: (dir: FileHandle) => Promise<T>,
): Promise<T> {
  let dir: FileHandle;
  try {
    dir = await open(target, DIR_FLAGS);
  } catch (error) {
    if (isSymlinkError(error)) {
      throw new UnsafeSubagentPathError("Symbolic links are not allowed inside subagent directories.");
    }
    if (((error as NodeJS.ErrnoException)?.code ?? "") === "ENOTDIR") {
      const info = await lstat(target).catch(() => null);
      if (info?.isSymbolicLink()) {
        throw new UnsafeSubagentPathError("Symbolic links are not allowed inside subagent directories.");
      }
    }
    throw error;
  }
  try {
    const [child, ...remaining] = segments;
    return child ? await inDirectory(childPath(dir, child), remaining, use) : await use(dir);
  } finally {
    await dir.close();
  }
}

async function resolveBrainRoot(brain: string): Promise<string | null> {
  try {
    const resolved = await realpath(brain);
    const info = await lstat(resolved);
    return info.isDirectory() ? resolved : null;
  } catch (error) {
    if (isMissingError(error) || isSymlinkError(error)) return null;
    throw error;
  }
}

function brainSegments(resolvedBrain: string, conversationId: string, rest: readonly string[]): string[] {
  return [...path.resolve(resolvedBrain).split("/").filter(Boolean), subagentUuid.parse(conversationId), ...rest];
}

interface TranscriptSlice {
  exists: boolean;
  mtimeMs: number | null;
  birthtimeMs: number | null;
  truncated: boolean;
  transcriptBytes: number;
  loadedBytes: number;
  lines: string[];
  headFirstLine: string | null;
}

async function readTranscriptFile(
  resolvedBrain: string,
  conversationId: string,
  includeHeadWhenTruncated: boolean,
  maxBytes = TAIL_BUDGET_BYTES,
): Promise<TranscriptSlice> {
  const effectiveMaxBytes = clampInt(maxBytes, DEFAULT_SUBAGENT_TAIL_BYTES, MAX_SUBAGENT_READ_BYTES, TAIL_BUDGET_BYTES);
  const segments = brainSegments(resolvedBrain, conversationId, [".system_generated", "logs"]);
  try {
    return await inDirectory("/", segments, async (dir) => {
      let file: FileHandle;
      try {
        file = await open(childPath(dir, "transcript.jsonl"), FILE_FLAGS);
      } catch (error) {
        if (isSymlinkError(error)) {
          throw new UnsafeSubagentPathError("Symbolic links are not allowed for subagent transcripts.");
        }
        throw error;
      }
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1) {
          throw new UnsafeSubagentPathError("Subagent transcript must be a single-linked regular file.");
        }
        const transcriptBytes = stat.size;
        const truncated = stat.size > effectiveMaxBytes;
        const count = Math.min(stat.size, effectiveMaxBytes);
        const offset = stat.size - count;
        const buffer = Buffer.alloc(count);
        let readBytes = 0;
        while (readBytes < count) {
          const { bytesRead } = await file.read(buffer, readBytes, count - readBytes, offset + readBytes);
          if (!bytesRead) break;
          readBytes += bytesRead;
        }
        const rawLines = buffer.toString("utf8", 0, readBytes).split(/\r?\n/);
        if (truncated) rawLines.shift();
        const lines = rawLines.filter((line) => line.trim().length > 0);

        let headFirstLine: string | null = null;
        if (truncated && includeHeadWhenTruncated) {
          const maxHeadBytes = Math.min(stat.size, TAIL_BUDGET_BYTES);
          const headChunks: Buffer[] = [];
          let headOffset = 0;
          while (headOffset < maxHeadBytes) {
            const want = Math.min(HEAD_CHUNK_BYTES, maxHeadBytes - headOffset);
            const chunk = Buffer.alloc(want);
            let chunkRead = 0;
            while (chunkRead < want) {
              const { bytesRead } = await file.read(chunk, chunkRead, want - chunkRead, headOffset + chunkRead);
              if (!bytesRead) break;
              chunkRead += bytesRead;
            }
            if (!chunkRead) break;
            const view = chunk.subarray(0, chunkRead);
            const newline = view.indexOf(0x0a);
            if (newline >= 0) {
              headChunks.push(view.subarray(0, newline));
              break;
            }
            headChunks.push(view);
            headOffset += chunkRead;
          }
          const candidate = Buffer.concat(headChunks).toString("utf8").trim();
          if (candidate.startsWith("{") && candidate.endsWith("}")) {
            headFirstLine = candidate;
          }
        }

        return {
          exists: true,
          mtimeMs: stat.mtimeMs,
          birthtimeMs: stat.birthtimeMs || stat.mtimeMs,
          truncated,
          transcriptBytes,
          loadedBytes: readBytes,
          lines,
          headFirstLine,
        };
      } finally {
        await file.close();
      }
    });
  } catch (error) {
    if (error instanceof UnsafeSubagentPathError) throw error;
    if (isMissingError(error)) {
      return {
        exists: false,
        mtimeMs: null,
        birthtimeMs: null,
        truncated: false,
        transcriptBytes: 0,
        loadedBytes: 0,
        lines: [],
        headFirstLine: null,
      };
    }
    throw error;
  }
}

async function readRegularJsonFile(dir: FileHandle, name: string): Promise<unknown | null> {
  let file: FileHandle;
  try {
    file = await open(childPath(dir, name), FILE_FLAGS);
  } catch (error) {
    if (isSymlinkError(error)) {
      throw new UnsafeSubagentPathError("Symbolic links are not allowed inside subagent metadata.");
    }
    if (isMissingError(error)) return null;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > META_FILE_MAX_BYTES) return null;
    const buffer = Buffer.alloc(stat.size);
    let readBytes = 0;
    while (readBytes < stat.size) {
      const { bytesRead } = await file.read(buffer, readBytes, stat.size - readBytes, readBytes);
      if (!bytesRead) break;
      readBytes += bytesRead;
    }
    return JSON.parse(buffer.toString("utf8", 0, readBytes));
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

function isStoppedMetaState(value: string | null | undefined): boolean {
  if (!value) return false;
  return /(?:^|[^a-z0-9])(?:STOPPED|KILLED|TERMINATED|CANCELED|CANCELLED|DEAD)(?:$|[^a-z0-9])/i.test(value);
}

interface SpawnSeed {
  conversationId: string;
  parentConversationId: string;
  depth: number;
  kind: SubagentKind;
  role: string | null;
  typeName: string | null;
  model: string | null;
  prompt: string | null;
  createdAt: string | null;
  spawnStepIndex: number | null;
  killedOrStopped: boolean;
  parentLogMtimeMs: number | null;
}

const subagentFileSchema = z.object({
  conversationId: subagentUuid.nullish(),
  state: z.string().nullish(),
  killed: z.boolean().nullish(),
  spawnStepIndex: z.number().nullish(),
  subagentDescriptor: z.object({
    typeName: z.unknown().optional(),
    role: z.unknown().optional(),
    model: z.unknown().optional(),
  }).nullish(),
});

async function readSubagentJsonDir(resolvedBrain: string, parentId: string) {
  const results = new Map<string, {
    role: string | null;
    typeName: string | null;
    model: string | null;
    spawnStepIndex: number | null;
    stopped: boolean;
  }>();
  const segments = brainSegments(resolvedBrain, parentId, [".system_generated", "subagents"]);
  try {
    await inDirectory("/", segments, async (dir) => {
      const entries = await opendir(`/proc/self/fd/${dir.fd}`);
      let budget = 96;
      try {
        while (budget-- > 0) {
          const entry = await entries.read();
          if (!entry) break;
          if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
          const raw = await readRegularJsonFile(dir, entry.name).catch((err) => {
            if (err instanceof UnsafeSubagentPathError) return null;
            throw err;
          });
          const parsed = subagentFileSchema.safeParse(raw).data;
          if (!parsed) continue;
          const baseUuid = subagentUuid.safeParse(entry.name.slice(0, -5)).data;
          const childId = parsed.conversationId ?? baseUuid;
          if (!childId) continue;
          // CRITICAL: SUBAGENT_STATE_ALIVE does NOT mean running; only explicit STOPPED/KILLED/TERMINATED/CANCELED means stopped.
          const stopped = parsed.killed === true || isStoppedMetaState(parsed.state);
          results.set(childId, {
            role: cleanString(parsed.subagentDescriptor?.role),
            typeName: cleanString(parsed.subagentDescriptor?.typeName),
            model: cleanString(parsed.subagentDescriptor?.model),
            spawnStepIndex: typeof parsed.spawnStepIndex === "number" && Number.isFinite(parsed.spawnStepIndex)
              ? Math.trunc(parsed.spawnStepIndex)
              : null,
            stopped,
          });
        }
      } finally {
        await entries.close();
      }
    });
  } catch (error) {
    if (!(error instanceof UnsafeSubagentPathError) && !isMissingError(error)) throw error;
  }
  return results;
}

async function readSwarmMembersFile(resolvedBrain: string, parentId: string) {
  const results = new Map<string, {
    name: string | null;
    brief: string | null;
    model: string | null;
    stopped: boolean;
  }>();
  const segments = brainSegments(resolvedBrain, parentId, [".system_generated", "swarm"]);
  try {
    await inDirectory("/", segments, async (dir) => {
      const raw = await readRegularJsonFile(dir, "members.json").catch((err) => {
        if (err instanceof UnsafeSubagentPathError) return null;
        throw err;
      });
      if (!raw || typeof raw !== "object") return;
      const workers = extractSwarmWorkers(JSON.stringify(raw), "members");
      for (const worker of workers) {
        results.set(worker.conversationId, {
          name: worker.name,
          brief: worker.brief,
          model: worker.model,
          stopped: worker.killed || isStoppedMetaState(worker.state),
        });
      }
    });
  } catch (error) {
    if (!(error instanceof UnsafeSubagentPathError) && !isMissingError(error)) throw error;
  }
  return results;
}

function normalizeTimestamp(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? sliceCodeUnitsSafe(trimmed, 80) : null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  return null;
}

function normalizeModel(primary: string | null | undefined, ...fallbacks: Array<string | null | undefined>): string | null {
  for (const candidate of [primary, ...fallbacks]) {
    const cleaned = candidate?.trim();
    if (cleaned && cleaned.toLowerCase() !== "inherit") {
      return sliceCodeUnitsSafe(cleaned, 160);
    }
  }
  for (const candidate of [primary, ...fallbacks]) {
    const cleaned = candidate?.trim();
    if (cleaned) return sliceCodeUnitsSafe(cleaned, 160);
  }
  return null;
}

function sliceUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes && text.length <= maxBytes) return text;
  const buf = Buffer.from(text, "utf8");
  let end = Math.min(buf.length, maxBytes);
  while (end > 0 && (buf[end] & 0b1100_0000) === 0b1000_0000) {
    end--;
  }
  const sliced = buf.subarray(0, end).toString("utf8");
  return sliced.length <= maxBytes ? sliced : sliceCodeUnitsSafe(sliced, maxBytes);
}

function sliceChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return ELLIPSIS;
  const prefix = sliceCodeUnitsSafe(text, maxChars - 1).trimEnd();
  return prefix ? `${prefix}${ELLIPSIS}` : ELLIPSIS;
}

function truncateUtf8WithEllipsis(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  if (maxBytes < ELLIPSIS_BYTES) return sliceUtf8(text, Math.max(0, maxBytes));
  const prefix = sliceUtf8(text, maxBytes - ELLIPSIS_BYTES).trimEnd();
  return prefix ? `${prefix}${ELLIPSIS}` : ELLIPSIS;
}

function entryTextBytes(entry: SubagentEntry): number {
  if (entry.kind === "tool_call") {
    return (
      Buffer.byteLength(entry.name, "utf8") +
      (entry.summary ? Buffer.byteLength(entry.summary, "utf8") : 0) +
      (entry.output ? Buffer.byteLength(entry.output, "utf8") : 0)
    );
  }
  return Buffer.byteLength(entry.text, "utf8");
}

export function enforceEntriesTextBudget(
  entries: SubagentEntry[],
  maxBytes = MAX_ENTRIES_TEXT_BYTES,
): SubagentEntry[] {
  let totalBytes = 0;
  for (const entry of entries) {
    totalBytes += entryTextBytes(entry);
  }
  if (totalBytes <= maxBytes) return entries;

  const next = entries.map((entry) => ({ ...entry }));
  let excess = totalBytes - maxBytes;

  const trimBodyPass = (floorBytes: number) => {
    for (let i = 0; i < next.length && excess > 0; i++) {
      const entry = next[i]!;
      if (entry.kind === "tool_call") {
        if (!entry.output) continue;
        const currentBytes = Buffer.byteLength(entry.output, "utf8");
        if (currentBytes <= floorBytes) continue;
        const targetBytes = Math.max(floorBytes, currentBytes - excess);
        const trimmed = truncateUtf8WithEllipsis(entry.output, targetBytes);
        const newBytes = Buffer.byteLength(trimmed, "utf8");
        if (newBytes < currentBytes) {
          entry.output = trimmed;
          entry.outputTruncated = true;
          excess -= currentBytes - newBytes;
        }
      } else {
        const currentBytes = Buffer.byteLength(entry.text, "utf8");
        if (currentBytes <= floorBytes) continue;
        const targetBytes = Math.max(floorBytes, currentBytes - excess);
        const trimmed = truncateUtf8WithEllipsis(entry.text, targetBytes);
        const newBytes = Buffer.byteLength(trimmed, "utf8");
        if (newBytes < currentBytes) {
          entry.text = trimmed;
          excess -= currentBytes - newBytes;
        }
      }
    }
  };

  // Trim oldest entries first while preserving readable prefixes so newest steps remain intact.
  trimBodyPass(512);
  if (excess > 0) trimBodyPass(128);
  if (excess > 0) trimBodyPass(32);

  // Fallback for adversarial multi-byte tool summaries when body floors alone cannot satisfy the cap.
  if (excess > 0) {
    for (let i = 0; i < next.length && excess > 0; i++) {
      const entry = next[i]!;
      if (entry.kind !== "tool_call" || !entry.summary) continue;
      const currentBytes = Buffer.byteLength(entry.summary, "utf8");
      if (currentBytes <= 64) continue;
      const targetBytes = Math.max(64, currentBytes - excess);
      const trimmed = truncateUtf8WithEllipsis(entry.summary, targetBytes);
      const newBytes = Buffer.byteLength(trimmed, "utf8");
      if (newBytes < currentBytes) {
        entry.summary = trimmed;
        excess -= currentBytes - newBytes;
      }
    }
  }

  return next;
}

function oneLine(text: string | null | undefined, maxChars: number): string | null {
  if (!text) return null;
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return sliceChars(collapsed, maxChars);
}

function extractRowText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const rec = part as Record<string, unknown>;
          if (typeof rec.text === "string") return rec.text;
          if (typeof rec.content === "string") return rec.content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function stripAuxTags(text: string): string {
  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<paseo-message\b[^>]*\/>/gi, "")
    .trim();
}

export function cleanMessageText(raw: string): string {
  let text = raw.trim();
  if (!text) return "";

  // Strip trailing or embedded <ADDITIONAL_METADATA> blocks before envelope matching.
  text = text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "").trim();
  if (!text) return "";

  // Strip AGY's leading explanatory sentence ("The following is a <SYSTEM_MESSAGE> not actually sent...")
  // before extracting the standalone <SYSTEM_MESSAGE>...</SYSTEM_MESSAGE> block so the inline literal
  // "<SYSTEM_MESSAGE>" in the preamble is never mistaken for the opening tag.
  const preambleMatch = /^The following is a <SYSTEM_MESSAGE>[\s\S]*?\r?\n(?=[ \t]*<SYSTEM_MESSAGE>[ \t]*(?:\r?\n|$))/i.exec(text);
  if (preambleMatch) {
    text = text.slice(preambleMatch[0].length).trim();
  }

  // Extract standalone <SYSTEM_MESSAGE>...</SYSTEM_MESSAGE> block (outermost when anchored, or standalone line block).
  const sysAnchored = /^<SYSTEM_MESSAGE>[ \t]*\r?\n([\s\S]*)\r?\n[ \t]*<\/SYSTEM_MESSAGE>$/i.exec(text)
    ?? /^<SYSTEM_MESSAGE>\s*([\s\S]*)\s*<\/SYSTEM_MESSAGE>$/i.exec(text);
  if (sysAnchored) {
    text = sysAnchored[1].trim();
  } else {
    const sysStandalone = /(?:^|\r?\n)[ \t]*<SYSTEM_MESSAGE>[ \t]*\r?\n([\s\S]*)\r?\n[ \t]*<\/SYSTEM_MESSAGE>[ \t]*(?=\r?\n|$)/i.exec(text);
    if (sysStandalone) {
      text = sysStandalone[1].trim();
    }
  }

  // Unwrap `[Message] timestamp=... sender=... priority=... content=<task body>` envelope.
  const msgEnvelope = /^\[Message\]\s+[^\r\n]*?\bcontent=([\s\S]*)$/.exec(text);
  if (msgEnvelope) {
    text = msgEnvelope[1].trim();
  }

  // Unwrap <USER_REQUEST>...</USER_REQUEST> wrapper (preferring outermost when anchored).
  const userReqAnchored = /^<USER_REQUEST>\s*([\s\S]*)\s*<\/USER_REQUEST>$/i.exec(text);
  if (userReqAnchored) {
    text = userReqAnchored[1].trim();
  } else {
    const userReqEmbedded = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
    if (userReqEmbedded) {
      text = userReqEmbedded[1].trim();
    }
  }

  return stripAuxTags(text);
}

export function summarizeToolCall(name: string, rawArgs: Record<string, unknown>): string | null {
  if (name === "run_command") {
    const summary = cleanString(rawArgs.toolSummary);
    const cmd = cleanString(rawArgs.CommandLine ?? rawArgs.command);
    if (summary && cmd) return oneLine(`${summary} — ${cmd}`, 320);
    return oneLine(summary ?? cmd, 320);
  }
  if (name === "read_file" || name === "write_file" || name === "edit_file") {
    const filePath = cleanString(rawArgs.Path ?? rawArgs.path ?? rawArgs.file_path ?? rawArgs.TargetFile);
    if (!filePath) return null;
    if (name === "read_file") {
      const start = cleanArg(rawArgs.StartLine);
      const end = cleanArg(rawArgs.EndLine);
      if (typeof start === "number") {
        return oneLine(`${filePath} (L${start}${typeof end === "number" ? `-${end}` : ""})`, 320);
      }
    }
    return oneLine(filePath, 320);
  }
  if (name === "invoke_subagent") {
    const role = cleanString(rawArgs.Role ?? rawArgs.role);
    const typeName = cleanString(rawArgs.TypeName ?? rawArgs.typeName);
    return oneLine([role, typeName].filter(Boolean).join(" · "), 320);
  }
  if (name === "swarm") {
    const action = cleanString(rawArgs.action ?? rawArgs.Action);
    const worker = cleanString(rawArgs.name ?? rawArgs.Name ?? rawArgs.title);
    return oneLine([action, worker].filter(Boolean).join(" · "), 320);
  }
  if (name === "manage_subagents") {
    const action = cleanString(rawArgs.Action ?? rawArgs.action);
    const ids = cleanStringList(rawArgs.ConversationIds ?? rawArgs.conversationIds);
    return oneLine([action, ids.length ? `${ids.length} target(s)` : null].filter(Boolean).join(" · "), 320);
  }
  if (name === "update_steps") {
    const unpacked = cleanArg(rawArgs.steps);
    if (Array.isArray(unpacked)) {
      const done = unpacked.filter((s) => s && typeof s === "object" && (s as Record<string, unknown>).status === "done").length;
      return `Steps · ${done}/${unpacked.length}`;
    }
  }
  for (const key of [
    "toolSummary",
    "Path",
    "path",
    "CommandLine",
    "command",
    "Query",
    "query",
    "Pattern",
    "pattern",
    "Url",
    "url",
    "Recipient",
    "Role",
    "name",
    "Action",
    "action",
    "Prompt",
  ]) {
    if (Object.hasOwn(rawArgs, key)) {
      const val = cleanString(rawArgs[key]);
      if (val) return oneLine(val, 320);
    }
  }
  const pairs: string[] = [];
  for (const [key, rawVal] of Object.entries(rawArgs)) {
    const val = cleanArg(rawVal);
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      const str = String(val).trim();
      if (str) pairs.push(`${key}: ${str}`);
    }
    if (pairs.length >= 2) break;
  }
  return pairs.length ? oneLine(pairs.join(" · "), 320) : null;
}

async function discoverDirectChildren(
  resolvedBrain: string,
  parentId: string,
  depth: number,
): Promise<SpawnSeed[]> {
  const [transcript, subagentFiles, swarmMembers] = await Promise.all([
    readTranscriptFile(resolvedBrain, parentId, false).catch((err) => {
      if (err instanceof UnsafeSubagentPathError) {
        return {
          exists: false,
          mtimeMs: null,
          birthtimeMs: null,
          truncated: false,
          transcriptBytes: 0,
          loadedBytes: 0,
          lines: [],
          headFirstLine: null,
        };
      }
      throw err;
    }),
    readSubagentJsonDir(resolvedBrain, parentId),
    readSwarmMembersFile(resolvedBrain, parentId),
  ]);

  const seeds = new Map<string, SpawnSeed>();
  const order: string[] = [];
  const swarmNameToIds = new Map<string, Set<string>>();

  function upsertSeed(id: string, patch: Partial<SpawnSeed> & { kind?: SubagentKind }) {
    const existing = seeds.get(id);
    if (!existing) {
      const created: SpawnSeed = {
        conversationId: id,
        parentConversationId: parentId,
        depth,
        kind: patch.kind ?? "subagent",
        role: patch.role ?? null,
        typeName: patch.typeName ?? null,
        model: patch.model ?? null,
        prompt: patch.prompt ?? null,
        createdAt: patch.createdAt ?? null,
        spawnStepIndex: patch.spawnStepIndex ?? null,
        killedOrStopped: patch.killedOrStopped ?? false,
        parentLogMtimeMs: transcript.mtimeMs,
      };
      seeds.set(id, created);
      order.push(id);
      return created;
    }
    if (patch.kind === "swarm") existing.kind = "swarm";
    if (!existing.role && patch.role) existing.role = patch.role;
    if (!existing.typeName && patch.typeName) existing.typeName = patch.typeName;
    existing.model = normalizeModel(existing.model, patch.model);
    if (!existing.prompt && patch.prompt) existing.prompt = patch.prompt;
    if (!existing.createdAt && patch.createdAt) existing.createdAt = patch.createdAt;
    if (existing.spawnStepIndex === null && patch.spawnStepIndex !== undefined) {
      existing.spawnStepIndex = patch.spawnStepIndex;
    }
    if (patch.killedOrStopped) existing.killedOrStopped = true;
    return existing;
  }

  function rememberSwarmName(name: string | null, id: string) {
    if (!name) return;
    const key = name.toLowerCase();
    let bucket = swarmNameToIds.get(key);
    if (!bucket) {
      bucket = new Set();
      swarmNameToIds.set(key, bucket);
    }
    bucket.add(id);
  }

  interface PendingParentCall {
    name: string;
    args: Record<string, unknown>;
    createdAt: string | null;
    stepIndex: number | null;
  }

  let pendingCalls: PendingParentCall[] = [];
  const explicitKilledIds = new Set<string>();
  const explicitKilledSwarmNames = new Set<string>();
  let lastKillAllStepIndex: number | null = null;

  function applyKillCall(call: PendingParentCall, genericContent: string | null) {
    if (call.name === "manage_subagents") {
      const action = cleanString(call.args.Action ?? call.args.action)?.toLowerCase();
      if (action === "kill_all") {
        if (call.stepIndex !== null) {
          lastKillAllStepIndex = Math.max(lastKillAllStepIndex ?? -1, call.stepIndex);
        }
        for (const seed of seeds.values()) {
          if (seed.kind === "subagent") seed.killedOrStopped = true;
        }
      } else if (action === "kill") {
        const targets = cleanStringList(call.args.ConversationIds ?? call.args.conversationIds);
        for (const rawId of [...targets, ...extractConversationIds(genericContent)]) {
          const id = subagentUuid.safeParse(rawId).data;
          if (id) {
            explicitKilledIds.add(id);
            if (seeds.has(id)) seeds.get(id)!.killedOrStopped = true;
          }
        }
      }
    } else if (call.name === "swarm") {
      const action = cleanString(call.args.action ?? call.args.Action)?.toLowerCase();
      if (action === "kill") {
        const targetName = cleanString(call.args.name ?? call.args.Name);
        if (targetName) {
          explicitKilledSwarmNames.add(targetName.toLowerCase());
          for (const id of swarmNameToIds.get(targetName.toLowerCase()) ?? []) {
            if (seeds.has(id)) seeds.get(id)!.killedOrStopped = true;
          }
        }
        for (const id of extractConversationIds(genericContent)) {
          explicitKilledIds.add(id);
          if (seeds.has(id)) seeds.get(id)!.killedOrStopped = true;
        }
      }
    }
  }

  for (const line of transcript.lines) {
    let record: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      record = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    if (record.type === "PLANNER_RESPONSE") {
      const createdAt = normalizeTimestamp(record.created_at);
      const stepIndex = typeof record.step_index === "number" && Number.isFinite(record.step_index)
        ? Math.trunc(record.step_index)
        : null;
      const calls = Array.isArray(record.tool_calls) ? record.tool_calls.slice(0, 64) : [];
      pendingCalls = calls.map((rawCall) => {
        const obj = rawCall && typeof rawCall === "object" && !Array.isArray(rawCall)
          ? (rawCall as Record<string, unknown>)
          : {};
        const args = obj.args && typeof obj.args === "object" && !Array.isArray(obj.args)
          ? (obj.args as Record<string, unknown>)
          : {};
        return {
          name: typeof obj.name === "string" ? obj.name : "",
          args,
          createdAt,
          stepIndex,
        };
      });
      continue;
    }

    if (record.type !== "GENERIC") continue;
    const call = pendingCalls.shift();
    if (!call) continue;
    const content = extractRowText(record.content);

    if (call.name === "invoke_subagent") {
      const explicitMatch = /Created the following subagent:[\s\S]*?"conversationId"\s*:\s*"([\da-f-]{36})"/i.exec(content);
      const fallbackId = extractConversationIds(content)[0];
      const childId = subagentUuid.safeParse(explicitMatch?.[1] ?? fallbackId).data;
      if (!childId || childId === parentId) continue;
      upsertSeed(childId, {
        kind: "subagent",
        role: cleanString(call.args.Role ?? call.args.role),
        typeName: cleanString(call.args.TypeName ?? call.args.typeName),
        model: cleanString(call.args.Model ?? call.args.model),
        prompt: cleanString(call.args.Prompt ?? call.args.prompt),
        createdAt: call.createdAt,
        spawnStepIndex: call.stepIndex,
      });
    } else if (call.name === "swarm") {
      const action = cleanString(call.args.action ?? call.args.Action)?.toLowerCase();
      if (action === "add") {
        const workers = extractSwarmWorkers(content, "add");
        const baseName = cleanString(call.args.name ?? call.args.Name);
        const callBrief = cleanString(call.args.brief ?? call.args.Brief);
        const callModel = cleanString(call.args.model ?? call.args.Model);
        const tasks = cleanStringList(call.args.tasks ?? call.args.Tasks);
        workers.forEach((worker, idx) => {
          if (worker.conversationId === parentId) return;
          const workerName = worker.name ?? (baseName ? (workers.length > 1 ? `${baseName}-${idx + 1}` : baseName) : null);
          const taskSlice = tasks[idx];
          const combinedBrief = worker.brief ?? (callBrief && taskSlice ? `${callBrief}\n\nTask: ${taskSlice}` : callBrief ?? taskSlice ?? null);
          upsertSeed(worker.conversationId, {
            kind: "swarm",
            role: workerName,
            typeName: "swarm",
            model: normalizeModel(worker.model, callModel),
            prompt: combinedBrief,
            createdAt: call.createdAt,
            spawnStepIndex: call.stepIndex,
            killedOrStopped: worker.killed || isStoppedMetaState(worker.state),
          });
          rememberSwarmName(workerName, worker.conversationId);
          if (baseName) rememberSwarmName(baseName, worker.conversationId);
        });
      } else if (action === "kill") {
        applyKillCall(call, content);
      }
    } else if (call.name === "manage_subagents") {
      applyKillCall(call, content);
    }
  }

  // Merge subagents/<childId>.json descriptors (sorted by spawnStepIndex for any items scrolled off tail)
  const extraSubagentEntries = [...subagentFiles.entries()].sort(
    (a, b) => (a[1].spawnStepIndex ?? Number.MAX_SAFE_INTEGER) - (b[1].spawnStepIndex ?? Number.MAX_SAFE_INTEGER),
  );
  for (const [childId, meta] of extraSubagentEntries) {
    if (childId === parentId) continue;
    upsertSeed(childId, {
      kind: "subagent",
      role: meta.role,
      typeName: meta.typeName,
      model: meta.model,
      spawnStepIndex: meta.spawnStepIndex,
      killedOrStopped: meta.stopped,
    });
  }

  // Merge swarm/members.json descriptors
  for (const [childId, member] of swarmMembers.entries()) {
    if (childId === parentId) continue;
    upsertSeed(childId, {
      kind: "swarm",
      role: member.name,
      typeName: "swarm",
      model: member.model,
      prompt: member.brief,
      killedOrStopped: member.stopped,
    });
    rememberSwarmName(member.name, childId);
  }

  for (const seed of seeds.values()) {
    if (explicitKilledIds.has(seed.conversationId)) {
      seed.killedOrStopped = true;
    }
    if (
      seed.kind === "subagent" &&
      lastKillAllStepIndex !== null &&
      seed.spawnStepIndex !== null &&
      seed.spawnStepIndex < lastKillAllStepIndex
    ) {
      seed.killedOrStopped = true;
    }
    if (seed.kind === "swarm" && seed.role && explicitKilledSwarmNames.has(seed.role.toLowerCase())) {
      seed.killedOrStopped = true;
    }
  }

  return order.map((id) => seeds.get(id)!);
}

interface ParseChildOptions {
  includeEntries: boolean;
  maxEntries?: number;
  fullToolOutput?: boolean;
}

const INPUT_ROW_TYPES = new Set([
  "SYSTEM_MESSAGE",
  "USER_REQUEST",
  "USER_INPUT",
  "USER_MESSAGE",
  "HUMAN_MESSAGE",
  "USER",
]);

function parseChildTranscript(
  seed: SpawnSeed,
  slice: TranscriptSlice,
  options: ParseChildOptions,
  nowMs: number,
): SubagentDetail {
  const { includeEntries } = options;
  const effectiveMaxEntries = clampInt(
    options.maxEntries,
    MAX_SUBAGENT_ENTRIES,
    MAX_SUBAGENT_FULL_ENTRIES,
    MAX_SUBAGENT_ENTRIES,
  );
  const toolOutputLimit = options.fullToolOutput ? MAX_TOOL_OUTPUT_CHARS : DEFAULT_TOOL_OUTPUT_CHARS;
  let firstPrompt: string | null = null;
  let userRequestPrompt: string | null = null;
  if (slice.headFirstLine) {
    try {
      const headObj = JSON.parse(slice.headFirstLine) as Record<string, unknown>;
      const headType = typeof headObj?.type === "string" ? headObj.type.trim().toUpperCase() : "";
      if (INPUT_ROW_TYPES.has(headType)) {
        const rawText = extractRowText(headObj.content);
        const cleaned = cleanMessageText(rawText);
        if (cleaned) {
          firstPrompt = cleaned;
          if (headType === "USER_REQUEST" || headType === "USER_INPUT" || /<USER_REQUEST>/i.test(rawText)) {
            userRequestPrompt = cleaned;
          }
        }
      }
    } catch {
      // Ignore malformed head line.
    }
  }

  let childModel: string | null = null;
  let stepCount = 0;
  let toolCallCount = 0;
  let outputTokens = 0;
  let firstCreatedAt: string | null = null;
  let lastCreatedAt: string | null = null;
  let parsedRows = 0;

  let lastRecordKind: "input" | "planner" | "generic" | "error" | "canceled" | null = null;
  let lastRecordStatus: string | null = null;
  let lastPlannerStatus: string | null = null;
  let lastPlannerToolCount = 0;
  let genericsSinceLastPlanner = 0;
  let hasInputAfterLastPlanner = false;

  let closingReply: string | null = null;
  let latestReplySnippet: string | null = null;
  let latestThinkingSnippet: string | null = null;
  let latestToolSnippet: string | null = null;
  let latestErrorSnippet: string | null = null;

  interface ParsedTranscriptRow {
    row: Record<string, unknown>;
    rowType: string;
    stepIndex: number | null;
    sortStep: number;
    lineOrder: number;
  }

  const parsedRecords: ParsedTranscriptRow[] = [];
  let inheritedStep = -1;
  for (let lineOrder = 0; lineOrder < slice.lines.length; lineOrder++) {
    let row: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(slice.lines[lineOrder]!);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      row = parsed as Record<string, unknown>;
    } catch {
      continue;
    }

    const rowType = typeof row.type === "string" ? row.type.trim().toUpperCase() : "";
    if (!rowType) continue;
    const stepIndex = typeof row.step_index === "number" && Number.isFinite(row.step_index)
      ? Math.trunc(row.step_index)
      : null;
    const sortStep = stepIndex !== null ? stepIndex : inheritedStep;
    inheritedStep = sortStep;
    parsedRecords.push({ row, rowType, stepIndex, sortStep, lineOrder });
  }

  parsedRecords.sort((a, b) => (a.sortStep - b.sortStep) || (a.lineOrder - b.lineOrder));

  const allEntries: SubagentEntry[] = [];
  let pendingTools: Array<Extract<SubagentEntry, { kind: "tool_call" }>> = [];

  for (const { row, rowType, stepIndex } of parsedRecords) {
    parsedRows++;

    const createdAt = normalizeTimestamp(row.created_at);
    if (createdAt) {
      if (!firstCreatedAt) firstCreatedAt = createdAt;
      lastCreatedAt = createdAt;
    }
    const rowStatus = typeof row.status === "string" ? row.status.trim().toUpperCase() : null;
    lastRecordStatus = rowStatus;

    if (INPUT_ROW_TYPES.has(rowType)) {
      const rawText = extractRowText(row.content);
      const cleaned = cleanMessageText(rawText);
      if (cleaned) {
        if (!firstPrompt) firstPrompt = cleaned;
        if (!userRequestPrompt && (rowType === "USER_REQUEST" || rowType === "USER_INPUT" || /<USER_REQUEST>/i.test(rawText))) {
          userRequestPrompt = cleaned;
        }
        if (includeEntries) {
          allEntries.push({
            kind: "message",
            stepIndex,
            createdAt,
            text: sliceUtf8(cleaned, 16_384),
          });
        }
      }
      lastRecordKind = "input";
      if (stepCount > 0) hasInputAfterLastPlanner = true;
      continue;
    }

    if (rowType === "ERROR") {
      lastRecordKind = "error";
      const errText = stripToolHeader(extractRowText(row.content ?? row.error ?? row.message));
      if (errText) latestErrorSnippet = oneLine(errText, 240);
      continue;
    }

    if (rowType === "CANCELED" || rowType === "CANCELLED" || rowType === "INTERRUPTED") {
      lastRecordKind = "canceled";
      continue;
    }

    if (rowType === "PLANNER_RESPONSE") {
      stepCount++;
      lastRecordKind = "planner";
      lastPlannerStatus = rowStatus;
      hasInputAfterLastPlanner = false;
      genericsSinceLastPlanner = 0;

      const rowModel = cleanString(row.model);
      if (rowModel) childModel = rowModel;

      const rowOutTokens = typeof row.output_tokens === "number" && Number.isFinite(row.output_tokens) && row.output_tokens > 0
        ? Math.trunc(row.output_tokens)
        : 0;
      outputTokens += rowOutTokens;

      const thinking = typeof row.thinking === "string" ? row.thinking.trim() : "";
      if (thinking) {
        latestThinkingSnippet = oneLine(thinking, 220);
        if (includeEntries) {
          allEntries.push({
            kind: "thinking",
            stepIndex,
            createdAt,
            text: sliceUtf8(thinking, 16_384),
          });
        }
      }

      const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      lastPlannerToolCount = calls.length;
      toolCallCount += calls.length;

      const content = extractRowText(row.content).trim();
      if (content) {
        latestReplySnippet = oneLine(content, 240);
        if (calls.length === 0 && (rowStatus === "DONE" || rowStatus === "COMPLETED" || rowStatus === null)) {
          closingReply = content;
        }
        if (includeEntries) {
          allEntries.push({
            kind: "reply",
            stepIndex,
            createdAt,
            text: sliceUtf8(content, 32_768),
          });
        }
      }

      if (rowStatus === "FAILED" || rowStatus === "ERROR") {
        const errMsg = extractRowText(row.error ?? row.content).trim();
        if (errMsg) latestErrorSnippet = oneLine(errMsg, 240);
      }

      pendingTools = [];
      for (const rawCall of calls) {
        const callObj = rawCall && typeof rawCall === "object" && !Array.isArray(rawCall)
          ? (rawCall as Record<string, unknown>)
          : {};
        const name = sliceCodeUnitsSafe(cleanString(callObj.name) ?? "tool", 160) || "tool";
        const args = callObj.args && typeof callObj.args === "object" && !Array.isArray(callObj.args)
          ? (callObj.args as Record<string, unknown>)
          : {};
        const summary = summarizeToolCall(name, args);
        latestToolSnippet = oneLine(summary ? `${name}: ${summary}` : name, 240);

        const toolEntry: Extract<SubagentEntry, { kind: "tool_call" }> = {
          kind: "tool_call",
          stepIndex,
          createdAt,
          name,
          summary: summary ? sliceChars(summary, 400) : null,
          output: null,
          outputTruncated: false,
          status: rowStatus === "FAILED" || rowStatus === "ERROR" ? "failed" : "running",
        };
        pendingTools.push(toolEntry);
        if (includeEntries) allEntries.push(toolEntry);
      }
      continue;
    }

    if (rowType === "GENERIC") {
      lastRecordKind = "generic";
      genericsSinceLastPlanner++;
      const paired = pendingTools.shift();
      const cleanedOut = stripToolHeader(extractRowText(row.content));
      if (paired) {
        if (cleanedOut) {
          const wasTruncated = cleanedOut.length > toolOutputLimit;
          paired.output = wasTruncated ? sliceChars(cleanedOut, toolOutputLimit) : cleanedOut;
          paired.outputTruncated = wasTruncated;
        } else {
          paired.output = null;
          paired.outputTruncated = false;
        }
        const failed =
          rowStatus === "FAILED" ||
          rowStatus === "ERROR" ||
          row.is_error === true ||
          /^Command exited with code (?!0\b)\d+/m.test(cleanedOut);
        paired.status = failed ? "failed" : "completed";
      }
      continue;
    }
  }

  // Exact Real Status Determination Algorithm
  let status: SubagentStatus;
  const terminalCanceled =
    lastRecordKind === "canceled" ||
    lastRecordStatus === "CANCELED" ||
    lastRecordStatus === "CANCELLED" ||
    lastRecordStatus === "INTERRUPTED" ||
    (lastRecordKind === "planner" && (
      lastPlannerStatus === "CANCELED" ||
      lastPlannerStatus === "CANCELLED" ||
      lastPlannerStatus === "INTERRUPTED"
    ));

  const terminalFailed =
    lastRecordKind === "error" ||
    lastRecordStatus === "ERROR" ||
    lastRecordStatus === "FAILED" ||
    (lastRecordKind === "planner" && (lastPlannerStatus === "ERROR" || lastPlannerStatus === "FAILED"));

  if (seed.killedOrStopped || terminalCanceled) {
    status = "stopped";
  } else if (terminalFailed) {
    status = "failed";
  } else if (!slice.exists || parsedRows === 0) {
    const parentFresh = seed.parentLogMtimeMs !== null && nowMs - seed.parentLogMtimeMs <= FRESH_ACTIVE_MS;
    status = parentFresh ? "running" : "stopped";
  } else if (
    stepCount > 0 &&
    !hasInputAfterLastPlanner &&
    (lastPlannerStatus === "DONE" || lastPlannerStatus === "COMPLETED") &&
    lastPlannerToolCount === 0
  ) {
    status = "completed";
  } else {
    // Unfinished step: RUNNING / IN_PROGRESS, pending tool_calls (fewer than N GENERICs or all N GENERICs awaiting closing PLANNER_RESPONSE), or new input message awaiting planner
    const childFresh = slice.mtimeMs !== null && nowMs - slice.mtimeMs <= FRESH_ACTIVE_MS;
    status = childFresh ? "running" : "stopped";
  }

  // Update any still-unpaired tool call entries if the subagent is no longer running
  if (status !== "running") {
    for (const pending of pendingTools) {
      if (pending.status === "running") {
        pending.status = status === "failed" ? "failed" : "stopped";
      }
    }
  }

  const effectivePrompt = userRequestPrompt ?? firstPrompt ?? seed.prompt;
  const promptPreview = oneLine(effectivePrompt, 200);
  const finalReply = closingReply ? sliceUtf8(closingReply, 32_768) : null;

  let latestActivity: string | null = null;
  if (status === "completed") {
    latestActivity = oneLine(closingReply, 240) ?? latestReplySnippet ?? latestToolSnippet ?? latestThinkingSnippet;
  } else if (status === "running") {
    latestActivity = latestToolSnippet ?? latestThinkingSnippet ?? latestReplySnippet ?? promptPreview;
  } else if (status === "failed") {
    latestActivity = latestErrorSnippet ?? latestToolSnippet ?? latestReplySnippet ?? latestThinkingSnippet;
  } else {
    latestActivity = latestReplySnippet ?? latestToolSnippet ?? latestThinkingSnippet ?? promptPreview;
  }

  const roleFallback = seed.kind === "swarm" ? "swarm-worker" : "subagent";
  const role = sliceCodeUnitsSafe(
    seed.role ||
    seed.typeName ||
    roleFallback,
    200,
  ) || roleFallback;

  const createdAt = firstCreatedAt ?? seed.createdAt ?? (slice.birthtimeMs ? new Date(slice.birthtimeMs).toISOString() : null);
  const updatedAt = lastCreatedAt ?? (slice.mtimeMs ? new Date(slice.mtimeMs).toISOString() : createdAt);

  const totalEntries = allEntries.length;
  const byteTruncated = slice.truncated;
  const entryTruncated = includeEntries && allEntries.length > effectiveMaxEntries;
  const truncated = Boolean(byteTruncated || entryTruncated);
  const canLoadMore = Boolean(
    (byteTruncated && slice.loadedBytes < MAX_SUBAGENT_READ_BYTES) ||
    (entryTruncated && effectiveMaxEntries < MAX_SUBAGENT_FULL_ENTRIES),
  );

  let entries = allEntries;
  if (entryTruncated) {
    entries = allEntries[0]?.kind === "message"
      ? [allEntries[0], ...allEntries.slice(-(effectiveMaxEntries - 1))]
      : allEntries.slice(-effectiveMaxEntries);
  }
  if (includeEntries && entries.length > 0) {
    entries = enforceEntriesTextBudget(entries);
  }

  const summary: SubagentSummary = {
    conversationId: seed.conversationId,
    parentConversationId: seed.parentConversationId,
    depth: seed.depth,
    kind: seed.kind,
    role,
    typeName: seed.typeName ? sliceCodeUnitsSafe(seed.typeName, 120) : null,
    model: normalizeModel(childModel, seed.model),
    status,
    stepCount,
    toolCallCount,
    outputTokens,
    createdAt,
    updatedAt,
    promptPreview,
    latestActivity,
  };

  return {
    summary,
    prompt: effectivePrompt ? sliceUtf8(effectivePrompt, 16_384) : null,
    finalReply,
    truncated,
    totalEntries,
    byteTruncated,
    entryTruncated,
    transcriptBytes: slice.transcriptBytes,
    loadedBytes: slice.loadedBytes,
    canLoadMore,
    entries,
  };
}

export async function scanSubagentTree(
  brain: string,
  rootConversationId: string,
  nowMs = Date.now(),
): Promise<{ ordered: SpawnSeed[]; byId: Map<string, SpawnSeed>; resolvedBrain: string | null }> {
  const resolvedBrain = await resolveBrainRoot(brain);
  const ordered: SpawnSeed[] = [];
  const byId = new Map<string, SpawnSeed>();
  if (!resolvedBrain) return { ordered, byId, resolvedBrain: null };

  const visited = new Set<string>([rootConversationId]);

  async function walk(parentId: string, depth: number) {
    if (depth > MAX_SUBAGENT_DEPTH || ordered.length >= MAX_SUBAGENTS) return;
    const direct = await discoverDirectChildren(resolvedBrain!, parentId, depth);
    const newlyAdded: SpawnSeed[] = [];
    for (const seed of direct) {
      if (visited.has(seed.conversationId) || ordered.length >= MAX_SUBAGENTS) continue;
      visited.add(seed.conversationId);
      ordered.push(seed);
      byId.set(seed.conversationId, seed);
      newlyAdded.push(seed);
    }
    if (depth < MAX_SUBAGENT_DEPTH && ordered.length < MAX_SUBAGENTS) {
      for (const child of newlyAdded) {
        if (ordered.length >= MAX_SUBAGENTS) break;
        await walk(child.conversationId, depth + 1);
      }
    }
  }

  await walk(rootConversationId, 1);
  return { ordered, byId, resolvedBrain };
}

type ManagedSessionCheck =
  | { available: false }
  | { available: true; rootConversationId: string | null };

async function checkManagedSession(paseo: Paseo, profiles: Profiles, agentId: string): Promise<ManagedSessionCheck> {
  const snapshot = (await paseo.agents.ref(agentId).refresh())?.agent;
  if (!snapshot || snapshot.internal) {
    return { available: false };
  }
  const managed =
    await profiles.manages(snapshot.provider) ||
    isAgy(snapshot.persistence?.provider) ||
    isAgy(snapshot.runtimeInfo?.provider);
  if (!managed) {
    return { available: false };
  }
  return { available: true, rootConversationId: conversation(snapshot.persistence) ?? null };
}

export function registerSubagents(server: PluginServerContext, brain: string, profiles: Profiles) {
  server.handle(listSubagents, async ({ agentId }, { paseo }): Promise<RpcOutput<typeof listSubagents>> => {
    if (process.platform !== "linux") {
      return { status: "unsupported", rootConversationId: null, items: [] };
    }
    const session = await checkManagedSession(paseo, profiles, agentId);
    if (!session.available) {
      return { status: "unavailable", rootConversationId: null, items: [] };
    }
    const { rootConversationId } = session;
    if (!rootConversationId) {
      return { status: "waiting", rootConversationId: null, items: [] };
    }

    const nowMs = Date.now();
    const { ordered, resolvedBrain } = await scanSubagentTree(brain, rootConversationId, nowMs);
    if (!resolvedBrain || ordered.length === 0) {
      return { status: "ready", rootConversationId, items: [] };
    }

    const items = await Promise.all(ordered.map(async (seed) => {
      try {
        const slice = await readTranscriptFile(resolvedBrain, seed.conversationId, false);
        return parseChildTranscript(seed, slice, { includeEntries: false }, nowMs).summary;
      } catch (error) {
        if (error instanceof UnsafeSubagentPathError) {
          return parseChildTranscript(
            { ...seed, killedOrStopped: true },
            {
              exists: false,
              mtimeMs: null,
              birthtimeMs: null,
              truncated: false,
              transcriptBytes: 0,
              loadedBytes: 0,
              lines: [],
              headFirstLine: null,
            },
            { includeEntries: false },
            nowMs,
          ).summary;
        }
        throw error;
      }
    }));

    const recheck = await checkManagedSession(paseo, profiles, agentId);
    if (!recheck.available) {
      return { status: "unavailable", rootConversationId: null, items: [] };
    }
    if (recheck.rootConversationId !== rootConversationId) {
      return { status: "waiting", rootConversationId: null, items: [] };
    }
    return { status: "ready", rootConversationId, items };
  });

  server.handle(readSubagent, async (input, { paseo }): Promise<SubagentDetail> => {
    const { agentId, childConversationId, maxEntries, maxBytes, fullToolOutput } = input;
    if (process.platform !== "linux") {
      throw new Error("Subagent inspection requires a Linux daemon.");
    }
    const session = await checkManagedSession(paseo, profiles, agentId);
    if (!session.available) {
      throw new Error("This Antigravity session is unavailable.");
    }
    const { rootConversationId } = session;
    if (!rootConversationId) {
      throw new Error("This Antigravity session has not started a conversation yet.");
    }

    const effectiveMaxBytes = clampInt(
      maxBytes,
      DEFAULT_SUBAGENT_TAIL_BYTES,
      MAX_SUBAGENT_READ_BYTES,
      DEFAULT_SUBAGENT_TAIL_BYTES,
    );
    const effectiveMaxEntries = clampInt(
      maxEntries,
      MAX_SUBAGENT_ENTRIES,
      MAX_SUBAGENT_FULL_ENTRIES,
      MAX_SUBAGENT_ENTRIES,
    );
    const effectiveFullToolOutput = fullToolOutput === true;

    const nowMs = Date.now();
    const { byId, resolvedBrain } = await scanSubagentTree(brain, rootConversationId, nowMs);
    const seed = byId.get(childConversationId);
    if (!seed || !resolvedBrain) {
      throw new Error("Subagent is outside the current conversation.");
    }

    // Strict O_NOFOLLOW verification on the target child conversation directory and transcript:
    // UnsafeSubagentPathError intentionally propagates to reject symlink/hardlink attacks.
    await inDirectory("/", brainSegments(resolvedBrain, childConversationId, []), async () => undefined).catch((error) => {
      if (error instanceof UnsafeSubagentPathError) throw error;
      if (!isMissingError(error)) throw error;
    });
    const slice = await readTranscriptFile(resolvedBrain, childConversationId, true, effectiveMaxBytes);
    const parsed = parseChildTranscript(
      seed,
      slice,
      {
        includeEntries: true,
        maxEntries: effectiveMaxEntries,
        fullToolOutput: effectiveFullToolOutput,
      },
      nowMs,
    );

    const recheck = await checkManagedSession(paseo, profiles, agentId);
    if (!recheck.available || recheck.rootConversationId !== rootConversationId) {
      throw new Error("Subagent is outside the current conversation.");
    }
    return parsed;
  });
}
