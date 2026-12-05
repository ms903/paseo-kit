import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import { closeRpc, hostRpc, openRpc, readRpc } from "../shared/download";
import { base64ToBytes, readFocusedTab, openSaveSink, type SaveSink } from "./web";

type Rpc = PluginClientContext["rpc"];

export interface DownloadRecord {
  id: string;
  /** As the file tab holds it; the daemon resolves it against the workspace. */
  path: string;
  name: string;
  workspaceId: string;
  startedAt: number;
  completedAt: number | null;
  status: "downloading" | "done" | "failed" | "canceled";
  received: number;
  total: number;
  error: string | null;
}

export interface Notice {
  message: string;
  variant: "info" | "success" | "error";
  code?: "alreadyRunning" | "downloading" | "downloaded" | "failed";
  name?: string;
  error?: string;
}

// History lives in this page's memory only: a reload starts it over.
let records: readonly DownloadRecord[] = [];
const recordListeners = new Set<() => void>();
const noticeListeners = new Set<(notice: Notice) => void>();
let nextId = 1;
const cancellations = new Map<string, { canceled: boolean }>();
export function cancelDownload(id: string): void {
  const state = cancellations.get(id);
  if (state) state.canceled = true;
}

function setRecords(next: readonly DownloadRecord[]): void {
  records = next;
  for (const listener of recordListeners) listener();
}

function updateRecord(id: string, patch: Partial<DownloadRecord>): void {
  setRecords(records.map((record) => (record.id === id ? { ...record, ...patch } : record)));
}

export function useDownloadRecords(): readonly DownloadRecord[] {
  return useSyncExternalStore(
    (listener) => {
      recordListeners.add(listener);
      return () => recordListeners.delete(listener);
    },
    () => records,
  );
}

export function removeRecord(id: string): void {
  setRecords(records.filter((record) => record.id !== id));
}

export function clearFinishedRecords(): void {
  setRecords(records.filter((record) => record.status === "downloading"));
}

/** Shows a toast through the mounted notice host, if any; see NoticeHost. */
export function notify(notice: Notice): void {
  for (const listener of noticeListeners) listener(notice);
}

export function subscribeNotices(listener: (notice: Notice) => void): () => void {
  noticeListeners.add(listener);
  return () => noticeListeners.delete(listener);
}

export const NOT_A_FILE = "The current tab is not a file. Open a file preview first.";

/** Downloads the given file tab path in chunks and records it in the history. */
export async function downloadFile(rpc: Rpc, workspaceId: string, path: string): Promise<void> {
  if (cancellations.size >= 2) {
    notify({ message: "Two downloads are already running", variant: "info", code: "alreadyRunning" });
    return;
  }
  const id = String(nextId++);
  const state = { canceled: false };
  cancellations.set(id, state);
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  setRecords([
    { id, path, name, workspaceId, startedAt: Date.now(), completedAt: null, status: "downloading", received: 0, total: 0, error: null },
    ...records,
  ]);
  notify({ message: `Downloading ${name}`, variant: "info", code: "downloading", name });
  let transferId: string | null = null;
  let sink: SaveSink | null = null;
  try {
    sink = await openSaveSink(name);
    if (state.canceled) throw new Error("Canceled");
    const transfer = await rpc(openRpc, { workspaceId, path });
    transferId = transfer.transferId;
    updateRecord(id, { total: transfer.size });
    sink.validateSize(transfer.size);
    let offset = 0;
    while (offset < transfer.size) {
      const chunk = await rpc(readRpc, { transferId, offset });
      if (state.canceled) throw new Error("Canceled");
      const bytes = base64ToBytes(chunk.base64);
      if (chunk.nextOffset !== offset + bytes.length || chunk.nextOffset > transfer.size || bytes.length === 0) throw new Error("The file changed during download");
      await sink.write(bytes);
      offset = chunk.nextOffset;
      updateRecord(id, { received: offset });
      if (chunk.done) break;
    }
    if (offset !== transfer.size) throw new Error("The file changed during download");
    if (state.canceled) throw new Error("Canceled");
    await sink.close();
    sink = null;
    updateRecord(id, { status: "done", received: transfer.size, completedAt: Date.now() });
    notify({ message: `Downloaded ${name}`, variant: "success", code: "downloaded", name });
  } catch (error) {
    await sink?.abort().catch(() => undefined);
    if (state.canceled || (error as { name?: string }).name === "AbortError") {
      updateRecord(id, { status: "canceled" });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    updateRecord(id, { status: "failed", error: message });
    notify({ message: `Could not download ${name}: ${message}`, variant: "error", code: "failed", name, error: message });
  } finally {
    cancellations.delete(id);
    if (transferId) void rpc(closeRpc, { transferId }).catch(() => undefined);
  }
}

/**
 * The daemon's server ID, fetched once. With several hosts connected, each host's copy of the plugin
 * hears the shortcut; only the one that owns the workspace on screen answers it.
 */
export function createHostCheck(rpc: Rpc): (serverId: string) => boolean {
  let own: string | null = null;
  let pending = false;
  function identify() {
    if (own !== null || pending) return;
    pending = true;
    void rpc(hostRpc, {}).then((result) => { own = result.serverId; })
      .catch(() => {}).finally(() => { pending = false; });
  }
  identify();
  return (serverId) => {
    identify();
    return own === serverId;
  };
}

/**
 * Claims the save shortcut only for a focused file preview on this host.
 */
export function downloadFocusedFile(rpc: Rpc, ownsServer: (serverId: string) => boolean): boolean {
  const focused = readFocusedTab();
  if (!focused || !ownsServer(focused.serverId)) return false;
  if (!focused.filePath) return false;
  void downloadFile(rpc, focused.workspaceId, focused.filePath);
  return true;
}
