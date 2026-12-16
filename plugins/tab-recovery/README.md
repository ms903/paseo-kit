# tab-recovery

> **退役归档** · `tab-recovery` 的功能曾并入[会话管理](../heartbeat-status/README.md)（`heartbeat-status`）。在 Paseo `0.21+` 下，两者均已退役归档，仅作存量兼容保留，新环境无需安装。[旧面板交接](../../docs/plugin-registry.md#两个合并插件的交接)
>
> **Retired and archived** · Workspace Sessions (`heartbeat-status`) previously incorporated `tab-recovery`. Both plugins are retired on Paseo `0.21+` and remain only for compatibility with existing installations. New hosts need neither plugin.

Reopen agent tabs that were closed by accident.

See [OVERVIEW.md](OVERVIEW.md) for what it does, how it works and its limits.

The archived version requires Paseo 0.21.0 or later and app 0.20.0 or later.

## Settings

Open **Settings → Plugins → Closed agents → History** and set **Maximum closed agents** to 10, 25 or 50 per workspace. The default is 50, newest first. Changing the limit only changes the list shown in the panel.

## Develop

```bash
npm run typecheck
paseo plugin reload tab-recovery
paseo plugin logs tab-recovery
```
