import { pathToFileURL } from "node:url";
import os from "node:os";
import path from "node:path";
import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { childAgents, conversationOf, isChild, scopedAgent } from "./server/agents";
import { previewArtifact, providerChildren, scanBudget, scanConversation } from "./server/brain";
import { listArtifacts, MAX_ARTIFACTS, readArtifact, searchArtifacts, type Artifact } from "./shared/artifacts";

export function registerArtifacts(server: PluginServerContext, brain: string) {
  server.handle(listArtifacts, async ({ agentId, workspaceId }, { paseo }): Promise<RpcOutput<typeof listArtifacts>> => {
    if (process.platform !== "linux") return { status: "unsupported" };
    const parent = await scopedAgent(paseo, agentId, workspaceId);
    if (!parent) return { status: "unavailable" };
    const conversationId = conversationOf(parent);
    if (!conversationId) return { status: "waiting" };

    const { children, limited } = await childAgents(paseo, parent);
    const budget = scanBudget();
    const items: Artifact[] = [];
    const visited = new Set<string>();
    for (const agent of [parent, ...children]) {
      if (!budget.entries || !budget.directories) {
        budget.limited = true;
        break;
      }
      const id = conversationOf(agent);
      if (!id || visited.has(id)) continue;
      visited.add(id);
      items.push(...await scanConversation(brain, {
        conversationId: id, ownerAgentId: agent.id, ownerTitle: agent.id === agentId ? null : agent.title,
      }, budget));
      for (const [childId, title] of await providerChildren(brain, id)) {
        if (visited.has(childId) || !budget.entries || !budget.directories) continue;
        visited.add(childId);
        items.push(...await scanConversation(brain, { conversationId: childId, ownerAgentId: agent.id, ownerTitle: title || "Subagent" }, budget));
      }
    }
    const latest = await scopedAgent(paseo, agentId, workspaceId);
    if (!latest || conversationOf(latest) !== conversationId) return { status: "unavailable" };
    items.sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
    return { status: "ready", conversationId, items: items.slice(0, MAX_ARTIFACTS), limited: limited || budget.limited || items.length > MAX_ARTIFACTS };
  });

  server.handle(searchArtifacts, async ({ query }, { paseo }) => {
    if (process.platform !== "linux") return { items: [] };
    const search = query.trim().toLocaleLowerCase();
    const budget = scanBudget();
    const agents = await paseo.agents.list({ page: { limit: 60 }, sort: [{ key: "updated_at", direction: "desc" }] });
    const candidates: Artifact[] = [];
    const seen = new Set<string>();
    for (const { agent } of agents.entries) {
      if (!budget.entries || !budget.directories) break;
      const id = conversationOf(agent);
      if (!id || !agent.workspaceId || agent.internal || seen.has(id)) continue;
      const owned = new Map([[id, agent.title], ...await providerChildren(brain, id)]);
      for (const [conversationId, ownerTitle] of owned) {
        if (seen.has(conversationId) || !budget.entries || !budget.directories) continue;
        seen.add(conversationId);
        candidates.push(...await scanConversation(brain, { conversationId, ownerAgentId: agent.id, ownerTitle }, budget));
      }
    }
    const items = [];
    for (const item of candidates.filter((item) => item.kind === "text" &&
        (item.path + " " + (item.ownerTitle ?? "")).toLocaleLowerCase().includes(search))
      .sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 20)) {
      const owner = (await paseo.agents.ref(item.ownerAgentId).refresh())?.agent;
      const parentId = owner && conversationOf(owner);
      if (!owner?.workspaceId || owner.internal || !parentId) continue;
      if (parentId !== item.conversationId && !(await providerChildren(brain, parentId)).has(item.conversationId)) continue;
      const preview = await previewArtifact(brain, item.conversationId, item.path).catch(() => null);
      if (!preview || preview.kind !== "text") continue;
      const limit = 48 * 1024;
      const text = new TextDecoder().decode(Buffer.from(preview.text).subarray(0, limit), { stream: true });
      items.push({
        id: item.conversationId + "/" + item.path,
        identifier: path.basename(item.path),
        title: path.basename(item.path),
        subtitle: item.ownerTitle ?? undefined,
        resourceType: "Antigravity artifact",
        url: pathToFileURL(preview.absolutePath).href,
        text,
      });
    }
    return { items };
  });

  server.handle(readArtifact, async ({ agentId, workspaceId, rootConversationId, artifact }, { paseo }) => {
    if (process.platform !== "linux") throw new Error("This preview requires a Linux daemon.");

    async function verifyOwner() {
      const parent = await scopedAgent(paseo, agentId, workspaceId);
      if (!parent || conversationOf(parent) !== rootConversationId) return false;
      const owner = artifact.ownerAgentId === agentId ? parent : await scopedAgent(paseo, artifact.ownerAgentId, workspaceId);
      if (!owner || (owner !== parent && !isChild(owner, parent))) return false;
      const parentId = conversationOf(owner);
      return !!parentId && (parentId === artifact.conversationId ||
        (await providerChildren(brain, parentId)).has(artifact.conversationId));
    }

    if (!await verifyOwner()) throw new Error("Artifact is outside the current conversation.");
    const preview = await previewArtifact(brain, artifact.conversationId, artifact.path).catch(() => {
      throw new Error("Artifact is unavailable on the daemon.");
    });
    if (!await verifyOwner()) throw new Error("Artifact is outside the current conversation.");
    return preview;
  });
}

export default function contribute(server: PluginServerContext) {
  const gemini = process.env.GEMINI_DIR || path.join(os.homedir(), ".gemini");
  registerArtifacts(server, path.resolve(gemini, "antigravity-cli", "brain"));
  return () => {};
}
