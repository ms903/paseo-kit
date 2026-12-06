import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, Text, View, type PressableStateCallbackType, type StyleProp, type ViewStyle } from "react-native";
import { Badge as KitBadge, kit, mix, motion, radius, Segmented as KitSegmented } from "./ui-kit";

// Building blocks shared by the panel, the file panel and the chat cards. Controls are quiet by
// default (no border, a soft background on hover or press) so the media stays the focus; only the
// one primary action of an area is filled. Colors come from the Paseo theme, so every theme works.

/** React Native Web adds `hovered` to the pressable state. */
function isHovered(state: PressableStateCallbackType): boolean {
  return (state as PressableStateCallbackType & { hovered?: boolean }).hovered === true;
}

export function IconButton({
  theme,
  icon,
  label,
  onPress,
  active,
  disabled,
  size = "md",
  primary,
}: {
  theme: PluginTheme;
  icon: string;
  /** Accessible name; also what screen readers announce. */
  label: string;
  onPress(): void;
  active?: boolean;
  disabled?: boolean;
  size?: "sm" | "md" | "lg";
  /** The filled, round main action of a toolbar, such as Play. */
  primary?: boolean;
}) {
  const k = kit(theme);
  const box = size === "lg" ? 44 : size === "sm" ? 32 : 36;
  const glyph = size === "lg" ? 18 : size === "sm" ? 14 : 16;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!active }}
      disabled={disabled}
      onPress={onPress}
      style={(state) => [{
        width: box,
        height: box,
        borderRadius: primary ? box / 2 : radius.md,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: primary
          ? state.pressed ? mix(k.c.accent, k.c.fg, 0.82) : isHovered(state) ? mix(k.c.accent, k.c.fg, 0.9) : k.c.accent
          : state.pressed ? k.c.press : isHovered(state) ? k.c.hover : active ? k.tone("accent").soft : "transparent",
        opacity: disabled ? 0.4 : 1,
        ...(primary && Platform.OS !== "android" ? { shadowColor: k.c.accent, shadowOpacity: 0.35, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } } : null),
      }, motion()]}
    >
      <Icon name={icon} size={glyph} color={primary ? k.c.onAccent : active ? k.tone("accent").fg : k.c.fg} />
    </Pressable>
  );
}

export function Button({
  theme,
  icon,
  label,
  onPress,
  disabled,
  primary,
  active,
  busy,
  compact,
  accessibilityLabel,
}: {
  theme: PluginTheme;
  icon?: string;
  label?: string;
  onPress(): void;
  disabled?: boolean;
  primary?: boolean;
  active?: boolean;
  busy?: boolean;
  compact?: boolean;
  accessibilityLabel?: string;
}) {
  const k = kit(theme);
  const foreground = primary ? k.c.onAccent : active ? k.tone("accent").fg : k.c.fg;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled, selected: !!active, busy: !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={(state) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: compact ? 28 : 32,
        paddingHorizontal: label ? (compact ? 10 : 12) : compact ? 6 : 8,
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: primary ? k.c.accent : active ? k.tone("accent").line : k.c.lineSoft,
        backgroundColor: primary
          ? state.pressed ? mix(k.c.accent, k.c.fg, 0.82) : isHovered(state) ? mix(k.c.accent, k.c.fg, 0.9) : k.c.accent
          : state.pressed ? k.c.press : isHovered(state) ? k.c.hover : active ? k.tone("accent").soft : k.c.raised,
        opacity: disabled ? 0.45 : 1,
      }, motion()]}
    >
      {busy ? (
        <ActivityIndicator size="small" color={foreground} />
      ) : icon ? (
        <Icon name={icon} size={compact ? 14 : 15} color={foreground} />
      ) : null}
      {label ? (
        <Text numberOfLines={1} style={{ color: foreground, fontSize: compact ? 12 : 13, fontWeight: primary ? "600" : "500" }}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** A quiet text toggle for toolbars: speed, quality. */
export function TextToggle({ theme, label, onPress, accessibilityLabel, active }: { theme: PluginTheme; label: string; onPress(): void; accessibilityLabel: string; active?: boolean }) {
  const k = kit(theme);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={(state) => [{
        height: 30,
        minWidth: 30,
        paddingHorizontal: 8,
        borderRadius: radius.md,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: state.pressed ? k.c.press : isHovered(state) ? k.c.hover : active ? k.tone("accent").soft : "transparent",
      }, motion()]}
    >
      <Text style={{ color: active ? k.tone("accent").fg : k.c.fg, fontSize: 12, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{label}</Text>
    </Pressable>
  );
}

/** Visually joins related controls on a soft surface. */
export function Group({ theme, children, style }: { theme: PluginTheme; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const k = kit(theme);
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 2, padding: 3, borderWidth: 1, borderColor: k.c.lineSoft, borderRadius: radius.lg - 1, backgroundColor: k.c.well }, style]}>
      {children}
    </View>
  );
}

