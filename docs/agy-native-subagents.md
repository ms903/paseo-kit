# 从 Paseo「运行中」打开 AGY 内部子 Agent

在 AGY 父会话里，点输入框上方的「N 个运行中」，再点 worker 名称，即可查看它自己的消息、思考和工具记录。AGY 派生的子 Agent 使用 Paseo 原生的只读详情。worker 完成后会退出运行计数，仍可从本次会话的子 Agent 列表查看。

工作区侧栏统计整个工作区的活动，包含其他会话和心跳。输入框上方的列表只展示当前会话下的子 Agent。AGY 的同一个 worker 可同时出现在多处记录中，列表按会话身份合并。

桌面端点「1 个运行中」，列表里会出现 worker 的名字。下图来自 Paseo 0.18.2 和一个模拟 AGY 会话。

![桌面端展开「1 个运行中」并显示「影像核验」](images/agy-native-subagents-list.png)

[查看手机宽度下点开「影像核验」后的原生详情](images/agy-native-subagent-detail.png)

## 在 Ubuntu daemon 上安装

适用于官方 npm 版 Paseo daemon **0.18.1 和 0.18.2**，需要 Node.js 和 curl。在每台需要此功能的 daemon 上，用安装 Paseo 的账号运行以下命令。

```bash
curl -fL https://raw.githubusercontent.com/ms903/paseo-kit/native-agy-0.1.0/scripts/agy-native-subagents.mjs -o agy-native-subagents.mjs
node agy-native-subagents.mjs status
node agy-native-subagents.mjs install
```

`status` 会显示检测到的 daemon 版本和文件路径。多套安装并存时，传入运行该 daemon 的 npm CLI 路径，例如 `node agy-native-subagents.mjs install --paseo /opt/paseo/bin/paseo`。也可以用 `--server-dir` 指定其 `@getpaseo/server` 包目录。安装器会核对版本、原文件和下载内容，遇到未知版本或本地自定义 provider 会说明原因并退出。

等正在运行的任务结束，用平时的方式重启对应的 daemon。默认 CLI 实例可执行 `paseo daemon restart`。重开 AGY 父会话，已有会话在 provider 恢复后会重新读取本机的 worker 记录。如果刚重启后仍看不到旧会话的 worker，在该父会话发送下一条消息即可恢复连接。手机和桌面使用同一台 daemon 时，只需在该 daemon 安装一次。

## 更新和卸载

升级 Paseo daemon 后，先运行 `node agy-native-subagents.mjs status`。对支持的版本，显示 `official provider` 时可重新运行 `install`。要回退，在同一套安装上运行以下命令，再在空闲时重启对应的 daemon。

```bash
node agy-native-subagents.mjs remove
```

安装和卸载只替换 daemon 内置 Antigravity provider 的入口文件。账号和工作区插件继续使用各自的发布版本。[适配器源码与测试](https://github.com/ms903/paseo/pull/1)
