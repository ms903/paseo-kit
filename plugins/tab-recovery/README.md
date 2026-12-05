# tab-recovery

> **已合并提示 / Merged into `heartbeat-status`**：本插件功能已并入 [会话管理 · Workspace Sessions (`heartbeat-status`)](../heartbeat-status/README.md)，本目录仅作存量安装升级兼容保留。新安装请直接使用 `heartbeat-status`；已安装用户升级 `heartbeat-status` 后可停用本插件，详见[两个合并插件的交接](../../docs/plugin-registry.md#两个合并插件的交接)。
>
> This plugin has been merged into [Workspace Sessions (`heartbeat-status`)](../heartbeat-status/README.md) and is kept here only for upgrade compatibility with existing installations.

Reopen agent tabs that were closed by accident.

See [OVERVIEW.md](OVERVIEW.md) for what it does, how it works and its limits.

## Install

```bash
paseo plugin install git:ms903/paseo-kit:plugins/tab-recovery
```

Or from a local clone of [paseo-kit](../../README.md):

```bash
cd plugins/tab-recovery && npm install
paseo plugin install "$PWD"
```

Supports Paseo 0.11.1 or later with plugins enabled on the daemon. On Paseo 0.18.1, the plugin restores agents using the connected daemon's SDK. Older hosts that lack the SDK reload method need the matching `paseo` CLI on the daemon's PATH.

## Settings

Open **Settings → Plugins → Closed agents → History** and set **Maximum closed agents** to 10, 25 or 50 per workspace. The default is 50, newest first. Changing the limit only changes the list shown in the panel.

## Develop

```bash
npm run typecheck
paseo plugin reload tab-recovery
paseo plugin logs tab-recovery
```
