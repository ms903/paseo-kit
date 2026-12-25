import { constants as fs } from "node:fs";
import { lstat, open, opendir, readdir, realpath, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

export const AGY_SUBAGENT_ID_PREFIX = "agy-subagent:";
export const MAX_NATIVE_SUBAGENT_DEPTH = 4;
export const MAX_NATIVE_SUBAGENTS_PER_ROOT = 64;

const TAIL_BUDGET_BYTES = 512 * 1024;
const META_FILE_MAX_BYTES = 256 * 1024;
const FRESH_ACTIVE_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 512;
const MAX_REVERSE_BRAIN_DIRS = 4_096;

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const DIR_FLAGS =
  fs.O_RDONLY |
  (typeof fs.O_DIRECTORY === "number" ? fs.O_DIRECTORY : 0) |
  (typeof fs.O_NOFOLLOW === "number" ? fs.O_NOFOLLOW : 0);
const FILE_FLAGS =
  fs.O_RDONLY |
  (typeof fs.O_NOFOLLOW === "number" ? fs.O_NOFOLLOW : 0) |
  (typeof fs.O_NONBLOCK === "number" ? fs.O_NONBLOCK : 0);

export interface NativeAgySubagent {
  conversationId: string;
  parentConversationId: string;
  depth: number;
  kind: "subagent" | "swarm";
  title: string;
  model: string | null;
  status: "running" | "idle" | "closed";
  createdAt: string | null;
  updatedAt: string | null;
}

export function isAgyUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

export function normalizeAgyUuid(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : null;
}

/**
 * Slices a string to at most `maxUnits` UTF-16 code units without splitting a
 * UTF-16 surrogate pair (never leaving a dangling trailing high surrogate).
 */
export function sliceCodeUnitsSafe(text: string, maxUnits: number): string {
  const limit = Math.max(0, Math.trunc(maxUnits));
  if (limit === 0) return "";
  if (text.length <= limit) return text;
  let end = limit;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function cleanArg(value: unknown): unknown {
  let current = value;
  for (let depth = 0; depth < 2 && typeof current === "string"; depth++) {
    if (current.length > 128_000) break;
    const trimmed = current.trim();
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        current = JSON.parse(trimmed);
        continue;
      } catch {
        break;
      }
    }
    break;
  }
  return current;
}

