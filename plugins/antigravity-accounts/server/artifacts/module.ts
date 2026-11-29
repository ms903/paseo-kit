import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { artifactOwner, artifactSettings } from "../../shared/artifact-settings";
import { registerArtifacts } from "./register";

export function inheritArtifactPreference(home = process.env.PASEO_HOME || join(homedir(), ".paseo")) {
  const folder = join(home, "plugin-settings", "antigravity-accounts");
  const destination = join(folder, "artifacts.json");
  if (existsSync(destination)) return;
  let legacy;
  try { legacy = JSON.parse(readFileSync(join(home, "config.json"), "utf8")).plugins?.["antigravity-artifacts"]; }
  catch { return; }
  if (!legacy) return;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temp = join(folder, ".artifacts-" + randomUUID());
  writeFileSync(temp, JSON.stringify({ version: 1, values: { enabled: legacy.enabled !== false } }), { flag: "wx", mode: 0o600 });
  try { linkSync(temp, destination); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  finally { unlinkSync(temp); }
}

export function registerArtifactModule(server: PluginServerContext, brain: string) {
  inheritArtifactPreference();
  const settings = server.registerSettings(artifactSettings);
  async function enabled() {
    const state = await settings.read();
    return state.status === "ready" && state.values.enabled;
  }
  server.handle(artifactOwner, async (_, { paseo }) => {
    if (!await enabled()) return "off";
    const legacy = (await paseo.config.get()).config.plugins?.["antigravity-artifacts"];
    return legacy && legacy.enabled !== false ? "legacy" : "workbench";
  });
  registerArtifacts(server, brain, enabled);
}
