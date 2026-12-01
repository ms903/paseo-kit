import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createColabSampler } from "./server/sampler";
import { settingsDefinition } from "./shared/settings";
import { colabStatusRpc } from "./shared/status";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(settingsDefinition);
  const sampler = createColabSampler();
  server.handle(colabStatusRpc, ({ refresh }) => sampler.read(refresh));
  return () => sampler.stop();
}
