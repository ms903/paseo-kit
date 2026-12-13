import { Icon, ProviderIcon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";

const PROVIDER_ICON_ALIASES: Record<string, string> = {
  amp: "amp-acp",
  droid: "factory-droid",
  qwen: "qwen-code",
};

/** Maps ccusage/Paseo provider identifiers to Paseo's ProviderIcon IDs. */
export function normalizeProviderIconId(provider: string | null | undefined): string | null {
  if (typeof provider !== "string") return null;
  const base = provider.split("/")[0]?.trim().toLowerCase();
  if (!base || base === "unknown") return null;
  return PROVIDER_ICON_ALIASES[base] ?? base;
}

/** True when a host-provided UI component (e.g. AgentChat or ProviderIcon) exists at runtime. */
export function hasNativeComponent(component: unknown): boolean {
  return typeof component === "function" || (typeof component === "object" && component !== null);
}

/** True when the host exposes `navigation.openAgent` for navigating to an agent conversation. */
export function canNavigateToAgent(navigation: { openAgent?: unknown } | null | undefined): boolean {
  return typeof navigation?.openAgent === "function";
}

export function ProviderGlyph({
  provider,
  hostId,
  size = 14,
  color,
  fallback,
}: {
  provider: string | null | undefined;
  hostId?: string;
  size?: number;
  color?: string;
  fallback?: ReactNode;
}) {
  const id = normalizeProviderIconId(provider);
  if (id && hasNativeComponent(ProviderIcon)) {
    return <ProviderIcon provider={id} hostId={hostId} size={size} color={color} />;
  }
  if (fallback !== undefined) return <>{fallback}</>;
  return <Icon name="Bot" size={size} color={color} />;
}
