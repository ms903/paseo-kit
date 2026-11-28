import { join } from "node:path";
import { z } from "zod";
import { readObject, writeObject } from "./files";
import { accountId } from "../shared/accounts";

const uuid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
const persistence = z.object({ data: z.object({ sessionId: z.unknown().optional(), conversationId: z.unknown().optional() }) });
const history = z.record(uuid, z.array(z.object({ accountId, since: z.number().nonnegative() })));

function fromRecord(value: unknown) {
  const data = persistence.safeParse(value).data?.data;
  return uuid.safeParse(data?.sessionId).data ?? uuid.safeParse(data?.conversationId).data;
}

export function conversation(source: { metadata?: Record<string, unknown>; nativeHandle?: string | null; sessionId?: string | null } | undefined | null) {
  const stored = fromRecord(source?.metadata?.pluginProviderPersistence);
  if (stored) return stored;
  for (const handle of [source?.nativeHandle, source?.sessionId]) {
    const id = uuid.safeParse(handle).data;
    if (id) return id;
    if (typeof handle === "string" && handle.length < 8192 && handle.startsWith("plugin:")) {
      try {
        const decoded = fromRecord(JSON.parse(handle.slice(7)));
        if (decoded) return decoded;
      } catch { /* No stable provider conversation ID. */ }
    }
  }
}

export class Attribution {
  private queue: Promise<unknown> = Promise.resolve();
  private values: z.infer<typeof history> | undefined;
  private readonly file: string;

  constructor(directory: string) { this.file = join(directory, "kit-attribution.json"); }

  record(sessionId: string, selected: string, since: number) {
    const task = this.queue.then(async () => {
      const values = this.values ?? history.parse(await readObject(this.file) ?? {});
      const entries = values[uuid.parse(sessionId)] ?? [];
      if (entries.at(-1)?.accountId === selected) return;
      const date = Math.max(entries.at(-1)?.since ?? 0, since);
      const next = { ...values, [sessionId]: [...entries, { accountId: accountId.parse(selected), since: date }].slice(-150) };
      await writeObject(this.file, next);
      this.values = next;
    });
    this.queue = task.catch(() => undefined);
    return task;
  }
}
