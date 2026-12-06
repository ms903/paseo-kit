// React Native adaptation of Tremor Blocks' KPI Card 01 and Grid List 06.
// Copyright (c) 2025 Tremor Labs, Inc. MIT; see LICENSE.
// https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/kpi-cards/kpi-card-01.tsx
// https://github.com/tremorlabs/tremor-blocks/blob/b319e8d3d3678a4f60f4802f7e85bc1abc52d598/src/content/components/grid-lists/grid-list-06.tsx
// Restyled on the shared Paseo Kit tokens (client/ui-kit.tsx).
import type { PluginTheme } from "@getpaseo/plugin";
import type { ReactNode } from "react";
import { Badge, Stat } from "../ui-kit";

export function StatusBadge({ label, tone, theme }: {
  label: string; tone: "live" | "neutral" | "warning"; theme: PluginTheme;
}) {
  return <Badge theme={theme} size="sm" label={label} dot={tone !== "neutral"}
    tone={tone === "live" ? "success" : tone === "warning" ? "warning" : "neutral"} />;
}

export function Kpi({ theme, label, value, unit, valueLabel, valueId, children }: {
  theme: PluginTheme; label: string; value: string; unit: string;
  valueLabel?: string; valueId?: string; children?: ReactNode;
}) {
  return <Stat theme={theme} label={label} value={value} unit={unit} valueLabel={valueLabel} valueTestID={valueId}
    style={{ flexBasis: "44%", flexGrow: 1, minWidth: 120, gap: 4 }}>{children}</Stat>;
}
