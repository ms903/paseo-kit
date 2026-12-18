# ms903's Paseo plugins

[中文](README.md) · [Maintainer guide (Chinese)](docs/maintenance.md) · [Changelog](CHANGELOG.md)

ms903 maintains seven active plugins for **Paseo 0.21.3**. **Token Usage (`0.10.0`)** aggregates live token usage, cost estimates, fixed 6-card 14-day session diagnostics, session subagent activity and request records across all connected Paseo hosts (`paseo >= 0.21.0`, `app >= 0.20.0`). **Antigravity Workbench (`0.11.3`)** uses Paseo `0.21` workspace layout, declarative composer pills and lifecycle hooks (`paseo >= 0.21.0`, `app >= 0.20.0`) with a pure-plugin native subagent inspector supporting side-by-side split views (`beside`, retiring the obsolete `0.18` host monkey patch), keeping the Account pill persistent while showing Tasks and Subagents pills on demand. All seven share consistent Paseo `0.21` popover spacing and borderless inset cards. Plugins installed through the Kit registry follow their individual published releases. [Host release](https://github.com/getpaseo/paseo/releases/tag/v0.21.3)

| Plugin | Purpose |
| --- | --- |
| [media-studio](plugins/media-studio) | Review video, audio and images in chat, send timecoded notes, and transfer media. Previews use FFmpeg on the daemon host. Playback and uploads use the web or desktop client. |
| [file-download](plugins/file-download) | Download the focused file preview on web and desktop with Ctrl+S or Cmd+S. The shortcut still saves edits inside the editor. |
| [paseo-latex-companion](plugins/paseo-latex-companion) | Render inline, display and table formulas on web and desktop alongside official Better Paseo with its Markdown renderer enabled. |
| [host-monitor](plugins/host-monitor) | Read CPU, memory, disk, network and available GPU metrics for the selected host. |
| [Colab Status](plugins/colab-status) | See remaining compute units and active Colab runtimes in the sidebar footer. Open it for balances, hourly usage and runtimes by account. Requires an authorized colab-ctl installation on the Ubuntu daemon. |
| [ccusage-stats](plugins/ccusage-stats) | Aggregate token and cost trends, per-host and per-model breakdowns, session speed/diagnostics and native Antigravity, Codex and Grok request records across all connected Paseo hosts or filter to a single host (`paseo >= 0.21.0`, `app >= 0.20.0`). Installation runs npm on each daemon host. |
| [Antigravity Workbench](plugins/antigravity-accounts) | Accounts, live quotas, routing, on-demand tasks and native subagent & swarm inspector (with side-by-side split view), artifact previews and attachments on an Ubuntu daemon (`paseo >= 0.21.0`, `app >= 0.20.0`). |

## Retired plugins and compatibility

[Workspace Sessions (会话管理)](plugins/heartbeat-status) (`heartbeat-status`), `tab-recovery` and `antigravity-artifacts` are retired. Their directories remain in the archive solely for compatibility with existing installations and historical release tags. New installations can skip all three.

In Paseo `0.21+`, the sidebar shows native counts for subagents (`◌`) and scheduled heartbeats (`♡`). Select the heartbeat pill above the composer to open **Manage heartbeats**. If you already have Workspace Sessions, run `paseo plugin remove heartbeat-status` or disable it in plugin settings. Antigravity Workbench retains the `antigravity-accounts` ID and now provides the artifacts panel. [Migration](docs/plugin-registry.md#两个合并插件的交接)

## Install and update

If several plugins show the same old and new commit, run this migration once on each Ubuntu daemon. It compares installed plugin contents with their individual release pins and preserves settings, accounts and disabled plugins. Automatic restart requires a verified user systemd service and retains that service's startup environment. [Registry setup, recovery and migration (Chinese)](docs/plugin-registry.md#迁移已安装的插件)

```sh
curl -fsSL https://raw.githubusercontent.com/ms903/paseo-kit/main/scripts/migrate-kit-updates.mjs -o /tmp/paseo-kit-updates.mjs
node /tmp/paseo-kit-updates.mjs --apply --restart
```

Append `--service paseo.service` to select the original user service, or `--home /path/to/daemon` for a custom directory. Omit `--apply --restart` to preview. If the original service cannot be verified, the tool stops before taking the daemon down. For CLI launches or system-wide services, stop and start it using the original launch method, with `--apply` in between.

If an older script left a user-managed `paseo.service` stopped, run `systemctl --user start paseo.service` to restore it. The updated tool records a recovery command, attempts recovery after stop errors or interruption, and verifies the daemon's connection, identity and listen address before reporting completion.

Enable plugins in **Settings → Plugins** on the target daemon. The example uses `ccusage-stats`. For another plugin, use its directory name from the table above. Run the migration above after a direct Git install to enable independent updates.

```sh
paseo plugin install git:ms903/paseo-kit:plugins/ccusage-stats
paseo plugin update ccusage-stats --check
paseo plugin update ccusage-stats
paseo plugin ls
```

To install a specific revision, append `--ref <tag-or-commit>`. To return to a known revision of an existing Git installation, run `paseo plugin update <id> --ref <tag-or-commit>`. [Git source reference](https://github.com/getpaseo/paseo/blob/v0.18.1/docs/plugins.md#install-a-git-source)

Use **Settings → Host → Plugins → Antigravity Workbench** or `/account` to manage sessions. On **Paseo 0.21.0+**, you can run `paseo plugin require antigravity-accounts` to enable required-plugin protection so the daemon never bypasses account routing hooks on plugin failure. Saved quota appears in Paseo Usage, and the **Antigravity** tab in Token Usage provides conversation analytics.

[Plugin interfaces and design sources](docs/plugin-interfaces.md)

## Configure in Paseo

Open **Settings → the host → Plugins** and choose an installed plugin. Its header controls activation.

| Plugin | Settings |
| --- | --- |
| Antigravity Workbench | Configure accounts, quota routing and session artifacts. |
| Token Usage | Show session speed, choose the composer reading (first-token latency, live output, average decode or whole turn), and set the live window. Defaults to on, live, 5 seconds. |
| Download file | Enable the Ctrl+S / Cmd+S download shortcut. The command center action is always available. |
| Colab Status | Refresh every 1, 2 or 5 minutes. Optionally show CU per hour in the sidebar. Defaults to 1 minute with the rate in the detail panel. |
| Host Monitor | Toggle five sidebar metrics individually. CPU and memory refresh every 2, 5, 10 or 30 seconds. Default 2. |
| Media Studio | Configure playback quality, encoding, FFmpeg paths, storage folders, remote hosts, agent tools, turn cards and the composer shortcut. |
| LaTeX Companion | Set formula size to 100%, 110%, 125% or 150% and toggle table typesetting. Preferences follow the reading client. |

Session throughput integrates Drenalol’s Turn Speed meter and labels estimates where applicable. [Turn Speed](https://github.com/Drenalol/paseo-turn-speed)

## License and provenance

This collection derives from a31521424/paseo-kit and retains its copyright notices and commit history. The repository uses Apache-2.0. The LaTeX companion includes KaTeX, Marked and fonts under their respective licenses. [Upstream](https://github.com/a31521424/paseo-kit) · [LICENSE](LICENSE) · [NOTICE](NOTICE) · [Third-party licenses](plugins/paseo-latex-companion/licenses)
