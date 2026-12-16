import { SESSION_PAGE_SIZE } from "../shared/usage";
import type { RequestFilters, RequestPage } from "../shared/requests";
import { countSamples, type RequestWindow, type SessionList, type SessionListInput } from "./fleet-merge";

export async function readSessionWindow(read: (input: SessionListInput) => Promise<SessionList>,
  input: SessionListInput, multi: boolean, signal?: AbortSignal): Promise<SessionList> {
  if (!multi) return read(input);
  const first = await read({ ...input, offset: 0 });
  const end = Math.min(first.total, (input.offset ?? 0) + SESSION_PAGE_SIZE);
  if (end <= SESSION_PAGE_SIZE) return first;
  const sessions = new Map<string, SessionList["sessions"][number]>();
  let complete = first.complete;
  for (let offset = 0; offset < end; offset += SESSION_PAGE_SIZE) {
    if (signal?.aborted) throw new Error("Session read cancelled");
    const page = offset ? await read({ ...input, offset }) : first;
    complete &&= page.complete;
    for (const row of page.sessions) sessions.set(JSON.stringify([row.agent, row.id]), row);
    if (page.offset !== offset || offset + SESSION_PAGE_SIZE >= page.total) break;
  }
  return { ...first, sessions: [...sessions.values()], complete };
}

export async function readRequestWindow(read: (input: RequestFilters) => Promise<RequestPage>,
  input: RequestFilters, multi: boolean, signal?: AbortSignal): Promise<RequestWindow> {
  if (!multi) return read(input);
  const first = await read({ ...input, offset: 0 });
  const { pageSize, total, summary: { totals } } = first;
  if (total <= pageSize) return first;
  if (pageSize <= 0) throw new Error("Invalid request page size");
  const end = input.offset + pageSize;
  // Only the visible prefix needs rows. When timing exists the RPC omits the two
  // independent non-null denominators, so count samples on later pages as well.
  const timed = totals.avgSpeed != null || totals.avgTtftMs != null;
  const samples = timed ? countSamples(first.rows) : undefined;
  const seen = new Set(first.rows.map(row => row.id));
  const rows = first.rows.slice();
  for (let offset = pageSize; offset < total && (timed || offset < end); offset += pageSize) {
    if (signal?.aborted) throw new Error("Request read cancelled");
    const page = await read({ ...input, offset, refresh: false });
    const fresh = page.rows.filter(row => !seen.has(row.id));
    for (const row of fresh) seen.add(row.id);
    if (samples) countSamples(fresh, samples);
    if (offset < end) rows.push(...fresh);
    if (page.offset !== offset || offset + pageSize >= page.total) break;
  }
  return { ...first, rows, samples };
}
