import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";
import { object } from "./request-record";

/** Stream only metadata into the index; prompt bodies never become cache records. */
export async function readRequestLines(file: string, signal: AbortSignal,
  visit: (entry: Record<string, unknown>, line: number) => void) {
  const source = createReadStream(file, { signal });
  const unzip = file.endsWith(".zst") && typeof zlib.createZstdDecompress === "function" ? zlib.createZstdDecompress() : null;
  if (file.endsWith(".zst") && !unzip) { source.destroy(); throw new Error("Zstd unavailable"); }
  let bytes = 0, pending = Buffer.alloc(0), dropping = false, skipped = 0;
  const capped = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    if (bytes > 256 * 1024 * 1024) return done(new Error("Request log exceeds scan budget"));
    // readline alone buffers an arbitrarily large prompt line. Drop oversized lines before it.
    let start = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
      const part = chunk.subarray(start, end + 1);
      if (!dropping && pending.length + part.length <= 1024 * 1024) this.push(Buffer.concat([pending, part]));
      else skipped++;
      pending = Buffer.alloc(0); dropping = false; start = end + 1;
    }
    const tail = chunk.subarray(start);
    if (pending.length + tail.length > 1024 * 1024) { dropping = true; pending = Buffer.alloc(0); }
    else if (!dropping) pending = Buffer.concat([pending, tail]);
    done();
  }, flush(done) {
    if (!dropping && pending.length) this.push(pending);
    else if (dropping) skipped++;
    done();
  } });
  const completion = unzip ? pipeline(source, unzip, capped, { signal }) : pipeline(source, capped, { signal });
  void completion.catch(() => {});
  const lines = createInterface({ input: capped, crlfDelay: Infinity });
  let index = 0;
  try {
    for await (const line of lines) {
      index++;
      try { visit(object(JSON.parse(line)), index); } catch { skipped++; }
      if (index % 2048 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    }
    await completion;
    return skipped;
  } finally { lines.close(); source.destroy(); capped.destroy(); unzip?.destroy(); }
}
