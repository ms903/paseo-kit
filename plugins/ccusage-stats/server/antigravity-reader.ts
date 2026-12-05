/** Node subprocess source: SQLite and protobuf decoding stay off the plugin event loop. */
export const ANTIGRAVITY_READER = String.raw`
import { DatabaseSync } from 'node:sqlite';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { files, timezone, contextBounds, details = false, since = 0, maxRequests = 50000 } = JSON.parse(input);
const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
function varint(buf, cursor) {
  let value = 0n;
  for (let n = 0; n < 10; n++) {
    if (cursor.offset >= buf.length) throw Error('truncated');
    const byte = buf[cursor.offset++];
    value |= BigInt(byte & 127) << BigInt(7 * n);
    if (!(byte & 128)) {
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('overflow');
      return Number(value);
    }
  }
  throw Error('varint');
}
function* fields(buf, wanted) {
  if (!(buf instanceof Uint8Array)) return;
  const cursor = { offset: 0 };
  try {
    while (cursor.offset < buf.length) {
      const tag = varint(buf, cursor), number = Math.floor(tag / 8), wire = tag % 8;
      if (!number) return;
      let value;
      if (wire === 0) value = varint(buf, cursor);
      else if (wire === 2) {
        const length = varint(buf, cursor);
        if (length > buf.length - cursor.offset) return;
        if (number === wanted) value = buf.subarray(cursor.offset, cursor.offset + length);
        cursor.offset += length;
      } else if (wire === 1 || wire === 5) {
        cursor.offset += wire === 1 ? 8 : 4;
        if (cursor.offset > buf.length) return;
      } else return;
      if (number === wanted && value !== undefined) yield value;
    }
  } catch {}
}
function field(buf, wanted) { return fields(buf, wanted).next().value ?? null; }
function count(buf, n) { const v = field(buf, n); return typeof v === 'number' ? v : 0; }
function text(buf, n) { const v = field(buf, n); return v instanceof Uint8Array ? new TextDecoder('utf-8', { fatal: true }).decode(v).trim() : ''; }
// Prompt bodies can exceed a megabyte. Read only the billing, timing, model and
// step-link fields, skipping prompt payloads by their protobuf lengths.
function skimGeneration(readPart, idx, length) {
  let reads = 0;
  function read(start, size) {
    if (++reads > 4096 || size > 65536) throw Error('metadata limit');
    const value = readPart.get(start + 1, size, idx)?.part;
    if (!(value instanceof Uint8Array) || value.length !== size) throw Error('truncated');
    return value;
  }
  function scan(start, end, accept) {
    for (let offset = start; offset < end;) {
      const begin = offset, head = read(offset, Math.min(20, end - offset));
      const cursor = { offset: 0 }, tag = varint(head, cursor), number = Math.floor(tag / 8), wire = tag % 8;
      if (!number) throw Error('invalid field');
      let size = 0;
      if (wire === 0) varint(head, cursor);
      else if (wire === 2) size = varint(head, cursor);
      else if (wire === 1 || wire === 5) size = wire === 1 ? 8 : 4;
      else throw Error('invalid wire');
      const payload = begin + cursor.offset;
      offset = payload + size;
      if (offset > end) throw Error('truncated');
      accept(number, wire, begin, payload, offset);
    }
  }
  function encodeVarint(number) {
    const bytes = [];
    do {
      bytes.push((number % 128) | (number >= 128 ? 128 : 0));
      number = Math.floor(number / 128);
    } while (number);
    return Buffer.from(bytes);
  }
  const pieces = [];
  scan(0, length, (number, wire, begin, start, end) => {
    if (number === 2 || (number === 5 && end - begin <= 4096)) pieces.push(read(begin, end - begin));
    if (number !== 1 || wire !== 2) return;
    const chat = [];
    scan(start, end, (number, wire, begin, start, end) => {
      if (wire === 2 && [4, 9, 11, 12, 19, 20, 21].includes(number) && end - begin <= 65536) {
        chat.push(read(begin, end - begin));
      }
    });
    const data = Buffer.concat(chat);
    pieces.push(Buffer.from([10]), encodeVarint(data.length), data);
  });
  return Buffer.concat(pieces);
}
function timestamp(buf) { const v = count(buf, 1); return v > 0 && v < 4102444800 ? v : 0; }
function* stepIndices(data) {
  for (const value of fields(data, 2)) {
    if (typeof value === 'number') yield value;
    else {
      const cursor = { offset: 0 };
      try {
        while (cursor.offset < value.length) yield varint(value, cursor);
      } catch {}
    }
  }
}
function duration(buf) {
  const seconds = count(buf, 1) + count(buf, 2) / 1e9;
  return seconds > 0 && seconds < 24 * 3600 ? seconds : 0;
}
function stepTimestamp(metadata) { return timestamp(field(metadata, 8)) || timestamp(field(metadata, 1)); }
// Planner metadata fields follow agent-speed's documented AGY SQLite format (MIT).
function millis(metadata, n) {
  const stamp = field(metadata, n), seconds = timestamp(stamp);
  return seconds ? seconds * 1000 + Math.min(count(stamp, 2), 999999999) / 1e6 : 0;
}
function plannerStats(record) {
  if (record?.step_type !== 15 || [1, 2, 6, 7, 8, 9, 11, 12].includes(record.status)) return null;
  const metadata = record.metadata, usage = field(metadata, 9);
  const thinking = count(usage, 9), output = count(usage, 3) || thinking + count(usage, 10);
  if (thinking > 1e7 || output > 1e7) return null;
  const start = millis(metadata, 1), end = millis(metadata, 7) || millis(metadata, 22) || millis(metadata, 8);
  const ms = start && end > start && end - start < 86400000 ? end - start : 0;
  return { tokens: Math.min(thinking, output), ms, tier: text(usage, 13).slice(0, 80), end };
}
// The AGY trajectory links a provider-private worker even before it generates a billable request.
function workerActivity(db) {
  try {
    const trajectory = db.prepare("SELECT CASE WHEN length(data)<=1048576 THEN data END AS data FROM trajectory_metadata_blob LIMIT 1").get();
    const parent = text(trajectory?.data, 5).toLowerCase();
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(parent)) return;
    const last = db.prepare("SELECT idx,step_type,status,CASE WHEN length(metadata)<=1048576 THEN metadata END AS metadata FROM steps ORDER BY idx DESC LIMIT 1").get();
    if (!last) return;
    let ended = false, model = "";
    try {
      const executor = db.prepare("SELECT CASE WHEN length(data)<=1048576 THEN data END AS data FROM executor_metadata ORDER BY idx DESC LIMIT 1").get()?.data;
      ended = count(executor, 1) !== 0 && count(executor, 3) >= last.idx;
      model = text(field(field(executor, 10), 1), 28).slice(0, 160);
    } catch {}
    const open = [1, 2, 8, 9, 11].includes(last.status);
    let phase = "idle";
    if (!ended && ![6, 7, 12].includes(last.status)) {
      if (last.step_type === 15) phase = open ? "generating" : "idle";
      else if (last.step_type === 14) phase = "generating";
      else phase = open ? "tool" : last.status === 3 ? "generating" : "idle";
    }
    const at = Math.max(...[1, 6, 7, 8, 22, 32].map(n => millis(last.metadata, n)));
    return { parent, phase, at, model };
  } catch { return; }
}
const results = [];
for (const file of files) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN DEFERRED;');
    const activity = workerActivity(db);
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gen_metadata'").get()) {
      results.push({ file, buckets: [], lastActivity: 0, activity, ...(details ? { requests: [] } : {}) });
      continue;
    }
    const hasSteps = db.prepare("SELECT 1 FROM pragma_table_info('steps') WHERE name='metadata'").get();
    const step = hasSteps ? db.prepare('SELECT CASE WHEN length(metadata)<=1048576 THEN metadata END AS metadata FROM steps WHERE idx=?') : null;
    const columns = hasSteps ? db.prepare("SELECT name FROM pragma_table_info('steps')").all().map(x => x.name) : [];
    const planner = columns.includes('step_type') && columns.includes('status') ?
      db.prepare('SELECT step_type,status,CASE WHEN length(metadata)<=1048576 THEN metadata END AS metadata FROM steps WHERE idx=?') : null;
    let stepLinks;
    function linkedSteps(data, idx, event) {
      const indices = [...stepIndices(data)];
      if (indices.length || !hasSteps) return indices;
      if (!stepLinks) {
        stepLinks = { responses: new Map(), generations: new Map() };
        const links = db.prepare('SELECT idx, CASE WHEN length(metadata)<=1048576 THEN metadata END AS metadata FROM steps ORDER BY idx');
        for (const link of links.iterate()) {
          const response = text(field(link.metadata, 9), 11);
          if (response) stepLinks.responses.set(response, link.idx);
          const generation = field(field(link.metadata, 20), 3);
          if (typeof generation === 'number') stepLinks.generations.set(generation, link.idx);
        }
      }
      const response = text(field(event, 4), 11);
      const matched = (response ? stepLinks.responses.get(response) : undefined) ?? stepLinks.generations.get(idx);
      return [matched ?? idx];
    }
    const seenSteps = new Set(), seenResponses = new Set();
    const readPart = db.prepare('SELECT substr(data, ?, ?) AS part FROM gen_metadata WHERE idx=?');
    const query = db.prepare('SELECT idx, length(data) AS size, CASE WHEN length(data)<=1048576 THEN data END AS data FROM gen_metadata WHERE data IS NOT NULL ORDER BY idx');
    const buckets = new Map(), requests = [], boundaries = [];
    let limited = false;
    if (details && columns.includes('step_type')) {
      const hasPayload = columns.includes('step_payload'), hasStatus = columns.includes('status');
      const query = 'SELECT idx, CASE WHEN length(metadata)<=1048576 THEN metadata END AS metadata' +
        (hasStatus ? ',status' : '') + (hasPayload ? ',CASE WHEN length(step_payload)<=1048576 THEN step_payload END AS step_payload' : '') +
        ' FROM steps WHERE step_type=23';
      for (const row of db.prepare(query).iterate()) {
        const cp = row.step_payload ? field(row.step_payload, 30) : null;
        // A title checkpoint without a summary is not a context reset.
        const compact = cp ? !!text(cp, 5) : hasPayload ? row.status === 5 : !hasStatus || [3, 5].includes(row.status);
        const at = millis(row.metadata, 1) || millis(row.metadata, 8);
        if (compact && at >= since) boundaries.push({ id: 'compaction:' + row.idx, kind: 'compaction', at,
          modelId: '', label: '', input: null, cached: null, output: null, ttftMs: null, decodeMs: null, error: null });
      }
    }
    let lastActivity = 0;
    for (const row of query.iterate()) {
      try {
        const data = row.data ?? skimGeneration(readPart, row.idx, row.size);
        const event = field(data, 1), usage = field(event, 4);
        if (!(usage instanceof Uint8Array) && !details) continue;
        const modelId = text(event, 19), label = text(event, 21);
        // ModelUsageStats field 1 is the model enum, not an input token counter.
        const inputTokens = count(usage, 2);
        const outputTokens = count(usage, 3), cacheReadTokens = count(usage, 5);
        const error = details ? text(data, 5).slice(0, 1000) : '';
        if (!modelId && !label && !outputTokens && !cacheReadTokens && !count(usage, 2) && !error) continue;
        if (!(inputTokens + outputTokens + cacheReadTokens) && !error) continue;
        if (!Number.isSafeInteger(inputTokens + outputTokens + cacheReadTokens)) continue;
        const indices = linkedSteps(data, row.idx, event);
        const seconds = timestamp(field(field(event, 9), 4)) || indices.map(index => stepTimestamp(step?.get(index)?.metadata)).find(Boolean) || 0;
        const response = text(usage, 11);
        if (response && seenResponses.has(response)) continue;
        if (!seconds) continue;
        if (details) {
          const at = millis(field(event, 9), 4) || seconds * 1000;
          if (at >= since) {
            let requestId = response;
            if (!requestId) for (const pair of fields(event, 20)) {
              if (text(pair, 1) === 'request_id') { requestId = text(pair, 2); break; }
            }
            const first = duration(field(event, 11)), decode = duration(field(event, 12));
            requests.push({ id: requestId || 'generation:' + row.idx, at, modelId, label,
              input: usage instanceof Uint8Array ? inputTokens : null,
              cached: usage instanceof Uint8Array ? cacheReadTokens : null,
              output: usage instanceof Uint8Array ? outputTokens : null,
              ttftMs: first ? first * 1000 : null, decodeMs: decode ? decode * 1000 : null,
              error: error || null });
            if (requests.length > maxRequests * 2) { requests.splice(0, maxRequests); limited = true; }
          }
          if (response) seenResponses.add(response);
          continue;
        }
        const day = formatter.format(new Date(seconds * 1000));
        const priceDay = new Date(seconds * 1000).toISOString().slice(0, 10);
        const prompt = inputTokens + cacheReadTokens;
        // One representative size for all requests in the same pricing bands.
        const boundary = contextBounds.findLast(value => prompt > value);
        const contextSize = boundary === undefined ? 0 : boundary + 1;
        const at = seconds * 1000;
        const hour = Math.floor(at / 3600000) * 3600000;
        const key = JSON.stringify([day, priceDay, modelId, label, contextSize, hour]);
        const bucket = buckets.get(key) || { day, priceDay, modelId, label, contextSize, hour, first: at, last: at, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
          requests: 0, thinkingTokens: 0, thinkingMs: 0, thinkingSamples: 0, tier: '', tierAt: 0, decodeSamples: 0, decodeSeconds: 0, decodedTokens: 0, firstSeconds: 0, firstSamples: 0 };
        bucket.inputTokens += inputTokens; bucket.outputTokens += outputTokens; bucket.cacheReadTokens += cacheReadTokens;
        const firstToken = duration(field(event, 11)), decode = duration(field(event, 12));
        bucket.requests++;
        bucket.first = Math.min(bucket.first, at);
        bucket.last = Math.max(bucket.last, at);
        if (firstToken) { bucket.firstSamples++; bucket.firstSeconds += firstToken; }
        if (decode && outputTokens) { bucket.decodeSamples++; bucket.decodedTokens += outputTokens; bucket.decodeSeconds += decode; }
        if (planner) for (const idx of indices) {
          if (seenSteps.has(idx)) continue;
          const stat = plannerStats(planner.get(idx));
          if (!stat) continue;
          seenSteps.add(idx);
          if (stat.tokens > 0 && stat.ms > 0) {
            bucket.thinkingTokens += stat.tokens; bucket.thinkingMs += stat.ms; bucket.thinkingSamples++;
          }
          if (stat.tier && stat.end >= bucket.tierAt) { bucket.tier = stat.tier; bucket.tierAt = stat.end; }
        }
        if (response) seenResponses.add(response);
        buckets.set(key, bucket); lastActivity = Math.max(lastActivity, seconds * 1000);
      } catch {}
    }
    results.push({ file, buckets: [...buckets.values()], lastActivity, activity,
      ...(details ? { requests: [...requests, ...boundaries].sort((a,b) => a.at-b.at).slice(-maxRequests),
        limited: limited || requests.length + boundaries.length > maxRequests } : {}) });
  } catch (error) {
    results.push({ file, error: error.message });
  } finally { db?.close(); }
}
process.stdout.write(JSON.stringify(results));
`;
