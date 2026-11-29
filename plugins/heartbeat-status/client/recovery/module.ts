import type { PluginClientContext } from "@getpaseo/plugin/client";

// Listen before reading. A slow read from before a setting or catalog change cannot win.
export function watchModule(client: PluginClientContext, read: () => Promise<boolean>, mount: () => () => void) {
  let disposed = false;
  let revision = 0;
  let unmount: (() => void) | undefined;
  async function refresh() {
    const generation = ++revision;
    try {
      const enabled = await read();
      if (disposed || generation !== revision) return;
      if (enabled && !unmount) unmount = mount();
      if (!enabled && unmount) { unmount(); unmount = undefined; }
    } catch { /* Keep the last known owner until the daemon answers again. */ }
  }
  const feed = client.paseo.observeEvents(["status.plugin_catalog_changed", "status.plugin_settings_changed"]);
  const off = feed.subscribe({ snapshot: refresh, update: refresh });
  const timer = setInterval(refresh, 30_000);
  void refresh();
  return () => { disposed = true; clearInterval(timer); off(); unmount?.(); void feed.release().catch(() => {}); };
}
