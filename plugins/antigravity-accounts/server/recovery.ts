import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { accounts } from "../shared/accounts";
import { routingNote, routingNoteKind, type FailureReason } from "../shared/routing";
import type { z } from "zod";
import { AccountCooldowns, failureType, pickAccount } from "./routing";

type Paseo = PluginHandlerContext["paseo"];
type State = z.infer<typeof accounts>;
type Agent = NonNullable<Awaited<ReturnType<ReturnType<Paseo["agents"]["ref"]>["refresh"]>>>["agent"];
type Chain = { attempts: number; tried: Set<string> };

export function turnBusy(agent: Pick<Agent, "activeTurn" | "status">) {
  return !!agent.activeTurn || agent.status === "running" || agent.status === "initializing";
}

export function noteRouting(paseo: Paseo, id: string, note: z.infer<typeof routingNote>) {
  return paseo.agents.ref(id).timeline.append({
    type: "plugin", kind: routingNoteKind, version: 1, id: randomUUID(), data: note,
  }).catch(() => undefined);
}

export class TurnRecovery {
  private readonly latest = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly chains = new Map<string, Chain>();
  private readonly resuming = new Set<string>();
  private stopped = false;

  constructor(
    private readonly view: () => Promise<State>,
    private readonly cooldowns: AccountCooldowns,
    private readonly currentAccount: (agent: Agent) => { effective: string; next: string | null },
    private readonly switchAccount: (paseo: Paseo, id: string, from: string, to: string) => Promise<unknown>,
  ) {}

  started(id: string, turnId: string | null) {
    this.clearTimer(id);
    if (!this.resuming.delete(id)) this.chains.delete(id);
    if (turnId) this.latest.set(id, turnId);
    else this.latest.delete(id);
  }

  cancel(id: string) {
    this.clearTimer(id);
    this.latest.delete(id);
    this.chains.delete(id);
    this.resuming.delete(id);
  }

  stop() {
    this.stopped = true;
    for (const id of this.timers.keys()) this.cancel(id);
  }

  failed(paseo: Paseo, id: string, turnId: string | null, error: { message: string; code?: string }) {
    const reason = failureType(error.message, error.code);
    if (!reason || !turnId || this.latest.get(id) !== turnId) return;
    this.clearTimer(id);
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.recover(paseo, id, turnId, reason).catch(() => this.chains.delete(id));
    }, reason === "transient" ? 1_500 : 700);
    timer.unref();
    this.timers.set(id, timer);
  }

  private clearTimer(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }

  private async recover(paseo: Paseo, id: string, turnId: string, reason: FailureReason) {
    const stale = () => this.stopped || this.latest.get(id) !== turnId;
    if (stale()) return;
    const ref = paseo.agents.ref(id);
    const failed = (await ref.refresh())?.agent;
    if (!failed || failed.archivedAt || failed.status === "closed" || turnBusy(failed) || stale()) return;
    const state = await this.view();
    const current = this.currentAccount(failed);
    if (!state.routing.enabled || current.next || stale()) return;
    const tail = await ref.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
    if (stale() || !tail.entries.some((entry) => entry.turnId === turnId)) return;

    const chain = this.chains.get(id) ?? { attempts: 0, tried: new Set<string>() };
    this.chains.set(id, chain);
    const from = state.entries.find((entry) => entry.id === current.effective);
    const retry = reason === "transient" && chain.attempts < state.routing.retries;
    let destination = current.effective;
    if (retry) chain.attempts++;
    else {
      chain.tried.add(current.effective);
      this.cooldowns.add(from, failed.model, reason);
      const target = pickAccount(state.entries, failed.model, state.routing, chain.tried);
      if (!target) return;
      await this.switchAccount(paseo, id, current.effective, target);
      destination = target;
      chain.attempts = 0;
    }
    if (stale()) return;
    const latest = (await ref.refresh())?.agent;
    if (!latest || latest.archivedAt || latest.status === "closed" || turnBusy(latest) || stale() ||
        this.currentAccount(latest).effective !== destination || this.currentAccount(latest).next) return;
    if (!(await this.view()).routing.enabled || stale()) return;
    await noteRouting(paseo, id, { action: retry ? "retry" : "switch", reason, from: from?.label ?? current.effective,
      to: state.entries.find((entry) => entry.id === destination)?.label ?? destination, attempt: chain.attempts });
    if (stale()) return;
    this.resuming.add(id);
    try {
      await ref.send("Continue.");
    } catch {
      this.resuming.delete(id);
      this.chains.delete(id);
    }
  }
}
