import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { SYSTEM } from "../shared/accounts";
import { roleChoice } from "../shared/orchestrator";
import { readObject, writeObject } from "./files";
import type { Profiles } from "./profiles";

const modelFile = z.record(z.string(), z.unknown());
type Choice = z.infer<typeof roleChoice>;

function choices(value: unknown): Choice {
  const existing = modelFile.safeParse(value).data ?? {};
  return { planner: roleChoice.shape.planner.safeParse(existing.planner).data ?? null,
    executor: roleChoice.shape.executor.safeParse(existing.executor).data ?? null };
}

export class Orchestrator {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly profiles: Profiles) {}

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
