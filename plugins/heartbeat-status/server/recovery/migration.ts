import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { limits } from "../../shared/recovery/settings";

function readJson(path: string) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { return null; }
}

// The legacy installer identity and data remain available to older clients and rollback.
// Publish a complete settings envelope atomically, and never replace an existing preference.
export function importHistory(home = process.env.PASEO_HOME || join(homedir(), ".paseo")) {
  const folder = join(home, "plugin-settings", "heartbeat-status");
  const destination = join(folder, "history.json");
  if (existsSync(destination)) return;
  const old = readJson(join(home, "plugin-settings", "tab-recovery", "history.json"));
  const source = readJson(join(home, "config.json"))?.plugins?.["tab-recovery"];
  if (!old && !source) return;
  const limit = old?.version === 1 && limits.includes(old.values?.limit) ? old.values.limit : "50";
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temporary = join(folder, ".history-" + randomUUID());
  writeFileSync(temporary, JSON.stringify({ version: 1, values: { limit, enabled: source?.enabled !== false } }), { mode: 0o600, flag: "wx" });
  try { linkSync(temporary, destination); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  finally { unlinkSync(temporary); }
}