function cleanString(value: unknown): string | null {
  const unpacked = cleanArg(value);
  if (typeof unpacked !== "string") return null;
  const trimmed = unpacked.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function cleanStringList(value: unknown): string[] {
  const unpacked = cleanArg(value);
  if (Array.isArray(unpacked)) {
    return unpacked.flatMap((entry) => {
      const item = cleanString(entry);
      return item ? [item] : [];
    });
  }
  const single = cleanString(unpacked);
  return single ? [single] : [];
}

function stripToolHeader(text: string): string {
  return text.replace(/^(?:(?:Created|Completed) At: [^\r\n]+\r?\n)+/, "").trim();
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
  return null;
}

function isStoppedState(value: string | null | undefined): boolean {
  if (!value) return false;
  return /(?:^|[^a-z0-9])(?:STOPPED|KILLED|TERMINATED|CANCELED|CANCELLED|DEAD)(?:$|[^a-z0-9])/i.test(value);
}

function isWaitingState(value: string | null | undefined): boolean {
  if (!value) return false;
  return /(?:^|[^a-z0-9])(?:WAITING|IDLE|SLEEPING|ASLEEP|PAUSED|STANDBY|DONE|COMPLETED|SWARM_WAIT)(?:$|[^a-z0-9])/i.test(value);
}

function isActiveState(value: string | null | undefined): boolean {
  if (!value) return false;
  return /(?:^|[^a-z0-9])(?:WORKING|RUNNING|ACTIVE|IN_PROGRESS|BUSY)(?:$|[^a-z0-9])/i.test(value);
}

function isCoordinatorRole(name: string | null | undefined): boolean {
  return typeof name === "string" && name.trim().toLowerCase() === "coordinator";
}

function childFdPath(parent: FileHandle, name: string): string {
  return `/proc/self/fd/${parent.fd}/${name}`;
}

async function openDirectorySafe<T>(
  resolvedRoot: string,
  segments: readonly string[],
  use: (dir: FileHandle, dirPath: string) => Promise<T>,
): Promise<T | null> {
  if (process.platform === "linux") {
    const allSegments = [...path.resolve(resolvedRoot).split("/").filter(Boolean), ...segments];
    const walk = async (target: string, remaining: readonly string[], logicalPath: string): Promise<T | null> => {
      let dir: FileHandle;
      try {
        dir = await open(target, DIR_FLAGS);
      } catch {
        return null;
      }
      try {
        const [next, ...rest] = remaining;
        if (!next) return await use(dir, logicalPath);
        return await walk(childFdPath(dir, next), rest, path.join(logicalPath, next));
      } finally {
        await dir.close();
      }
    };
    return walk("/", allSegments, "/");
  }

  let current = path.resolve(resolvedRoot);
  for (const segment of segments) {
    current = path.join(current, segment);
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return null;
  }
  let dir: FileHandle;
  try {
    dir = await open(current, DIR_FLAGS);
  } catch {
    return null;
  }
  try {
    return await use(dir, current);
  } finally {
    await dir.close();
  }
}

async function openRegularFileSafe(dir: FileHandle, dirPath: string, name: string): Promise<FileHandle | null> {
  const target = process.platform === "linux" ? childFdPath(dir, name) : path.join(dirPath, name);
  if (process.platform !== "linux") {
    const info = await lstat(target).catch(() => null);
    if (!info || info.isSymbolicLink() || !info.isFile()) return null;
  }
  try {
    const file = await open(target, FILE_FLAGS);
    try {
      const st = await file.stat();
      if (!st.isFile() || st.nlink !== 1) {
        await file.close();
        return null;
      }
      return file;
    } catch {
      await file.close();
      return null;
    }
  } catch {
    return null;
  }
}

async function statRegularFileSafe(dir: FileHandle, dirPath: string, name: string): Promise<string | null> {
  const file = await openRegularFileSafe(dir, dirPath, name);
  if (!file) return null;
  try {
    const st = await file.stat();
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.nlink}`;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

async function readRegularJsonFileSafe(dir: FileHandle, dirPath: string, name: string): Promise<unknown | null> {
  const file = await openRegularFileSafe(dir, dirPath, name);
  if (!file) return null;
  try {
    const st = await file.stat();
    if (st.size > META_FILE_MAX_BYTES) return null;
    const buffer = Buffer.alloc(st.size);
    let readBytes = 0;
    while (readBytes < st.size) {
      const { bytesRead } = await file.read(buffer, readBytes, st.size - readBytes, readBytes);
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

interface TailTranscriptRead {
  exists: boolean;
  mtimeMs: number | null;
  birthtimeMs: number | null;
  lines: string[];
}

async function readTranscriptTailSafe(resolvedBrain: string, conversationId: string): Promise<TailTranscriptRead> {
  const result = await openDirectorySafe(resolvedBrain, [conversationId, ".system_generated", "logs"], async (dir, dirPath) => {
    const file = await openRegularFileSafe(dir, dirPath, "transcript.jsonl");
    if (!file) return null;
    try {
      const st = await file.stat();
      const truncated = st.size > TAIL_BUDGET_BYTES;
      const count = Math.min(st.size, TAIL_BUDGET_BYTES);
      const offset = st.size - count;
      const buffer = Buffer.alloc(count);
      let readBytes = 0;
      while (readBytes < count) {
        const { bytesRead } = await file.read(buffer, readBytes, count - readBytes, offset + readBytes);
        if (!bytesRead) break;
        readBytes += bytesRead;
      }
      const rawLines = buffer.toString("utf8", 0, readBytes).split(/\r?\n/);
      if (truncated) rawLines.shift();
      return {
        exists: true,
        mtimeMs: st.mtimeMs,
        birthtimeMs: st.birthtimeMs || st.mtimeMs,
        lines: rawLines.filter((line) => line.trim().length > 0),
      };
    } finally {
      await file.close();
    }
  });
  return result ?? { exists: false, mtimeMs: null, birthtimeMs: null, lines: [] };
}

function geminiDirectory(override?: string): string {
  return override || process.env.GEMINI_DIR || path.join(homedir(), ".gemini");
}

/**
 * Discovers Antigravity brain directories using the exact same `$GEMINI_DIR` store filter as
 * `server/antigravity.ts`. Top-level `brain` symlinks are resolved via `realpath` to support
 * profile-shared brain links, while everything inside `<brain>/<conversationId>` enforces strict
 * non-symlink & single-hardlink checks.
 */
export async function discoverAgyBrainRoots(geminiDir?: string): Promise<string[]> {
  const root = geminiDirectory(geminiDir);
  const stores = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const resolvedRoots: string[] = [];
  const seen = new Set<string>();
  for (const store of stores) {
    if (
      !store.isDirectory() ||
      !/^antigravity(?:$|-)/.test(store.name) ||
      /backup|browser|scratch/i.test(store.name)
    ) {
      continue;
    }
    const candidate = path.join(root, store.name, "brain");
    const resolved = await realpath(candidate).catch(() => null);
    if (!resolved || seen.has(resolved)) continue;
    const info = await lstat(resolved).catch(() => null);
    if (!info || !info.isDirectory()) continue;
    seen.add(resolved);
    resolvedRoots.push(resolved);
  }
  return resolvedRoots;
}

const swarmRecordSchema = z.record(z.string(), z.unknown());
const swarmMemberSchema = z.object({
  conversationId: z.string().nullish(),
  conversation_id: z.string().nullish(),
  name: z.unknown().optional(),
  role: z.unknown().optional(),
  model: z.unknown().optional(),
  state: z.unknown().optional(),
  phase: z.unknown().optional(),
  desired_state: z.unknown().optional(),
  desiredState: z.unknown().optional(),
  wake_mode: z.unknown().optional(),
  wakeMode: z.unknown().optional(),
  killed: z.boolean().nullish(),
  created_at: z.unknown().optional(),
  createdAt: z.unknown().optional(),
  updated_at: z.unknown().optional(),
  updatedAt: z.unknown().optional(),
});

interface ParsedSwarmMember {
  conversationId: string;
  name: string | null;
  role: string | null;
  model: string | null;
  stopped: boolean;
  waiting: boolean;
  active: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

function extractConversationIds(text: string | null | undefined): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const pattern = /["']?conversation(?:Id|_id)["']?\s*:\s*["']([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})["']/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const normalized = normalizeAgyUuid(match[1]);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      if (seen.size >= MAX_NATIVE_SUBAGENTS_PER_ROOT) break;
    }
  }
  return [...seen];
}

function extractSwarmMembersFromValue(parsed: unknown, action?: string | null): ParsedSwarmMember[] {
  const root = swarmRecordSchema.safeParse(parsed).data;
  const groups = action === "add" ? ["added", "spawned", "workers", "members"] : ["members", "workers", "added", "spawned"];
  const candidates: unknown[] = Array.isArray(parsed)
    ? parsed
    : [
        parsed,
        ...groups.flatMap((key) => {
          const group = root?.[key];
          if (Array.isArray(group)) return group;
          const dict = swarmRecordSchema.safeParse(group).data;
          return dict
            ? Object.entries(dict).map(([memberName, entry]) =>
                entry && typeof entry === "object" && !Array.isArray(entry)
                  ? { name: memberName, ...(entry as Record<string, unknown>) }
                  : entry,
              )
            : [];
        }),
        ...(root && !groups.some((key) => root[key] !== undefined)
          ? Object.entries(root).map(([memberName, entry]) =>
              entry && typeof entry === "object" && !Array.isArray(entry)
                ? { name: memberName, ...(entry as Record<string, unknown>) }
                : entry,
            )
          : []),
      ];

  const seen = new Set<string>();
  const workers: ParsedSwarmMember[] = [];
  for (const item of candidates) {
    const member = swarmMemberSchema.safeParse(item).data;
    const id = normalizeAgyUuid(member?.conversationId ?? member?.conversation_id);
    if (!id || seen.has(id)) continue;
    const name = cleanString(member?.name);
    const role = cleanString(member?.role);
    if (isCoordinatorRole(name) || isCoordinatorRole(role)) continue;
    seen.add(id);

    const stateStr = cleanString(member?.state);
    const phaseStr = cleanString(member?.phase);
    const desiredStr = cleanString(member?.desired_state ?? member?.desiredState);
    const wakeStr = cleanString(member?.wake_mode ?? member?.wakeMode);

    const stopped =
      member?.killed === true ||
      isStoppedState(stateStr) ||
      isStoppedState(phaseStr) ||
      isStoppedState(desiredStr);
    const active = !stopped && (isActiveState(phaseStr) || isActiveState(stateStr));
    const waiting =
      !stopped &&
      !active &&
      (isWaitingState(phaseStr) ||
        isWaitingState(stateStr) ||
        isWaitingState(desiredStr) ||
        isWaitingState(wakeStr));

    workers.push({
      conversationId: id,
      name: name ? sliceCodeUnitsSafe(name, 160) : null,
      role: role ? sliceCodeUnitsSafe(role, 160) : null,
      model: normalizeModel(cleanString(member?.model)),
      stopped,
      waiting,
      active,
      createdAt: normalizeTimestamp(member?.created_at ?? member?.createdAt),
      updatedAt: normalizeTimestamp(member?.updated_at ?? member?.updatedAt),
    });
    if (workers.length >= MAX_NATIVE_SUBAGENTS_PER_ROOT) break;
  }
  return workers;
}

function extractSwarmMembersFromText(content: string | null | undefined, action?: string | null): ParsedSwarmMember[] {
  if (!content) return [];
  const cleaned = stripToolHeader(content);
  const jsonBlock = cleaned.match(/[\[{][\s\S]*[\]}]/)?.[0];
  if (jsonBlock && jsonBlock.length <= 256_000) {
    try {
      const workers = extractSwarmMembersFromValue(JSON.parse(jsonBlock), action);
      if (workers.length > 0) return workers;
    } catch {
      // Fall back to UUID regex extraction below.
    }
  }
  return extractConversationIds(cleaned).map((conversationId) => ({
    conversationId,
    name: null,
    role: null,
    model: null,
    stopped: false,
    waiting: false,
    active: false,
    createdAt: null,
    updatedAt: null,
  }));
}

const subagentFileSchema = z.object({
  conversationId: z.string().nullish(),
  state: z.string().nullish(),
  killed: z.boolean().nullish(),
  spawnStepIndex: z.number().nullish(),
  subagentDescriptor: z
    .object({
      typeName: z.unknown().optional(),
      role: z.unknown().optional(),
      model: z.unknown().optional(),
    })
    .nullish(),
});

interface RawChildSeed {
  conversationId: string;
  kind: "subagent" | "swarm";
  role: string | null;
  typeName: string | null;
  model: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  spawnStepIndex: number | null;
  killedOrStopped: boolean;
  swarmWaiting: boolean;
  swarmActive: boolean;
  parentLogMtimeMs: number | null;
}

interface ParsedChildTranscript {
  exists: boolean;
  mtimeMs: number | null;
  birthtimeMs: number | null;
  model: string | null;
  firstCreatedAt: string | null;
  lastCreatedAt: string | null;
  stepCount: number;
  parsedRows: number;
  lastRecordKind: "input" | "planner" | "generic" | "error" | "canceled" | null;
  lastRecordStatus: string | null;
  lastPlannerStatus: string | null;
  lastPlannerToolCount: number;
  hasInputAfterLastPlanner: boolean;
  waitingSwarm: boolean;
}

const parentDiscoveryCache = new Map<string, { fingerprint: string; children: RawChildSeed[] }>();
const childTranscriptCache = new Map<string, { fingerprint: string; parsed: ParsedChildTranscript }>();

function lruSet<K, V>(map: Map<K, V>, key: K, value: V) {
  map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

export function clearNativeSubagentCaches() {
  parentDiscoveryCache.clear();
  childTranscriptCache.clear();
}

async function parentFingerprint(resolvedBrain: string, parentUuid: string): Promise<string | null> {
  const result = await openDirectorySafe(resolvedBrain, [parentUuid, ".system_generated"], async (sysDir, sysPath) => {
    const swarmSig = await openDirectorySafe(resolvedBrain, [parentUuid, ".system_generated", "swarm"], (dir, dirPath) =>
      statRegularFileSafe(dir, dirPath, "members.json"),
    );
    const logSig = await openDirectorySafe(resolvedBrain, [parentUuid, ".system_generated", "logs"], (dir, dirPath) =>
      statRegularFileSafe(dir, dirPath, "transcript.jsonl"),
    );
    const subSig = await openDirectorySafe(resolvedBrain, [parentUuid, ".system_generated", "subagents"], async (dir, dirPath) => {
      const entries = await opendir(process.platform === "linux" ? `/proc/self/fd/${dir.fd}` : dirPath).catch(() => null);
      if (!entries) return null;
      const items: string[] = [];
      let budget = 96;
      try {
        while (budget-- > 0) {
          const entry = await entries.read();
          if (!entry) break;
          if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
          const sig = await statRegularFileSafe(dir, dirPath, entry.name);
          if (sig) items.push(`${entry.name}=${sig}`);
        }
      } finally {
        await entries.close();
      }
      items.sort();
      return items.join(";");
    });
    void sysDir;
    void sysPath;
    if (!swarmSig && !logSig && !subSig) return null;
    return JSON.stringify([swarmSig, logSig, subSig]);
  });
  return result;
}

async function readSubagentJsonDirSafe(resolvedBrain: string, parentUuid: string) {
  const results = new Map<
    string,
    {
      role: string | null;
      typeName: string | null;
      model: string | null;
      spawnStepIndex: number | null;
      stopped: boolean;
    }
  >();
  await openDirectorySafe(resolvedBrain, [parentUuid, ".system_generated", "subagents"], async (dir, dirPath) => {
    const entries = await opendir(process.platform === "linux" ? `/proc/self/fd/${dir.fd}` : dirPath).catch(() => null);
    if (!entries) return;
    let budget = 96;
    try {
      while (budget-- > 0) {
        const entry = await entries.read();
        if (!entry) break;
        if (!entry.isFile() || !entry.name.endsWith(".json") || entry.name.startsWith(".")) continue;
        const raw = await readRegularJsonFileSafe(dir, dirPath, entry.name);
        const parsed = subagentFileSchema.safeParse(raw).data;
        if (!parsed) continue;
        const childId = normalizeAgyUuid(parsed.conversationId) ?? normalizeAgyUuid(entry.name.slice(0, -5));
        if (!childId || childId === parentUuid) continue;
        const role = cleanString(parsed.subagentDescriptor?.role);
        if (isCoordinatorRole(role)) continue;
        results.set(childId, {
          role: role ? sliceCodeUnitsSafe(role, 160) : null,
          typeName: cleanString(parsed.subagentDescriptor?.typeName),
          model: normalizeModel(cleanString(parsed.subagentDescriptor?.model)),
          spawnStepIndex:
            typeof parsed.spawnStepIndex === "number" && Number.isFinite(parsed.spawnStepIndex)
              ? Math.trunc(parsed.spawnStepIndex)
              : null,
          stopped: parsed.killed === true || isStoppedState(parsed.state),
        });
      }
    } finally {
      await entries.close();
    }
  });
  return results;
}

async function readSwarmMembersSafe(resolvedBrain: string, parentUuid: string): Promise<ParsedSwarmMember[]> {
  const raw = await openDirectorySafe(resolvedBrain, [parentUuid, ".system_generated", "swarm"], (dir, dirPath) =>
    readRegularJsonFileSafe(dir, dirPath, "members.json"),
  );
  if (!raw || typeof raw !== "object") return [];
  return extractSwarmMembersFromValue(raw, "members").filter((m) => m.conversationId !== parentUuid);
}

async function discoverDirectNativeChildren(resolvedBrain: string, parentUuid: string): Promise<RawChildSeed[]> {
  const cacheKey = `${resolvedBrain}\0${parentUuid}`;
  const fingerprint = await parentFingerprint(resolvedBrain, parentUuid);
  if (!fingerprint) {
    parentDiscoveryCache.delete(cacheKey);
    return [];
  }
  const cached = parentDiscoveryCache.get(cacheKey);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.children;
  }

  const [transcript, subagentFiles, swarmMembers] = await Promise.all([
    readTranscriptTailSafe(resolvedBrain, parentUuid),
    readSubagentJsonDirSafe(resolvedBrain, parentUuid),
    readSwarmMembersSafe(resolvedBrain, parentUuid),
  ]);

  const seeds = new Map<string, RawChildSeed>();
  const order: string[] = [];
  const swarmNameToIds = new Map<string, Set<string>>();

  function upsertSeed(id: string, patch: Partial<RawChildSeed> & { kind?: "subagent" | "swarm" }) {
    if (id === parentUuid || isCoordinatorRole(patch.role)) return;
    const existing = seeds.get(id);
    if (!existing) {
      const created: RawChildSeed = {
        conversationId: id,
        kind: patch.kind ?? "subagent",
        role: patch.role ? sliceCodeUnitsSafe(patch.role, 160) : null,
        typeName: patch.typeName ? sliceCodeUnitsSafe(patch.typeName, 120) : null,
        model: normalizeModel(patch.model),
        createdAt: patch.createdAt ?? null,
        updatedAt: patch.updatedAt ?? null,
        spawnStepIndex: patch.spawnStepIndex ?? null,
        killedOrStopped: patch.killedOrStopped ?? false,
        swarmWaiting: patch.swarmWaiting ?? false,
        swarmActive: patch.swarmActive ?? false,
        parentLogMtimeMs: transcript.mtimeMs,
      };
      seeds.set(id, created);
      order.push(id);
      return created;
    }
    if (patch.kind === "swarm") existing.kind = "swarm";
    if (!existing.role && patch.role) existing.role = sliceCodeUnitsSafe(patch.role, 160);
    if (!existing.typeName && patch.typeName) existing.typeName = sliceCodeUnitsSafe(patch.typeName, 120);
    existing.model = normalizeModel(existing.model, patch.model);
    if (!existing.createdAt && patch.createdAt) existing.createdAt = patch.createdAt;
    if (patch.updatedAt && (!existing.updatedAt || patch.updatedAt > existing.updatedAt)) existing.updatedAt = patch.updatedAt;
    if (existing.spawnStepIndex === null && patch.spawnStepIndex !== undefined) existing.spawnStepIndex = patch.spawnStepIndex;
    if (patch.killedOrStopped) {
      existing.killedOrStopped = true;
      existing.swarmActive = false;
    }
    if (patch.swarmWaiting !== undefined) existing.swarmWaiting = patch.swarmWaiting;
    if (patch.swarmActive !== undefined) existing.swarmActive = patch.swarmActive;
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

  interface PendingCall {
    name: string;
    args: Record<string, unknown>;
    createdAt: string | null;
    stepIndex: number | null;
  }
  let pendingCalls: PendingCall[] = [];
  const explicitKilledIds = new Set<string>();
  const explicitKilledSwarmNames = new Set<string>();
  let lastKillAllStepIndex: number | null = null;

  function applyKillCall(call: PendingCall, genericContent: string | null) {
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
          const id = normalizeAgyUuid(rawId);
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
      const stepIndex =
        typeof record.step_index === "number" && Number.isFinite(record.step_index) ? Math.trunc(record.step_index) : null;
      const calls = Array.isArray(record.tool_calls) ? record.tool_calls.slice(0, 64) : [];
      pendingCalls = calls.map((rawCall) => {
        const obj = rawCall && typeof rawCall === "object" && !Array.isArray(rawCall) ? (rawCall as Record<string, unknown>) : {};
        const args = obj.args && typeof obj.args === "object" && !Array.isArray(obj.args) ? (obj.args as Record<string, unknown>) : {};
        return { name: typeof obj.name === "string" ? obj.name : "", args, createdAt, stepIndex };
      });
      continue;
    }
    if (record.type !== "GENERIC") continue;
    const call = pendingCalls.shift();
    if (!call) continue;
    const content = extractRowText(record.content);

    if (call.name === "invoke_subagent") {
      const explicitMatch = /Created the following subagent:[\s\S]*?"conversationId"\s*:\s*"([\da-f-]{36})"/i.exec(content);
      const childId = normalizeAgyUuid(explicitMatch?.[1] ?? extractConversationIds(content)[0]);
      if (!childId || childId === parentUuid) continue;
      upsertSeed(childId, {
        kind: "subagent",
        role: cleanString(call.args.Role ?? call.args.role),
        typeName: cleanString(call.args.TypeName ?? call.args.typeName),
        model: cleanString(call.args.Model ?? call.args.model),
        createdAt: call.createdAt,
        spawnStepIndex: call.stepIndex,
      });
    } else if (call.name === "swarm") {
      const action = cleanString(call.args.action ?? call.args.Action)?.toLowerCase();
      if (action === "add") {
        const workers = extractSwarmMembersFromText(content, "add");
        const baseName = cleanString(call.args.name ?? call.args.Name);
        const callModel = cleanString(call.args.model ?? call.args.Model);
        workers.forEach((worker, idx) => {
          if (worker.conversationId === parentUuid) return;
          const workerName =
            worker.name ?? worker.role ?? (baseName ? (workers.length > 1 ? `${baseName}-${idx + 1}` : baseName) : null);
          if (isCoordinatorRole(workerName)) return;
          upsertSeed(worker.conversationId, {
            kind: "swarm",
            role: workerName,
            typeName: "swarm",
            model: normalizeModel(worker.model, callModel),
            createdAt: worker.createdAt ?? call.createdAt,
            updatedAt: worker.updatedAt,
            spawnStepIndex: call.stepIndex,
            killedOrStopped: worker.stopped,
            swarmWaiting: worker.waiting,
            swarmActive: worker.active,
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

  // Merge subagents/*.json descriptors (ordered by spawnStepIndex)
  const sortedSubagentFiles = [...subagentFiles.entries()].sort(
    (a, b) => (a[1].spawnStepIndex ?? Number.MAX_SAFE_INTEGER) - (b[1].spawnStepIndex ?? Number.MAX_SAFE_INTEGER),
  );
  for (const [childId, meta] of sortedSubagentFiles) {
    if (childId === parentUuid) continue;
    upsertSeed(childId, {
      kind: "subagent",
      role: meta.role,
      typeName: meta.typeName,
      model: meta.model,
      spawnStepIndex: meta.spawnStepIndex,
      killedOrStopped: meta.stopped,
    });
  }

  // Merge swarm/members.json descriptors (authoritative live swarm state)
  for (const member of swarmMembers) {
    if (member.conversationId === parentUuid) continue;
    const memberName = member.name ?? member.role;
    if (isCoordinatorRole(memberName)) continue;
    upsertSeed(member.conversationId, {
      kind: "swarm",
      role: memberName,
      typeName: "swarm",
      model: member.model,
      createdAt: member.createdAt,
      updatedAt: member.updatedAt,
      killedOrStopped: member.stopped,
      swarmWaiting: member.waiting,
      swarmActive: member.active,
    });
    rememberSwarmName(memberName, member.conversationId);
  }

  for (const seed of seeds.values()) {
    if (explicitKilledIds.has(seed.conversationId)) {
      seed.killedOrStopped = true;
      seed.swarmActive = false;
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
      seed.swarmActive = false;
    }
  }

  const children = order.map((id) => seeds.get(id)!);
  lruSet(parentDiscoveryCache, cacheKey, { fingerprint, children });
  return children;
}

const INPUT_ROW_TYPES = new Set([
  "SYSTEM_MESSAGE",
  "USER_REQUEST",
  "USER_INPUT",
  "USER_MESSAGE",
  "HUMAN_MESSAGE",
  "USER",
]);

async function inspectChildTranscript(resolvedBrain: string, childUuid: string): Promise<ParsedChildTranscript> {
  const cacheKey = `${resolvedBrain}\0${childUuid}`;
  const fingerprint = await openDirectorySafe(resolvedBrain, [childUuid, ".system_generated", "logs"], (dir, dirPath) =>
    statRegularFileSafe(dir, dirPath, "transcript.jsonl"),
  );
  if (!fingerprint) {
    childTranscriptCache.delete(cacheKey);
    return {
      exists: false,
      mtimeMs: null,
      birthtimeMs: null,
      model: null,
      firstCreatedAt: null,
      lastCreatedAt: null,
      stepCount: 0,
      parsedRows: 0,
      lastRecordKind: null,
      lastRecordStatus: null,
      lastPlannerStatus: null,
      lastPlannerToolCount: 0,
      hasInputAfterLastPlanner: false,
      waitingSwarm: false,
    };
  }
  const cached = childTranscriptCache.get(cacheKey);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.parsed;
  }

  const slice = await readTranscriptTailSafe(resolvedBrain, childUuid);
  interface ParsedRow {
    row: Record<string, unknown>;
    rowType: string;
    sortStep: number;
    lineOrder: number;
  }
  const parsedRecords: ParsedRow[] = [];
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
    const stepIndex = typeof row.step_index === "number" && Number.isFinite(row.step_index) ? Math.trunc(row.step_index) : null;
    const sortStep = stepIndex !== null ? stepIndex : inheritedStep;
    inheritedStep = sortStep;
    parsedRecords.push({ row, rowType, sortStep, lineOrder });
  }
  parsedRecords.sort((a, b) => a.sortStep - b.sortStep || a.lineOrder - b.lineOrder);

  let model: string | null = null;
  let firstCreatedAt: string | null = null;
  let lastCreatedAt: string | null = null;
  let stepCount = 0;
  let parsedRows = 0;
  let lastRecordKind: ParsedChildTranscript["lastRecordKind"] = null;
  let lastRecordStatus: string | null = null;
  let lastPlannerStatus: string | null = null;
  let lastPlannerToolCount = 0;
  let hasInputAfterLastPlanner = false;
  let pendingToolNames: string[] = [];

  for (const { row, rowType } of parsedRecords) {
    parsedRows++;
    const createdAt = normalizeTimestamp(row.created_at);
    if (createdAt) {
      if (!firstCreatedAt) firstCreatedAt = createdAt;
      lastCreatedAt = createdAt;
    }
    const rowStatus = typeof row.status === "string" ? row.status.trim().toUpperCase() : null;
    lastRecordStatus = rowStatus;

    if (INPUT_ROW_TYPES.has(rowType)) {
      lastRecordKind = "input";
      if (stepCount > 0) hasInputAfterLastPlanner = true;
      continue;
    }
    if (rowType === "ERROR") {
      lastRecordKind = "error";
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
      const rowModel = normalizeModel(cleanString(row.model));
      if (rowModel) model = rowModel;
      const calls = Array.isArray(row.tool_calls) ? row.tool_calls : [];
      lastPlannerToolCount = calls.length;
      pendingToolNames = calls.map((rawCall) => {
        const obj = rawCall && typeof rawCall === "object" && !Array.isArray(rawCall) ? (rawCall as Record<string, unknown>) : {};
        return (cleanString(obj.name) ?? "").toLowerCase();
      });
      continue;
    }
    if (rowType === "GENERIC") {
      lastRecordKind = "generic";
      pendingToolNames.shift();
      continue;
    }
  }

  const waitingSwarm =
    pendingToolNames.length > 0 && pendingToolNames.every((name) => name === "swarm_wait" || name === "wait");

  const parsed: ParsedChildTranscript = {
    exists: slice.exists,
    mtimeMs: slice.mtimeMs,
    birthtimeMs: slice.birthtimeMs,
    model,
    firstCreatedAt,
    lastCreatedAt,
    stepCount,
    parsedRows,
    lastRecordKind,
    lastRecordStatus,
    lastPlannerStatus,
    lastPlannerToolCount,
    hasInputAfterLastPlanner,
    waitingSwarm,
  };
  lruSet(childTranscriptCache, cacheKey, { fingerprint, parsed });
  return parsed;
}

function resolveNativeChildStatus(seed: RawChildSeed, transcript: ParsedChildTranscript, nowMs: number): "running" | "idle" | "closed" {
  const terminalCanceled =
    transcript.lastRecordKind === "canceled" ||
    transcript.lastRecordStatus === "CANCELED" ||
    transcript.lastRecordStatus === "CANCELLED" ||
    transcript.lastRecordStatus === "INTERRUPTED" ||
    (transcript.lastRecordKind === "planner" &&
      (transcript.lastPlannerStatus === "CANCELED" ||
        transcript.lastPlannerStatus === "CANCELLED" ||
        transcript.lastPlannerStatus === "INTERRUPTED"));

  const terminalFailed =
    transcript.lastRecordKind === "error" ||
    transcript.lastRecordStatus === "ERROR" ||
    transcript.lastRecordStatus === "FAILED" ||
    (transcript.lastRecordKind === "planner" &&
      (transcript.lastPlannerStatus === "ERROR" || transcript.lastPlannerStatus === "FAILED"));

  if (seed.killedOrStopped || terminalCanceled || terminalFailed) {
    return "closed";
  }
  if (seed.swarmWaiting || transcript.waitingSwarm) {
    return "idle";
  }
  if (seed.swarmActive) {
    const activityAt = transcript.mtimeMs ?? seed.parentLogMtimeMs;
    return activityAt !== null && nowMs - activityAt <= FRESH_ACTIVE_MS ? "running" : "idle";
  }
  if (!transcript.exists || transcript.parsedRows === 0) {
    const parentFresh = seed.parentLogMtimeMs !== null && nowMs - seed.parentLogMtimeMs <= FRESH_ACTIVE_MS;
    return seed.kind === "subagent" && parentFresh ? "running" : "idle";
  }
  if (
    transcript.stepCount > 0 &&
    !transcript.hasInputAfterLastPlanner &&
    (transcript.lastPlannerStatus === "DONE" || transcript.lastPlannerStatus === "COMPLETED") &&
    transcript.lastPlannerToolCount === 0
  ) {
    return "idle";
  }
  const childFresh = transcript.mtimeMs !== null && nowMs - transcript.mtimeMs <= FRESH_ACTIVE_MS;
  return childFresh ? "running" : "idle";
}

export async function discoverNativeAgySubagents(
  rootConversationId: string,
  options: { geminiDir?: string; nowMs?: number; parentCreatedAt?: string } = {},
): Promise<NativeAgySubagent[]> {
  const rootUuid = normalizeAgyUuid(rootConversationId);
  if (!rootUuid) return [];
  const nowMs = options.nowMs ?? Date.now();
  const brainRoots = await discoverAgyBrainRoots(options.geminiDir);
  if (brainRoots.length === 0) return [];

  const visited = new Set<string>([rootUuid]);
  const results: NativeAgySubagent[] = [];

  for (const resolvedBrain of brainRoots) {
    const walk = async (parentUuid: string, depth: number) => {
      if (depth > MAX_NATIVE_SUBAGENT_DEPTH || results.length >= MAX_NATIVE_SUBAGENTS_PER_ROOT) return;
      const direct = await discoverDirectNativeChildren(resolvedBrain, parentUuid);
      const newlyAdded: RawChildSeed[] = [];
      for (const seed of direct) {
        if (visited.has(seed.conversationId) || results.length >= MAX_NATIVE_SUBAGENTS_PER_ROOT) continue;
        visited.add(seed.conversationId);
        newlyAdded.push(seed);
      }
      if (newlyAdded.length === 0) return;

      const inspected = await Promise.all(
        newlyAdded.map(async (seed) => {
          const transcript = await inspectChildTranscript(resolvedBrain, seed.conversationId);
          const status = resolveNativeChildStatus(seed, transcript, nowMs);
          const fallbackTitle = seed.kind === "swarm" ? "swarm-worker" : "subagent";
          const title = sliceCodeUnitsSafe(seed.role || seed.typeName || fallbackTitle, 160) || fallbackTitle;
          const createdAt =
            transcript.firstCreatedAt ??
            seed.createdAt ??
            (transcript.birthtimeMs ? new Date(transcript.birthtimeMs).toISOString() : options.parentCreatedAt ?? null);
          const updatedAt =
            transcript.lastCreatedAt ??
            seed.updatedAt ??
            (transcript.mtimeMs ? new Date(transcript.mtimeMs).toISOString() : createdAt);
          return {
            conversationId: seed.conversationId,
            parentConversationId: parentUuid,
            depth,
            kind: seed.kind,
            title,
            model: normalizeModel(transcript.model, seed.model),
            status,
            createdAt,
            updatedAt,
          } satisfies NativeAgySubagent;
        }),
      );

      for (const item of inspected) {
        if (results.length >= MAX_NATIVE_SUBAGENTS_PER_ROOT) break;
        results.push(item);
      }
      if (depth < MAX_NATIVE_SUBAGENT_DEPTH && results.length < MAX_NATIVE_SUBAGENTS_PER_ROOT) {
        for (const item of inspected) {
          if (results.length >= MAX_NATIVE_SUBAGENTS_PER_ROOT) break;
          await walk(item.conversationId, depth + 1);
        }
      }
    };

    await walk(rootUuid, 1);
  }

  return results;
}

/**
 * Builds a `childUuid (lowercase) -> parentUuid` reverse index across a single Antigravity `brain/`
 * directory by inspecting `.system_generated/swarm/members.json` and `.system_generated/subagents/*.json`
 * with strict non-symlink & single-hardlink checks. Used by request attribution for forked swarm workers.
 */
export async function buildBrainReverseParentMap(brainDir: string): Promise<Map<string, string>> {
  const reverse = new Map<string, string>();
  const resolved = await realpath(brainDir).catch(() => null);
  if (!resolved) return reverse;
  const info = await lstat(resolved).catch(() => null);
  if (!info || !info.isDirectory()) return reverse;

  const entries = await opendir(resolved).catch(() => null);
  if (!entries) return reverse;
  const parentDirs: string[] = [];
  let budget = MAX_REVERSE_BRAIN_DIRS;
  try {
    while (budget-- > 0) {
      const entry = await entries.read();
      if (!entry) break;
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (UUID_RE.test(entry.name)) parentDirs.push(entry.name);
    }
  } finally {
    await entries.close();
  }

  for (let i = 0; i < parentDirs.length; i += 16) {
    await Promise.all(
      parentDirs.slice(i, i + 16).map(async (parentDir) => {
        const parentLower = parentDir.toLowerCase();
        const [swarmMembers, subagentFiles] = await Promise.all([
          readSwarmMembersSafe(resolved, parentDir),
          readSubagentJsonDirSafe(resolved, parentDir),
        ]);
        for (const member of swarmMembers) {
          if (member.conversationId !== parentLower && !reverse.has(member.conversationId)) {
            reverse.set(member.conversationId, parentLower);
          }
        }
        for (const childId of subagentFiles.keys()) {
          if (childId !== parentLower && !reverse.has(childId)) {
            reverse.set(childId, parentLower);
          }
        }
      }),
    );
  }
  return reverse;
}
