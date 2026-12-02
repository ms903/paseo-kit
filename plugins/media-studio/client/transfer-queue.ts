import type { PendingUpload } from "../shared/rpc";
import type { Transfer } from "./state";

/** Preserve the newest-first order within each group. Paused and failed uploads can still resume. */
export function partitionTransfers(transfers: readonly Transfer[], uploads: readonly PendingUpload[] = []) {
  const active: Transfer[] = [];
  const attention: Transfer[] = [];
  const finished: Transfer[] = [];
  for (const transfer of transfers) {
    switch (transfer.status) {
      case "running":
      case "retrying":
        active.push(transfer);
        break;
      case "paused":
      case "failed":
        attention.push(transfer);
        break;
      case "done":
      case "canceled":
        finished.push(transfer);
    }
  }
  // A poll may still include the upload that just resumed, finished, or was canceled.
  const represented = new Set(transfers.map(transfer => transfer.uploadId));
  const pending = uploads.filter(upload => !represented.has(upload.uploadId));
  return { active, attention, finished, pending };
}
