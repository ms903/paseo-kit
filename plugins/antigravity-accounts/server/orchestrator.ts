import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { SYSTEM } from "../shared/accounts";
import { roleChoice, supportsVariant } from "../shared/orchestrator";
import { readObject, writeObject } from "./files";
import type { Profiles } from "./profiles";

const modelFile = z.record(z.string(), z.unknown());
const override = z.object({ choice: roleChoice.nullable() });
type Choice = z.infer<typeof roleChoice>;

function choices(value: unknown): Choice {
  const existing = modelFile.safeParse(value).data ?? {};
  return { planner: roleChoice.shape.planner.safeParse(existing.planner).data ?? null,
    executor: roleChoice.shape.executor.safeParse(existing.executor).data ?? null };
}

export class Orchestrator {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly catalogs = new Map<string, { models: Array<{ id: string; label: string }>; at: number }>();
  private readonly reading = new Map<string, { controller: AbortController; task: Promise<Array<{ id: string; label: string }>> }>();

  constructor(readonly profiles: Profiles) {}

  models(accountId: string) {
    const existing = this.reading.get(accountId);
    if (existing) return existing.task;
    const controller = new AbortController();
    const task = this.readModels(accountId, controller.signal).finally(() => this.reading.delete(accountId));
    this.reading.set(accountId, { controller, task });
    return task;
  }

  async invalidate(accountId: string) {
    const request = this.reading.get(accountId);
    request?.controller.abort();
    await request?.task.catch(() => undefined);
    this.catalogs.delete(accountId);
  }

  stop() {
    for (const { controller } of this.reading.values()) controller.abort();
  }

  private async readModels(accountId: string, signal: AbortSignal) {
    const [executable, ...args] = accountId === SYSTEM ? [...await this.profiles.agyCommand(), "models"] :
      await this.profiles.prepareLogin(accountId, ["models"]);
    const call = promisify(execFile);
    const exec = call(executable, args, { env: { ...process.env, BROWSER: "/usr/bin/false", AGY_CLI_DISABLE_AUTO_UPDATE: "1" },
      signal, timeout: 12_000, maxBuffer: 512 * 1024 });
    exec.child.stdin?.end();
    const response = await exec.catch(() => { throw new Error("Could not read this account’s model list from agy."); });
    const models = [];
    for (const line of response.stdout.split(/\r?\n/)) {
      const match = /^([a-z0-9][a-z0-9._:/+*-]{0,159})(?:\t|\s{2,})(\S.*)$/i.exec(line.trim());
      if (match) models.push({ id: match[1], label: match[2].trim().slice(0, 180) });
    }
    if (!models.length) throw new Error("agy did not list any models for this account.");
    this.catalogs.set(accountId, { models, at: Date.now() });
    return models;
  }

  cached(accountId: string) {
    const available = this.catalogs.get(accountId);
    return available && Date.now() - available.at < 60 * 60_000 ? available.models : undefined;
  }

  check(accountId: string, model: string | null | undefined) {
    const available = this.cached(accountId);
    if (model && available && !supportsVariant(available.map(({ id }) => id), model)) {
      throw new Error("The selected account does not list this model.");
    }
  }

  private file(accountId: string) {
    const gemini = accountId === SYSTEM ? this.profiles.gemini : join(this.profiles.home(accountId), ".gemini");
    return join(gemini, "antigravity-cli", "settings.json");
  }

  async read(accountId: string) {
    if (accountId === SYSTEM) return this.readFileChoice(SYSTEM);
    const local = await this.profileOverride(accountId);
    return local ? { ...local, inherited: false } : { ...await this.readFileChoice(SYSTEM), inherited: true };
  }

  edit(accountId: string, patch: Partial<Choice>, inherit = false) {
    return this.serial(async () => {
      const current = await this.read(accountId);
      const choice = choices({ ...current, ...patch });
      if (accountId !== SYSTEM) {
        await writeObject(this.overrideFile(accountId), { choice: inherit ? null : choice });
        const effective = inherit ? await this.readFileChoice(SYSTEM) : choice;
        await this.writeChoice(accountId, effective);
        return { ...effective, inherited: inherit };
      }
      await this.writeChoice(SYSTEM, choice);
      return choice;
    });
  }

  apply(accountId: string) {
    return this.serial(async () => {
      const local = await this.profileOverride(accountId);
      // Record inheritance before putting the inherited values into agy's settings.
      if (!await readObject(this.overrideFile(accountId))) await writeObject(this.overrideFile(accountId), { choice: local });
      await this.writeChoice(accountId, local ?? await this.readFileChoice(SYSTEM));
    });
  }

  private overrideFile(accountId: string) {
    return join(dirname(this.profiles.home(accountId)), "orchestrator.json");
  }

  private async profileOverride(accountId: string) {
    const saved = await readObject(this.overrideFile(accountId));
    if (saved) return override.parse(saved).choice;
    const existing = await this.readFileChoice(accountId);
    return existing.planner || existing.executor ? existing : null;
  }

  private async readFileChoice(accountId: string) {
    const raw = modelFile.parse(await readObject(this.file(accountId)) ?? {});
    return choices(raw.orchestrator);
  }

  private async writeChoice(accountId: string, choice: Choice) {
    const file = this.file(accountId);
    const raw = modelFile.parse(await readObject(file) ?? {});
    const prior = choices(raw.orchestrator);
    if (prior.planner === choice.planner && prior.executor === choice.executor) return;
    const next = modelFile.safeParse(raw.orchestrator).data ?? {};
    for (const role of ["planner", "executor"] as const) {
      const value = choice[role];
      if (value === null) delete next[role];
      else next[role] = value;
    }
    if (Object.keys(next).length) raw.orchestrator = next;
    else delete raw.orchestrator;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeObject(file, raw);
  }

  private serial<T>(action: () => Promise<T>) {
    const task = this.queue.then(action);
    this.queue = task.catch(() => undefined);
    return task;
  }
}