/** A pill: a filter, a toggle, or a piece of context with an optional action. */
export function Chip({
  theme,
  label,
  icon,
  active,
  onPress,
  count,
  trailingIcon,
  accessibilityLabel,
  mono,
  dense,
}: {
  theme: PluginTheme;
  label: string;
  icon?: string;
  active?: boolean;
  onPress?: () => void;
  count?: number;
  trailingIcon?: string;
  accessibilityLabel?: string;
  mono?: boolean;
  /** Tighter padding, for a row of filters in a narrow column. */
  dense?: boolean;
}) {
  const k = kit(theme);
  const color = active ? k.tone("accent").fg : k.c.muted;
  const content = (state?: PressableStateCallbackType) => ({
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: dense ? 4 : 5,
    height: 26,
    paddingHorizontal: dense ? 8 : 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: active ? k.tone("accent").line : k.c.lineSoft,
    backgroundColor: active ? k.tone("accent").soft : state && state.pressed ? k.c.press : state && isHovered(state) ? k.c.hover : "transparent",
    maxWidth: "100%" as const,
    minWidth: 0,
  });
  const inner = (
    <>
      {icon ? <Icon name={icon} size={13} color={active ? k.tone("accent").fg : k.c.muted} /> : null}
      <Text numberOfLines={1} style={{ color, fontSize: 12, fontWeight: active ? "600" : "500", flexShrink: 1, fontVariant: mono ? ["tabular-nums"] : undefined }}>
        {label}
      </Text>
      {count !== undefined ? <Text style={{ color: active ? k.tone("accent").fg : k.c.faint, fontSize: 11, fontVariant: ["tabular-nums"] }}>{count}</Text> : null}
      {trailingIcon ? <Icon name={trailingIcon} size={12} color={k.c.muted} /> : null}
    </>
  );
  if (!onPress) return <View style={content()}>{inner}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ selected: !!active }} onPress={onPress} style={(state) => [content(state), motion()]}>
      {inner}
    </Pressable>
  );
}

export function Segmented<Value extends string>({
  theme,
  value,
  options,
  onChange,
}: {
  theme: PluginTheme;
  value: Value;
  options: readonly { value: Value; label: string; icon?: string }[];
  onChange(value: Value): void;
}) {
  return <KitSegmented theme={theme} value={value} options={options} onChange={onChange} size="sm" />;
}

export function Badge({ theme, label, tone = "muted" }: { theme: PluginTheme; label: string; tone?: "muted" | "accent" | "warning" }) {
  return <KitBadge theme={theme} size="xs" label={label} tone={tone === "muted" ? "neutral" : tone} />;
}

/** A key cap for shortcut hints. */
export function Kbd({ theme, children }: { theme: PluginTheme; children: string }) {
  const k = kit(theme);
  return (
    <View style={{ minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: 5, borderWidth: 1, borderBottomWidth: 2, borderColor: k.c.line, backgroundColor: k.c.raised, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: k.c.fg, fontSize: 11, fontWeight: "600" }}>{children}</Text>
    </View>
  );
}

export function ProgressBar({ theme, label, value, tone }: { theme: PluginTheme; label: string; value: number; tone?: "accent" | "danger" | "success" | "warning" }) {
  const k = kit(theme);
  const color = k.tone(tone ?? "accent").solid;
  const progress = Math.max(0, Math.min(1, value)) * 100;
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(progress) }}
      style={{ height: 4, borderRadius: 2, backgroundColor: k.c.track, overflow: "hidden" }}>
      <View style={{ width: `${progress}%`, height: 4, borderRadius: 2, backgroundColor: color }} />
    </View>
  );
}

export function Message({
  theme,
  icon,
  text,
  loading,
  tone,
  children,
  style,
}: {
  theme: PluginTheme;
  icon?: string;
  text: string;
  loading?: boolean;
  tone?: "danger" | "muted";
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const k = kit(theme);
  const color = tone === "danger" ? k.tone("danger").fg : k.c.muted;
  return (
    <View style={[{ alignItems: "center", justifyContent: "center", gap: 10, padding: 24 }, style]}>
      {loading ? <ActivityIndicator color={k.c.muted} /> : icon ? (
        <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center",
          backgroundColor: tone === "danger" ? k.tone("danger").soft : k.c.well, borderWidth: 1, borderColor: tone === "danger" ? k.tone("danger").line : k.c.lineSoft }}>
          <Icon name={icon} size={18} color={color} />
        </View>
      ) : null}
      {text ? <Text style={{ color, fontSize: 13, lineHeight: 19, textAlign: "center", maxWidth: 360 }}>{text}</Text> : null}
      {children}
    </View>
  );
}

/** Removes the browser's focus outline from a text field that draws its own frame (web only). */
export const NO_OUTLINE = (Platform.OS === "web" ? { outlineWidth: 0, outlineStyle: "none" } : {}) as unknown as Record<string, never>;

export function kindIcon(kind: string): string {
  if (kind === "video") return "Film";
  if (kind === "audio") return "AudioLines";
  if (kind === "image") return "Image";
  if (kind === "directory") return "Folder";
  return "File";
}

/** "3 min ago", "yesterday", or a date; short enough for a list row. */
export function timeAgo(iso: string, locale: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.round((then - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(seconds, "second");
  if (abs < 3600) return format.format(Math.round(seconds / 60), "minute");
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), "hour");
  if (abs < 7 * 86_400) return format.format(Math.round(seconds / 86_400), "day");
  return new Date(then).toLocaleDateString(locale);
}
