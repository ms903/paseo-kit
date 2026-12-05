import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SYSTEM } from "../shared/accounts";
import { supportsVariant } from "../shared/models";
import type { Profiles } from "./profiles";

export class ModelCatalog {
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
}
