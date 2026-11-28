import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { SYSTEM } from "../shared/accounts";
import { roleChoice, supportsVariant } from "../shared/orchestrator";
import { readObject, writeObject } from "./files";
import type { Profiles } from "./profiles";

const daemonCommand = z.object({
  agents: z.object({ providers: z.object({ antigravity: z.object({ command: z.array(z.string()).min(1) }) }) }),
});
const modelFile = z.record(z.string(), z.unknown());
type Choice = z.infer<typeof roleChoice>;

function choices(value: unknown): Choice {
  const existing = modelFile.safeParse(value).data ?? {};
  return { planner: roleChoice.shape.planner.safeParse(existing.planner).data ?? null,
    executor: roleChoice.shape.executor.safeParse(existing.executor).data ?? null };
}

export class Orchestrator {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly catalogs = new Map<string, { models: Array<{ id: string; label: string }>; at: number }>();
  private readonly reading = new Map<string, Promise<Array<{ id: string; label: string }>>>();

  constructor(readonly profiles: Profiles) {}

  models(accountId: string) {
    const existing = this.reading.get(accountId);
    if (existing) return existing;
    const result = this.readModels(accountId).finally(() => this.reading.delete(accountId));
    this.reading.set(accountId, result);
    return result;
  }

  private async readModels(accountId: string) {
    const config = await readObject(join(this.profiles.data, "..", "..", "config.json")).catch(() => null);
    const command = daemonCommand.safeParse(config).data?.agents.providers.antigravity.command ?? ["agy", "acp"];
    const acp = command.indexOf("acp");
    const prefix = acp > 0 ? command.slice(0, acp) : command;
    const [executable = "agy", ...args] = prefix;
    const call = promisify(execFile);
    const env = accountId === SYSTEM ? process.env : { ...process.env, ...this.profiles.environment(accountId) };
    const response = await call(executable, [...args, "models"], {
      env: { ...env, BROWSER: "/usr/bin/false" }, timeout: 12_000, maxBuffer: 512 * 1024,
    }).catch(() => { throw new Error("Could not read this account’s model list from agy."); });
    const models = [];
    for (const line of response.stdout.split(/\r?\n/)) {
      const [id, label] = line.split("\t", 2);
      if (id && label && /^[a-z0-9][a-z0-9._:/+*-]{0,159}$/i.test(id)) models.push({ id, label: label.trim().slice(0, 180) });
    }
    if (!models.length) throw new Error("agy did not list any models for this account.");
    this.catalogs.set(accountId, { models, at: Date.now() });
    return models;
  }

  check(accountId: string, model: string | null | undefined) {
    const available = this.catalogs.get(accountId);
    if (model && available && Date.now() - available.at < 60 * 60_000 &&
        !supportsVariant(available.models.map(({ id }) => id), model)) {
      throw new Error("The selected account does not list this model.");
    }
  }

  private file(accountId: string) {
    const gemini = accountId === SYSTEM ? this.profiles.gemini : join(this.profiles.home(accountId), ".gemini");
    return join(gemini, "antigravity-cli", "settings.json");
  }

  async read(accountId: string) {
    const raw = modelFile.parse(await readObject(this.file(accountId)) ?? {});
    return choices(raw.orchestrator);
  }

  async edit(accountId: string, patch: Partial<Choice>) {
    const task = this.queue.then(async () => {
      const file = this.file(accountId);
      const raw = modelFile.parse(await readObject(file) ?? {});
      const current = modelFile.safeParse(raw.orchestrator).data ?? {};
      for (const role of ["planner", "executor"] as const) {
        if (patch[role] === null) delete current[role];
        else if (patch[role] !== undefined) current[role] = patch[role];
      }
      if (Object.keys(current).length) raw.orchestrator = current;
      else delete raw.orchestrator;
      await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
      await writeObject(file, raw);
      return choices(current);
    });
    this.queue = task.catch(() => undefined);
    return task;
  }
}
