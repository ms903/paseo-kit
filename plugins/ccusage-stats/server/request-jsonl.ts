import { createReadStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";
import { object } from "./request-record";

const lineLimit = 1024 * 1024;

// Both ownership discovery and ingestion count bytes before LF, excluding
// a single trailing CR. A null line represents one over-limit record.
export class RequestLines {
  private parts: Buffer[] = [];
  private length = 0;

  *split(chunk: Buffer) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      this.length += part.length;
      if (end < 0) {
        // The header reader reuses its input buffer. Keep at most one
        // extra byte until LF or EOF decides whether it is a trailing CR.
        if (this.length <= lineLimit + 1) this.parts.push(Buffer.from(part));
        return;
      }
      yield this.finish(part);
      start = end + 1;
    }
  }

  private finish(part: Buffer) {
    const length = this.length;
    this.length = 0;
    if (length > lineLimit + 1) {
      this.parts.length = 0;
      return null;
    }
    const line = this.parts.length ? Buffer.concat([...this.parts, part], length) : part;
    this.parts.length = 0;
    const body = line[line.length - 1] === 13 ? line.subarray(0, -1) : line;
    return body.length <= lineLimit ? body : null;
  }

  flush() {
    if (this.length) return this.finish(Buffer.alloc(0));
  }
}

/** Stream only metadata into the index; prompt bodies never become cache records. */
export async function readRequestLines(file: string, signal: AbortSignal,
  visit: (entry: Record<string, unknown>, line: number) => void) {
  const source = createReadStream(file, { signal });
  const unzip = file.endsWith(".zst") && typeof zlib.createZstdDecompress === "function" ? zlib.createZstdDecompress() : null;
  if (file.endsWith(".zst") && !unzip) { source.destroy(); throw new Error("Zstd unavailable"); }
  let bytes = 0, skipped = 0;
  const lines = new RequestLines();
  function emit(line: Buffer | null) {
    if (line === null) skipped++;
    else capped.push(line);
  }
  const capped = new Transform({ readableObjectMode: true, transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    if (bytes > 256 * 1024 * 1024) return done(new Error("Request log exceeds scan budget"));
    for (const line of lines.split(chunk)) emit(line);
    done();
  }, flush(done) {
    const line = lines.flush();
    if (line !== undefined) emit(line);
    done();
  } });
  const completion = unzip ? pipeline(source, unzip, capped, { signal }) : pipeline(source, capped, { signal });
  void completion.catch(() => {});
  let index = 0;
  try {
    for await (const line of capped) {
      index++;
      try { visit(object(JSON.parse(line.toString())), index); } catch { skipped++; }
      if (index % 2048 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    }
    await completion;
    return skipped;
  } finally { source.destroy(); capped.destroy(); unzip?.destroy(); }
}
