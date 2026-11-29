import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { RpcInput } from "@getpaseo/plugin";
import { ACCOUNT, account, accountId, accounts, edit, label, LEGACY_RUNTIME, note, PENDING, quota, SYSTEM } from "../shared/accounts";
import { privateDirectory, readObject, writeObject } from "./files";
import { migrateAccounts } from "./legacy";
import { Profiles } from "./profiles";
import { defaultRouting, routingSettings } from "../shared/routing";

const storedAccount = z.object({ id: accountId, label, note, quota: quota.nullable(), legacy: z.boolean(),
  manualOnly: z.boolean().default(false) });
const stateSchema = z.object({
  version: z.literal(1),
  accounts: z.array(storedAccount),
  defaultId: accounts.shape.defaultId,
  routing: routingSettings.default(defaultRouting),
});
type State = z.infer<typeof stateSchema>;
type Metadata = Readonly<Record<string, unknown>>;

export function sessionChoice(metadata: Metadata) {
  const configured = accountId.safeParse(metadata[ACCOUNT]).data ?? SYSTEM;
  const runtime = z.object({ accountId, forAccount: accountId }).safeParse(metadata[LEGACY_RUNTIME]).data;
  const pending = metadata[PENDING];
  const next = accountId.safeParse(typeof pending === "string" ? pending :
    z.object({ accountId }).safeParse(pending).data?.accountId).data ?? null;
  return { effective: runtime?.forAccount === configured ? runtime.accountId : configured, next };
}

export class AccountStore {
  private state: Promise<State> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly file: string;

  constructor(readonly profiles: Profiles) {
    this.file = join(profiles.data, "kit-state.json");
  }

  read(): Promise<State> {
    this.state ??= (async () => {
      await mkdir(dirname(this.profiles.data), { recursive: true, mode: 0o700 });
      await privateDirectory(this.profiles.data);
      const existing = await readObject(this.file);
      if (existing) return stateSchema.parse(existing);
      return stateSchema.parse(migrateAccounts(
        await readObject(join(this.profiles.data, "accounts.json")),
        await readObject(join(this.profiles.data, "status.json")).catch(() => null),
      ));
    })().catch((error: unknown) => {
      this.state = undefined;
      throw error;
    });
    return this.state;
  }

  async view(state: State): Promise<z.infer<typeof accounts>> {
    const entries = await Promise.all(state.accounts.map(async ({ legacy, ...entry }) => {
      const availability: z.infer<typeof account>["availability"] = entry.id === SYSTEM ? "system" :
        await this.profiles.ready(entry.id) ? "ready" : legacy ? "unverified" : "sign-in";
      return { ...entry, availability };
    }));
    return { entries, defaultId: state.defaultId, canPrepareLogin: await this.profiles.canPrepare(), routing: state.routing };
  }

  async selectable(id: string) {
    if (id === SYSTEM) return;
    if (!(await this.read()).accounts.some((entry) => entry.id === id)) throw new Error("The Antigravity account was removed.");
    if (!await this.profiles.ready(id)) throw new Error("Sign in to this isolated profile from the Antigravity accounts settings.");
  }

  async preferred(requested: unknown) {
    const data = await this.read();
    const target = accountId.safeParse(requested).data ?? (requested === "auto" ? "auto" : data.defaultId);
    if (target === "auto") {
      for (const entry of data.accounts) {
        if (entry.id === SYSTEM || await this.profiles.ready(entry.id)) return entry.id;
      }
      return SYSTEM;
    }
    if (requested === target) await this.selectable(target);
    else if (target !== SYSTEM && !await this.profiles.ready(target)) return SYSTEM;
    return target;
  }

  edit(input: RpcInput<typeof edit>) {
    return this.update(async (state) => {
      if (input.action === "add") {
        state.accounts.push({ id: "a" + randomBytes(8).toString("hex"), label: input.label, note: "", quota: null,
          legacy: false, manualOnly: false });
      } else if (input.action === "routing") {
        state.routing = { ...state.routing, ...input.options };
      } else {
        const index = state.accounts.findIndex((entry) => entry.id === input.accountId);
        const entry = state.accounts[index];
        if (!(input.action === "default" && input.accountId === "auto") && !entry) {
          throw new Error("The Antigravity account was removed.");
        }
        switch (input.action) {
          case "default":
            if (input.accountId !== "auto") await this.selectable(input.accountId);
            state.defaultId = input.accountId;
            break;
          case "rename":
            entry.label = input.label;
            entry.note = input.note;
            break;
          case "quota":
            if (input.snapshot && Date.parse(input.snapshot.observedAt) > Date.now()) throw new Error("The quota snapshot is dated in the future.");
            entry.quota = input.snapshot ? { ...input.snapshot, source: "snapshot" } : null;
            break;
          case "manual":
            entry.manualOnly = input.enabled;
            break;
          case "move": {
            const next = index + input.by;
            if (next >= 0 && next < state.accounts.length) {
              [state.accounts[index], state.accounts[next]] = [state.accounts[next], entry];
            }
            break;
          }
          case "remove":
            if (entry.id === SYSTEM) throw new Error("Use agy to manage the system sign-in.");
            state.accounts.splice(index, 1);
            if (state.defaultId === entry.id) state.defaultId = SYSTEM;
            break;
        }
      }
    }).then((state) => this.view(state));
  }

  async recordQuota(id: string, reading: z.infer<typeof quota> | null) {
    await this.update((state) => {
      const entry = state.accounts.find((item) => item.id === id);
      if (!entry) return false;
      entry.quota = reading;
    });
  }

  private update(change: (state: State) => void | false | Promise<void | false>) {
    const task = this.queue.then(async () => {
      const state = structuredClone(await this.read());
      if (await change(state) !== false) {
        await writeObject(this.file, state);
        this.state = Promise.resolve(state);
      }
      return state;
    });
    this.queue = task.catch(() => undefined);
    return task;
  }
}
