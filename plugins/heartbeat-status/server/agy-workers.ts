import { constants } from "node:fs";
import { open, opendir, realpath, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const directory = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const file = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields => value && typeof value === "object" ? value as Fields : {};
function parse(value: string): Fields {
  try { return fields(JSON.parse(value)); } catch { return {}; }
}
function conversationId(value: unknown) {
  return typeof value === "string" && uuid.test(value) ? value.toLowerCase() : undefined;
}
export function agyConversation(persistence?: { sessionId?: string | null; nativeHandle?: string | null; metadata?: unknown } | null) {
  const stored = fields(fields(fields(persistence?.metadata).pluginProviderPersistence).data);
  const saved = conversationId(stored.sessionId) ?? conversationId(stored.conversationId);
  if (saved) return saved;
  for (const handle of [persistence?.nativeHandle, persistence?.sessionId]) {
    if (!handle) continue;
    const id = conversationId(handle);
    if (id) return id;
    if (handle.startsWith("plugin:") && handle.length < 8192) {
      const data = fields(parse(handle.slice(7)).data);
      const embedded = conversationId(data.sessionId) ?? conversationId(data.conversationId);
      if (embedded) return embedded;
    }
  }
}

type State = "working" | "idle" | "stopped";
function stateOf(rec: Fields): State | undefined {
  const state = String(rec.state ?? rec.phase ?? rec.desired_state ?? "").toLowerCase();
  if (rec.killed === true || typeof rec.killed === "string" && !!rec.killed && rec.killed !== "false" ||
      ["killed", "stopped", "terminated", "failed", "cancelled", "canceled"].includes(state)) return "stopped";
  if (["running", "working", "busy"].includes(state)) return "working";
  if (["waiting", "idle", "done", "completed"].includes(state)) return "idle";
}
function workerOf(rec: Fields) { return conversationId(rec.conversationId ?? rec.conversation_id); }

function transcript(lines: string[]) {
  const children = new Map<string, State | undefined>();
  const steps = new Map<number, Fields>();
  let index = -1;
  for (const line of lines) {
    const row = parse(line);
    if (typeof row.type === "string") steps.set(typeof row.step_index === "number" ? row.step_index : ++index, row);
  }
  let calls: Fields[] = [];
  let state: State | undefined;
  for (const [, row] of [...steps].sort(([a], [b]) => a - b)) {
    if (row.type === "PLANNER_RESPONSE") calls = Array.isArray(row.tool_calls) ? row.tool_calls.map(fields) : [];
    if (["CANCELED", "INTERRUPTED", "FAILED"].includes(String(row.status)) || row.type === "ERROR" ||
        row.status === "ERROR" && row.type !== "GENERIC") state = "stopped";
    else if (row.type === "PLANNER_RESPONSE" && calls.some(call => call.name === "swarm_wait")) state = "idle";
    else if (row.type === "PLANNER_RESPONSE" && row.status === "DONE") state = calls.length ? "working" : "idle";
    else if (row.status === "RUNNING" || row.status === "IN_PROGRESS") state = "working";
    if (row.type !== "GENERIC") continue;
    const call = calls.shift();
    if (call?.name === "swarm_wait") state = "idle";
    if (!call || row.status !== "DONE" || typeof row.content !== "string") continue;
    const args = fields(call.args);
    const action = args.Action ?? args.action;
    if (call.name === "invoke_subagent") {
      const id = conversationId(/Created the following subagent:[\s\S]*?"conversationId"\s*:\s*"([\da-f-]+)"/i.exec(row.content)?.[1]);
      if (id) children.set(id, undefined);
    } else if (call.name === "swarm" && action === "add") {
      const result = parse(row.content.match(/[\[{][\s\S]*[\]}]/)?.[0] ?? "");
      for (const group of [result, result.added, result.workers, result.members, result.spawned]) {
        for (const member of [group, ...Object.values(fields(group))]) {
          const id = workerOf(fields(member));
          if (id) children.set(id, stateOf(fields(member)));
        }
      }
    } else if (call.name === "manage_subagents") {
      const ids = action === "kill_all" ? [...children.keys()] : action === "kill" ? args.ConversationIds : [];
      if (Array.isArray(ids)) for (const id of ids) if (conversationId(id)) children.set(id.toLowerCase(), "stopped");
    }
  }
  return { children, state };
}

// Resolve only the configured brain root. Keep each subsequent lookup anchored to a held
// descriptor so a renamed worker folder or a symlink cannot redirect a read.
async function under<T>(root: string, segments: string[], visit: (fd: FileHandle) => Promise<T>): Promise<T> {
  const fd = await open(root, directory);
  try {
    const [name, ...rest] = segments;
    return name ? await under("/proc/self/fd/" + fd.fd + "/" + name, rest, visit) : await visit(fd);
  } finally { await fd.close(); }
}
async function read(dir: FileHandle, name: string, tail = false) {
  const fd = await open("/proc/self/fd/" + dir.fd + "/" + name, file);
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.nlink !== 1 || !tail && stat.size > 128 * 1024) return;
    const size = Math.min(stat.size, 512 * 1024);
    const buf = Buffer.alloc(size);
    const { bytesRead } = await fd.read(buf, 0, size, stat.size - size);
    let text = buf.toString("utf8", 0, bytesRead);
    if (size < stat.size) text = text.slice(text.indexOf("\n") + 1);
    return { text, modified: stat.mtimeMs };
  } finally { await fd.close(); }
}

export async function runningAgyWorkers(rootId: string, brain = join(process.env.GEMINI_DIR || join(homedir(), ".gemini"), "antigravity-cli", "brain")) {
  const result = new Set<string>();
  if (process.platform !== "linux" || !conversationId(rootId)) return result;
  const root = await realpath(brain).catch(() => null);
  if (!root) return result;
  const visited = new Set<string>();
  async function visit(id: string, depth: number, reported?: State) {
    if (visited.has(id) || depth > 5 || visited.size >= 80) return;
    visited.add(id);
    const base = [id, ".system_generated"];
    const log = await under(root!, [...base, "logs"], fd => read(fd, "transcript.jsonl", true)).catch(() => undefined);
    const { children, state } = transcript(log?.text.split("\n") ?? []);
    const fresh = log && Date.now() - log.modified <= 15 * 60_000;
    if (depth && reported !== "stopped" && reported !== "idle" && state !== "stopped" && state !== "idle" &&
        (reported === "working" || state === "working" && fresh)) result.add(id);
    await under(root!, [...base, "subagents"], async dir => {
      const entries = await opendir("/proc/self/fd/" + dir.fd);
      let scanned = 0;
      for await (const entry of entries) {
        if (++scanned > 160) break;
        const child = conversationId(entry.name.slice(0, -5));
        if (!entry.isFile() || !child || !entry.name.endsWith(".json")) continue;
        const rec = parse((await read(dir, entry.name).catch(() => undefined))?.text ?? "");
        if (workerOf(rec) === child && children.get(child) !== "stopped") children.set(child, stateOf(rec) ?? children.get(child));
      }
    }).catch(() => {});
    const roster = await under(root!, [...base, "swarm"], dir => read(dir, "members.json")).catch(() => undefined);
    for (const value of Object.values(fields(parse(roster?.text ?? "").members))) {
      const member = fields(value);
      const child = workerOf(member);
      if (child && children.get(child) !== "stopped") children.set(child, stateOf(member) ?? children.get(child));
    }
    for (const [child, phase] of children) await visit(child, depth + 1, phase);
  }
  await visit(rootId.toLowerCase(), 0);
  return result;
}
