import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const layoutSettings = defineSettings({
  id: "workspace-layout", scope: "device", version: 1,
  schema: z.object({
    groupGap: z.number().int().min(0).max(32).default(12),
    rowGap: z.number().int().min(0).max(16).default(2),
    fontSize: z.number().int().min(12).max(22).default(15),
    lineSpacing: z.number().int().min(0).max(12).default(4),
    titleLines: z.number().int().min(1).max(3).default(1),
    order: z.enum(["recent", "name"]).default("recent"),
    showBranch: z.boolean().default(false),
    showPath: z.boolean().default(false),
    showLabels: z.boolean().default(false),
    showLastActivity: z.boolean().default(true),
    showChanges: z.boolean().default(false),
    showActivity: z.boolean().default(true),
    showHeartbeat: z.boolean().default(true),
  }),
});
export type Layout = z.output<typeof layoutSettings.schema>;
export const defaultLayout = layoutSettings.schema.parse({});

export const presets = {
  compact: { groupGap: 4, rowGap: 0, fontSize: 13, lineSpacing: 2, titleLines: 1 },
  standard: { groupGap: 12, rowGap: 2, fontSize: 15, lineSpacing: 4, titleLines: 1 },
  spacious: { groupGap: 16, rowGap: 6, fontSize: 18, lineSpacing: 6, titleLines: 2 },
} as const;

export function layoutPreset(layout: Layout) {
  return (Object.keys(presets) as (keyof typeof presets)[]).find(name =>
    (Object.keys(presets[name]) as (keyof typeof presets.standard)[]).every(key => layout[key] === presets[name][key])) ?? "custom";
}
