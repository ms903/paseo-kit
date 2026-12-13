import { defineTranslations } from "@getpaseo/plugin/client";

export const messages = defineTranslations({ resources: {
  en: {
    title: "Workspace Sessions", layout: "Workspace layout", activity: "Session activity",
    running: "{{count}} subagents running", one: "1 subagent running", heartbeat: "Heartbeat",
    preview: "Preview", sample: "Review training results", sampleGroup: "Research",
    layoutHint: "To use this layout, choose Workspace Sessions in Settings → Sidebar → Sidebar view. These preferences apply to this device.",
    preset: "Layout preset", compact: "Compact", standard: "Standard", spacious: "Spacious", custom: "Custom",
    showLastActivity: "Last activity time", showChanges: "Git additions and deletions", sampleTwo: "Draft the methods section",
    spacing: "Typography and spacing", content: "Row content", groupGap: "Space between projects",
    rowGap: "Space between workspaces", fontSize: "Title font size", lineSpacing: "Extra line spacing",
    titleLines: "Maximum title lines", order: "Sort workspaces", recent: "Recent activity", name: "Name",
    showBranch: "Git branch", showPath: "Directory", showLabels: "Labels", showActivity: "Running subagent count",
    showHeartbeat: "Heartbeat label", reset: "Restore layout defaults", reload: "Retry", loading: "Loading…",
    empty: "No workspaces", host: "Host", project: "Project", options: "Layout settings", pinned: "Pinned",
    done: "Idle", needs_input: "Needs input", failed: "Failed", attention: "Needs attention", busy: "Running", waiting: "Waiting",
  },
  "zh-CN": {
    title: "会话管理", layout: "工作区布局", activity: "会话活动",
    running: "{{count}} 个子 Agent 运行中", one: "1 个子 Agent 运行中", heartbeat: "心跳",
    preview: "预览", sample: "核对训练结果并生成报告", sampleGroup: "研究项目",
    layoutHint: "在「设置 → 侧边栏 → 侧边栏视图」选择「会话管理」即可使用此布局。外观偏好保存在当前设备。",
    preset: "布局预设", compact: "紧凑", standard: "标准", spacious: "宽松", custom: "自定义",
    showLastActivity: "最近活动时间", showChanges: "Git 增删行数", sampleTwo: "整理实验方法",
    spacing: "字号与间距", content: "行内内容", groupGap: "项目组间距", rowGap: "工作区行间距",
    fontSize: "标题字号", lineSpacing: "文字行距（附加）", titleLines: "标题最多行数", order: "工作区排序",
    recent: "最近活动", name: "名称", showBranch: "Git 分支", showPath: "目录", showLabels: "标签",
    showActivity: "运行中的子 Agent 数量", showHeartbeat: "心跳文字", reset: "恢复默认布局", reload: "重试",
    loading: "正在读取…", empty: "暂无工作区", host: "主机", project: "项目", options: "布局设置", pinned: "已置顶",
    done: "空闲", needs_input: "需要输入", failed: "失败", attention: "需要注意", busy: "运行中", waiting: "等待中",
  },
} });
