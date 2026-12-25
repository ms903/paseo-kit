import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { rateTable } from "../shared/pricing";
import { buildBrainReverseParentMap } from "./antigravity-subagents";
export interface UsageObservation {
  input: number; cached: number; output: number; requests: number; cost: number | null;
  decodeSeconds: number; decodedTokens: number; firstSeconds: number; firstSamples: number;
  sourceModel?: string;
  decodeSamples?: number;
  thinkingTokens?: number;
  thinkingMs?: number;
  thinkingSamples?: number;
  tier?: string;
  tierAt?: number;
  conversation: string;
  model: string;
  hour: number;
  first: number;
  last: number;
  day: string;
  file: string;
}
const span = z.object({ accountId: z.string().min(1).max(120), since: z.number().nonnegative() });
const spans = z.array(span);
type Span = z.infer<typeof span>;
const attributionFile = z.record(z.string(), z.unknown());
const labelFile = z.object({ accounts: z.array(z.object({ id: z.string(), label: z.string() })) });
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

async function readFilePrefix(file: string, budget: number, allowTruncate = false): Promise<string> {
  try {
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || (!allowTruncate && stat.size > budget)) return "";
      const buffer = Buffer.alloc(Math.min(stat.size, budget));
      const { bytesRead } = await fd.read(buffer, 0, buffer.length, 0);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await fd.close();
    }
  } catch { return ""; }
}

async function jsonFile(file: string): Promise<unknown> {
  try { return JSON.parse(await readFilePrefix(file, 4 * 1024 * 1024)); } catch { return null; }
}

const STANDALONE_BRAIN_TTL_MS = 5_000;
const standaloneBrainReverseCache = new Map<string, { at: number; map: Map<string, string> }>();

async function reverseParentFor(brain: string, conversationId: string, scanCache?: Map<string, Map<string, string>>): Promise<string | null> {
  let reverse = scanCache?.get(brain);
  if (!reverse) {
    if (scanCache) {
      reverse = await buildBrainReverseParentMap(brain);
      scanCache.set(brain, reverse);
    } else {
      const now = Date.now();
      const cached = standaloneBrainReverseCache.get(brain);
      if (cached && now - cached.at < STANDALONE_BRAIN_TTL_MS) {
        reverse = cached.map;
      } else {
        reverse = await buildBrainReverseParentMap(brain);
        standaloneBrainReverseCache.delete(brain);
        standaloneBrainReverseCache.set(brain, { at: now, map: reverse });
        if (standaloneBrainReverseCache.size > 32) {
          const oldest = standaloneBrainReverseCache.keys().next().value;
          if (oldest !== undefined) standaloneBrainReverseCache.delete(oldest);
        }
      }
    }
  }
  const parent = reverse.get(conversationId.toLowerCase());
  return parent && parent !== conversationId.toLowerCase() ? parent : null;
}

export async function parentsOf(
  sample: Pick<UsageObservation, "conversation" | "file">,
  brainCache?: Map<string, Map<string, string>>,
) {
  if (!UUID.test(sample.conversation)) return;
  const selfLower = sample.conversation.toLowerCase();
  const brain = join(dirname(dirname(sample.file)), "brain");
  const file = join(brain, sample.conversation, ".system_generated", "logs", "transcript.jsonl");
  const header = await readFilePrefix(file, 64 * 1024, true);
  let sawUserInput = false;
  for (const line of header.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = z.object({ type: z.string(), content: z.string().optional() }).parse(JSON.parse(line));
      if (row.type === "USER_INPUT") {
        sawUserInput = true;
        break;
      }
      if (row.type !== "SYSTEM_MESSAGE") continue;
      const content = typeof row.content === "string" ? row.content : "";
      const info = /^\s*(?:The following is a <SYSTEM_MESSAGE>[^\n]*\n\s*)?(?:<SYSTEM_MESSAGE>\s*)?\[Message\]\s+([^\r\n]*)/i.exec(content)?.[1];
      const id = /(?:^|\s)sender=([a-f0-9-]{36})(?:\s|$)/i.exec(info?.split(/\scontent=/, 1)[0] ?? "")?.[1];
      if (id && UUID.test(id) && id.toLowerCase() !== selfLower) return id;
      break;
    } catch {
      // Handle a long first SYSTEM_MESSAGE line that exceeded the 64 KiB prefix budget.
      if (/"type"\s*:\s*"SYSTEM_MESSAGE"/i.test(line)) {
        const rawSender = /\[Message\][^\\r\\n]{0,300}?\bsender=([a-f0-9-]{36})\b/i.exec(line)?.[1];
        if (rawSender && UUID.test(rawSender) && rawSender.toLowerCase() !== selfLower) return rawSender;
      }
    }
  }
  // Forked swarm workers inherit USER_INPUT on line 1, and long first lines can exceed the prefix;
  // fall back to sibling brain/*/.system_generated/{swarm/members.json,subagents/*.json}.
  const fromBrain = await reverseParentFor(brain, sample.conversation, brainCache);
  if (fromBrain) return fromBrain;
  return sawUserInput ? null : undefined;
}

export async function legacyAgyRates() {
  const directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "antigravity-accounts");
  const saved = z.object({ overrides: rateTable }).safeParse(await jsonFile(join(directory, "pricing.json")));
  return saved.data?.overrides ?? {};
}

export async function accountData() {
  const directory = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "antigravity-accounts");
  const [legacy, current, labels] = await Promise.all([
    jsonFile(join(directory, "conversation-accounts.json")),
    jsonFile(join(directory, "kit-attribution.json")),
    jsonFile(join(directory, "kit-state.json")),
  ]);
  const byId = new Map<string, Span[]>();
  for (const input of [legacy, current]) {
    const records = attributionFile.safeParse(input).data ?? {};
    for (const [id, value] of Object.entries(records)) {
      if (!UUID.test(id)) continue;
      const parsed = typeof value === "string" ? [{ accountId: value, since: 0 }] :
        spans.safeParse(Array.isArray(value) ? value : (value as { spans?: unknown } | null)?.spans).data;
      if (parsed) byId.set(id, [...(byId.get(id) ?? []), ...parsed].sort((a, b) => a.since - b.since));
    }
  }
  return { byId, labels: new Map(labelFile.safeParse(labels).data?.accounts.map((account) => [account.id, account.label])) };
}

