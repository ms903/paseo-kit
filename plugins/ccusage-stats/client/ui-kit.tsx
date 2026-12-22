// Paseo Kit design system — "Quiet Instrument".
// Every plugin ships its own copy of this file so each package stays self-contained.
// Colors are always derived from the host PluginTheme; no fixed palette is assumed.
// Keep in sync with `.paseo-runs/20261206-opus-ui-redesign/design-system.md`.
import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView as HostScrollView } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import {
  ActivityIndicator, Dimensions, Platform, Pressable, ScrollView as NativeScrollView, Text, useWindowDimensions, View,
  type LayoutChangeEvent, type PressableStateCallbackType, type StyleProp, type TextStyle, type ViewStyle,
} from "react-native";

/* ───────────────────────────── color math ───────────────────────────── */

type Rgba = readonly [number, number, number, number];

function clampByte(n: number) { return Math.max(0, Math.min(255, Math.round(n))); }

/** Parses #rgb, #rgba, #rrggbb, #rrggbbaa, rgb() and rgba(). Unknown input yields null. */
export function parseColor(input: unknown): Rgba | null {
  if (typeof input !== "string") return null;
  const value = input.trim();
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = hex.split("").map(ch => ch + ch).join("");
    if ((hex.length !== 6 && hex.length !== 8) || /[^0-9a-f]/i.test(hex)) return null;
    const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), hex.length === 8 ? n(6) / 255 : 1];
  }
  const match = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (!match) return null;
  const [r = NaN, g = NaN, b = NaN, a = 1] = (match[1] ?? "").split(/[\s,/]+/).filter(Boolean).map(Number);
  if (![r, g, b].every(Number.isFinite)) return null;
  return [r, g, b, Number.isFinite(a) ? a : 1];
}

function format([r, g, b, a]: Rgba) {
  const alphaValue = Math.max(0, Math.min(1, a));
  return alphaValue >= 0.999
    ? `rgb(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)})`
    : `rgba(${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}, ${Math.round(alphaValue * 1000) / 1000})`;
}

/** Blends `amount` (0–1) of `color` over `base`. Falls back gracefully on unparsable colors. */
export function mix(color: string | undefined, base: string | undefined, amount: number): string {
  const a = parseColor(color);
  const b = parseColor(base);
  if (!a) return base ?? color ?? "transparent";
  if (!b) return alpha(color, amount);
  const t = Math.max(0, Math.min(1, amount));
  return format([a[0] * t + b[0] * (1 - t), a[1] * t + b[1] * (1 - t), a[2] * t + b[2] * (1 - t), a[3] * t + b[3] * (1 - t)]);
}

/** Same color at a new opacity (multiplied with its own alpha). */
export function alpha(color: string | undefined, opacity: number): string {
  const c = parseColor(color);
  if (!c) return color ?? "transparent";
  return format([c[0], c[1], c[2], c[3] * opacity]);
}

/** WCAG relative luminance, 0 (black) – 1 (white). */
export function luminance(color: string | undefined): number {
  const c = parseColor(color);
  if (!c) return 1;
  const channel = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
}

function toHsl([r, g, b]: Rgba): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return format([l * 255, l * 255, l * 255, 1]);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return format([ch(hue + 1 / 3) * 255, ch(hue) * 255, ch(hue - 1 / 3) * 255, 1]);
}

/* ───────────────────────────── tokens ───────────────────────────── */

export const space = { xxs: 2, xs: 4, sm: 6, md: 8, lg: 12, xl: 16, xxl: 20, x3: 24, x4: 32 } as const;
export const radius = { xs: 4, sm: 6, md: 8, lg: 12, xl: 16, pill: 999 } as const;

/** Type scale. Each step carries its own line height so rows keep a steady rhythm. */
export const font = {
  micro: { fontSize: 10, lineHeight: 14, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
  caption: { fontSize: 11, lineHeight: 15 },
  small: { fontSize: 12, lineHeight: 17 },
  body: { fontSize: 13, lineHeight: 19 },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  title: { fontSize: 15, lineHeight: 21, fontWeight: "600", letterSpacing: -0.1 },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: "600", letterSpacing: -0.3 },
  display: { fontSize: 26, lineHeight: 31, fontWeight: "600", letterSpacing: -0.7 },
} as const satisfies Record<string, TextStyle>;

export const tabular: TextStyle = { fontVariant: ["tabular-nums"] };

/** Unified footer status-item geometry shared by every plugin in the sidebar footer. */
export const FOOTER = { height: 30, padX: 8, padY: 4, radius: 8, icon: 14, iconSlot: 16, gap: 8, font: 12, meter: 4 } as const;

/** Unified outer breathing geometry for Paseo 0.21+ raw bounded popovers and bottom sheets. */
export const POPOVER = {
  pad: 16,
  compactPad: 16,
  width: 368,
  minWidth: 300,
  maxWidth: 408,
  maxHeight: 440,
  compactFallbackMaxHeight: 440,
  minSheetMaxHeight: 180,
  sheetRatio: 0.8,
  sheetChromeReserve: 144,
  gap: 12,
} as const;

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface ToneColors { fg: string; soft: string; line: string; solid: string; on: string }

export interface Kit {
  dark: boolean;
  c: {
    bg: string; raised: string; overlay: string; well: string; inset: string;
    fg: string; muted: string; faint: string;
    line: string; lineSoft: string; hover: string; press: string; track: string;
    accent: string; onAccent: string; focus: string;
  };
  tone(tone: Tone): ToneColors;
  /** Categorical chart colors derived from the accent hue, tuned for the active theme. */
  series(index: number): string;
}

const cache = new WeakMap<object, Kit>();

function build(theme: PluginTheme): Kit {
  const colors = (theme?.colors ?? {}) as Partial<PluginTheme["colors"]>;
  const bg = colors.surface0 ?? "transparent";
  const raised = colors.surface1 ?? bg;
  const fg = colors.foreground ?? "rgb(128, 128, 128)";
  const muted = colors.foregroundMuted ?? fg;
  const bgLum = luminance(bg);
  const raisedLum = luminance(raised);
  const dark = bgLum < 0.4;
  const accent = colors.accent ?? fg;
  const toneBase: Record<Tone, string> = {
    neutral: muted,
    accent,
    success: colors.statusSuccess ?? accent,
    warning: colors.statusWarning ?? accent,
    danger: colors.statusDanger ?? accent,
  };
  const tones = {} as Record<Tone, ToneColors>;
  for (const key of Object.keys(toneBase) as Tone[]) {
    const solid = toneBase[key];
    tones[key] = {
      solid,
      fg: key === "neutral" ? muted : mix(solid, fg, dark ? 0.86 : 0.8),
      soft: mix(solid, raised, key === "neutral" ? (dark ? 0.12 : 0.08) : dark ? 0.16 : 0.1),
      line: mix(solid, raised, dark ? 0.34 : 0.26),
      on: luminance(solid) > 0.5 ? "rgb(18, 18, 20)" : "rgb(255, 255, 255)",
    };
  }
  const accentHsl = parseColor(accent);
  const [hue, sat] = accentHsl ? toHsl(accentHsl) : [215, 0.6];
  const seriesCache: string[] = [];
  const well = dark && raisedLum > bgLum + 0.002
    ? mix(bg, raised, 0.55)
    : mix(fg, bg, dark ? 0.038 : 0.03);
  const inset = mix(fg, raised, dark ? 0.052 : 0.036);
  const kit: Kit = {
    dark,
    c: {
      bg, raised, overlay: colors.surface2 ?? raised,
      well, inset,
      fg, muted, faint: mix(muted, raised, 0.62),
      line: colors.border ?? mix(fg, raised, 0.14),
      lineSoft: mix(colors.border ?? fg, raised, colors.border ? 0.6 : 0.08),
      hover: mix(fg, raised, dark ? 0.07 : 0.05),
      press: mix(fg, raised, dark ? 0.12 : 0.09),
      track: mix(fg, raised, dark ? 0.12 : 0.08),
      accent, onAccent: colors.accentForeground ?? tones.accent.on,
      focus: alpha(accent, 0.45),
    },
    tone: key => tones[key] ?? tones.neutral,
    series(index) {
      const i = Math.max(0, Math.floor(index));
      const hit = seriesCache[i];
      if (hit) return hit;
      // Golden-angle hue walk from the accent keeps neighbours distinct in both themes.
      const s = Math.max(0.45, Math.min(0.72, sat || 0.6));
      const l = dark ? 0.64 - (i % 3) * 0.04 : 0.5 - (i % 3) * 0.04;
      const made = i === 0 && accentHsl ? accent : fromHsl(hue + i * 137.508, s, l);
      seriesCache[i] = made;
      return made;
    },
  };
  return kit;
}

/** Derived design tokens for a theme. Cached per theme colors object; safe to call every render. */
export function kit(theme: PluginTheme): Kit {
  const key = (theme?.colors ?? theme) as object | undefined;
  if (!key || typeof key !== "object") return build(theme);
  const hit = cache.get(key);
  if (hit) return hit;
  const made = build(theme);
  cache.set(key, made);
  return made;
}

export function mono(): TextStyle {
  const os = Platform?.OS;
  return { fontFamily: os === "ios" ? "Menlo" : os === "android" ? "monospace" : "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" };
}

/** Web-only easing for hover/press feedback. Native ignores it. */
export function motion(): ViewStyle {
  return (Platform?.OS === "web" ? { transitionProperty: "background-color, border-color, opacity, transform", transitionDuration: "140ms" } : {}) as ViewStyle;
}

export type PressState = PressableStateCallbackType & { hovered?: boolean };

/* ───────────────────────────── primitives ───────────────────────────── */

export function Card({ theme, children, style, tone, variant = "raised", padding = space.lg, testID }: {
  theme: PluginTheme; children?: ReactNode; style?: StyleProp<ViewStyle>; tone?: Tone;
  variant?: "raised" | "well" | "inset" | "outline"; padding?: number; testID?: string;
}) {
  const k = kit(theme);
  const toned = tone ? k.tone(tone) : null;
  const borderless = variant === "inset" || (!toned && variant === "well");
  return <View testID={testID} style={[{
    borderRadius: radius.lg, padding, gap: space.md, borderWidth: borderless ? 0 : 1,
    borderColor: borderless ? "transparent" : toned ? toned.line : k.c.lineSoft,
    backgroundColor: toned ? toned.soft : variant === "inset" ? k.c.inset : variant === "well" ? k.c.well : variant === "outline" ? "transparent" : k.c.raised,
  }, style]}>{children}</View>;
}

function readWindowDimensionsHeight(): number | null {
  if (typeof Dimensions?.get !== "function") return null;
  try {
    const height = Dimensions.get("window")?.height;
    return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : null;
  } catch {
    return null;
  }
}

const useSafeWindowHeight: () => number | null =
  typeof useWindowDimensions === "function"
    ? () => {
        const height = useWindowDimensions()?.height;
        return typeof height === "number" && Number.isFinite(height) && height > 0
          ? height
          : readWindowDimensionsHeight();
      }
    : readWindowDimensionsHeight;

/**
 * Computes a bounded vertical viewport height for PopoverShell.
 * Desktop wide popovers match Paseo's 440px canvas cap; compact/native sheets reserve room
 * inside the host's 80% bottom sheet for its drag handle, native header bar, and bottom safe area.
 */
export function resolvePopoverMaxHeight({
  compact = false,
  platform = Platform?.OS,
  windowHeight,
  maxHeight,
}: {
  compact?: boolean;
  platform?: string;
  windowHeight?: number | null;
  maxHeight?: number;
}): number {
  if (typeof maxHeight === "number" && Number.isFinite(maxHeight) && maxHeight > 0) {
    return maxHeight;
  }
  const isNative = platform === "ios" || platform === "android";
  const height = typeof windowHeight === "number" && Number.isFinite(windowHeight) && windowHeight > 0
    ? windowHeight
    : null;
  const computeSheet = (h: number | null): number => {
    if (h === null) return POPOVER.compactFallbackMaxHeight;
    const sheetHeight = Math.floor(h * POPOVER.sheetRatio);
    const chromeReserve = Math.min(POPOVER.sheetChromeReserve, Math.round(h * 0.25));
    const safeFloor = Math.min(POPOVER.minSheetMaxHeight, Math.max(1, sheetHeight - 40));
    return Math.max(1, safeFloor, sheetHeight - chromeReserve);
  };
  if (compact) return computeSheet(height);
  if (isNative) return Math.min(POPOVER.maxHeight, computeSheet(height));
  return POPOVER.maxHeight;
}

/**
 * Shared frame for Paseo 0.21+ popovers and mobile bottom sheets.
 * Supplies generous outer inset, safe width bounds inside Paseo's 280–420px canvas,
 * bounded viewport height for desktop popovers and mobile dynamic-sizing sheets,
 * sheet-aware ScrollView wrapping, and transparent root background so host chrome stays intact.
 */
export function PopoverShell({
  theme, compact = false, width = POPOVER.width, minWidth = POPOVER.minWidth, maxWidth = POPOVER.maxWidth,
  maxHeight, padding, gap = POPOVER.gap, header, footer, scrollable = true, style, contentStyle, testID, children,
}: {
  theme: PluginTheme; compact?: boolean; width?: number; minWidth?: number; maxWidth?: number; maxHeight?: number;
  padding?: number; gap?: number; header?: ReactNode; footer?: ReactNode; scrollable?: boolean;
  style?: StyleProp<ViewStyle>; contentStyle?: StyleProp<ViewStyle>; testID?: string; children?: ReactNode;
}) {
  const k = kit(theme);
  const windowHeight = useSafeWindowHeight();
  const resolvedMaxHeight = resolvePopoverMaxHeight({ compact, windowHeight, maxHeight });
  const pad = padding ?? (compact ? POPOVER.compactPad : POPOVER.pad);
  const Scroll = HostScrollView ?? NativeScrollView;
  const boxStyle: ViewStyle = {
    width: compact ? "100%" : width,
    minWidth: compact ? 260 : minWidth,
    maxWidth: compact ? "100%" : maxWidth,
    maxHeight: resolvedMaxHeight,
    flexShrink: 1,
    minHeight: 0,
  };
  if (!header && !footer) {
    if (!scrollable || !Scroll) {
      return <View testID={testID} style={[boxStyle, { padding: pad, gap }, style, contentStyle]}>{children}</View>;
    }
    return <Scroll testID={testID} keyboardShouldPersistTaps="handled" nestedScrollEnabled
      style={[boxStyle, { flexGrow: 0, flexBasis: "auto" }, style]}
      contentContainerStyle={[{ padding: pad, gap }, contentStyle]}>
      {children}
    </Scroll>;
  }
  return <View testID={testID} style={[boxStyle, { overflow: "hidden" }, style]}>
    {header ? <View style={{ flexShrink: 0, paddingHorizontal: pad, paddingTop: pad, paddingBottom: space.md }}>{header}</View> : null}
    {scrollable && Scroll ? (
      <Scroll keyboardShouldPersistTaps="handled" nestedScrollEnabled
        style={{ flexGrow: 0, flexShrink: 1, flexBasis: "auto", minHeight: 0 }}
        contentContainerStyle={[{
          paddingHorizontal: pad,
          paddingTop: header ? space.xxs : pad,
          paddingBottom: footer ? space.md : pad,
          gap,
        }, contentStyle]}>
        {children}
      </Scroll>
    ) : (
      <View style={[{
        flexShrink: 1,
        minHeight: 0,
        paddingHorizontal: pad,
        paddingTop: header ? space.xxs : pad,
        paddingBottom: footer ? space.md : pad,
        gap,
      }, contentStyle]}>
        {children}
      </View>
    )}
    {footer ? <View style={{ flexShrink: 0, paddingHorizontal: pad, paddingTop: space.sm, paddingBottom: pad, borderTopWidth: 1, borderTopColor: k.c.lineSoft }}>{footer}</View> : null}
  </View>;
}

/** Subtle rectangular host provenance tag for multi-host aggregated rows and headers. */
export function HostBadge({ theme, label, status = "ready", icon = "Server", size = "xs", testID, accessibilityLabel }: {
  theme: PluginTheme; label: string; status?: "ready" | "offline" | "unready";
  icon?: string | null; size?: "xs" | "sm"; testID?: string; accessibilityLabel?: string;
}) {
  const k = kit(theme);
  const warn = status === "unready";
  const muted = status === "offline";
  const t = k.tone(warn ? "warning" : "neutral");
  const fg = warn ? t.fg : muted ? k.c.faint : k.c.muted;
  const h = size === "xs" ? 18 : 21;
  return <View testID={testID} accessibilityLabel={accessibilityLabel ?? label} style={{
    flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 4, minHeight: h,
    paddingHorizontal: size === "xs" ? 6 : 8, borderRadius: radius.sm,
    borderWidth: warn ? 1 : 0, borderColor: warn ? t.line : "transparent",
    backgroundColor: warn ? t.soft : k.c.inset,
  }}>
    {icon ? <Icon name={icon} size={size === "xs" ? 10 : 11} color={fg} /> : null}
    <Text numberOfLines={1} style={[font.caption, { fontSize: size === "xs" ? 10.5 : 11, lineHeight: size === "xs" ? 14 : 15, fontWeight: "600", color: fg, flexShrink: 1 }]}>
      {label}
    </Text>
  </View>;
}

export function Eyebrow({ theme, children, style }: { theme: PluginTheme; children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text numberOfLines={1} style={[font.micro, { color: kit(theme).c.muted }, style]}>{children}</Text>;
}

export function SectionTitle({ theme, title, meta, trailing, icon }: {
  theme: PluginTheme; title: string; meta?: string | null; trailing?: ReactNode; icon?: string;
}) {
  const k = kit(theme);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, minHeight: 24 }}>
    {icon ? <Icon name={icon} size={14} color={k.c.muted} /> : null}
    <Text accessibilityRole="header" numberOfLines={1} style={[font.label, { color: k.c.fg, flexShrink: 1 }]}>{title}</Text>
    {meta ? <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.muted, flexShrink: 1 }]}>{meta}</Text> : null}
    <View style={{ flex: 1 }} />
    {trailing}
  </View>;
}

export function Dot({ theme, tone = "neutral", size = 6, color, ring }: {
  theme: PluginTheme; tone?: Tone; size?: number; color?: string; ring?: boolean;
}) {
  const k = kit(theme);
  const solid = color ?? k.tone(tone).solid;
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: solid,
    ...(ring ? { borderWidth: 2, borderColor: alpha(solid, 0.25), width: size + 4, height: size + 4, borderRadius: (size + 4) / 2 } : null) }} />;
}

export function Badge({ theme, label, tone = "neutral", icon, dot, variant = "soft", size = "sm", testID, accessibilityLabel }: {
  theme: PluginTheme; label: string; tone?: Tone; icon?: string; dot?: boolean;
  variant?: "soft" | "outline" | "solid"; size?: "xs" | "sm" | "md"; testID?: string; accessibilityLabel?: string;
}) {
  const k = kit(theme);
  const t = k.tone(tone);
  const h = size === "xs" ? 16 : size === "sm" ? 20 : 24;
  const fg = variant === "solid" ? t.on : tone === "neutral" ? k.c.fg : t.fg;
  return <View testID={testID} accessibilityLabel={accessibilityLabel} style={{
    flexDirection: "row", alignItems: "center", flexShrink: 1, gap: 4, minHeight: h,
    paddingHorizontal: size === "xs" ? 5 : 7, borderRadius: radius.pill, borderWidth: 1,
    borderColor: variant === "solid" ? t.solid : variant === "outline" ? t.line : "transparent",
    backgroundColor: variant === "solid" ? t.solid : variant === "outline" ? "transparent" : t.soft,
  }}>
    {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: variant === "solid" ? t.on : t.solid }} /> : null}
    {icon ? <Icon name={icon} size={size === "md" ? 13 : 11} color={fg} /> : null}
    <Text numberOfLines={1} style={[size === "md" ? font.small : font.caption, tabular, { flexShrink: 1, fontWeight: "500", color: fg }]}>{label}</Text>
  </View>;
}

/** Linear meter. `value` is 0–1; null renders an empty track. */
export function Meter({ theme, value, tone = "accent", color, height = 4, style, accessibilityLabel }: {
  theme: PluginTheme; value: number | null | undefined; tone?: Tone; color?: string; height?: number;
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string;
}) {
  const k = kit(theme);
  const fraction = value === null || value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.min(1, value));
  return <View accessible={!!accessibilityLabel} accessibilityRole={accessibilityLabel ? "progressbar" : undefined}
    accessibilityLabel={accessibilityLabel}
    style={[{ height, borderRadius: height / 2, backgroundColor: k.c.track, overflow: "hidden" }, style]}>
    {fraction > 0 ? <View style={{ height, width: `${fraction * 100}%`, minWidth: height, borderRadius: height / 2,
      backgroundColor: color ?? k.tone(tone).solid }} /> : null}
  </View>;
}

export interface SegmentOption<V extends string> { value: V; label: string; icon?: string; count?: number | string }

export function Segmented<V extends string>({ theme, options, value, onChange, accessibilityLabel, stretch, size = "md" }: {
  theme: PluginTheme; options: readonly SegmentOption<V>[]; value: V; onChange(value: V): void;
  accessibilityLabel?: string; stretch?: boolean; size?: "sm" | "md";
}) {
  const k = kit(theme);
  const h = size === "sm" ? 26 : 30;
  return <View accessibilityRole="tablist" accessibilityLabel={accessibilityLabel} style={{
    flexDirection: "row", alignSelf: stretch ? "stretch" : "flex-start", padding: 2, gap: 2,
    borderRadius: radius.md + 1, backgroundColor: k.c.well, borderWidth: 1, borderColor: k.c.lineSoft,
  }}>
    {options.map(option => {
      const selected = option.value === value;
      return <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected }}
        accessibilityLabel={option.label} onPress={() => onChange(option.value)}
        style={({ hovered, pressed }: PressState) => [{
          flexGrow: stretch ? 1 : 0, flexBasis: stretch ? 0 : "auto", minHeight: h, paddingHorizontal: size === "sm" ? 8 : 11,
          flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, borderRadius: radius.sm + 1,
          backgroundColor: selected ? k.c.raised : pressed ? k.c.press : hovered ? k.c.hover : "transparent",
          borderWidth: 1, borderColor: selected ? k.c.lineSoft : "transparent",
          ...(selected && Platform?.OS !== "android" ? { shadowColor: "#000", shadowOpacity: k.dark ? 0.3 : 0.06, shadowRadius: 2, shadowOffset: { width: 0, height: 1 } } : null),
        }, motion()]}>
        {option.icon ? <Icon name={option.icon} size={13} color={selected ? k.c.fg : k.c.muted} /> : null}
        <Text numberOfLines={1} style={[size === "sm" ? font.caption : font.small, { fontWeight: selected ? "600" : "500", color: selected ? k.c.fg : k.c.muted }]}>
          {option.label}
        </Text>
        {option.count !== undefined ? <Text style={[font.caption, tabular, { color: selected ? k.c.muted : k.c.faint }]}>{option.count}</Text> : null}
      </Pressable>;
    })}
  </View>;
}

export function IconButton({ theme, icon, label, onPress, disabled, busy, tone, size = 30, variant = "ghost", testID, selected }: {
  theme: PluginTheme; icon: string; label: string; onPress(): void; disabled?: boolean; busy?: boolean;
  tone?: Tone; size?: number; variant?: "ghost" | "soft" | "outline"; testID?: string; selected?: boolean;
}) {
  const k = kit(theme);
  const color = tone ? k.tone(tone).fg : selected ? k.c.accent : k.c.muted;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy, selected }} disabled={disabled || busy} onPress={onPress}
    style={({ hovered, pressed }: PressState) => [{
      width: size, height: size, borderRadius: radius.md, alignItems: "center", justifyContent: "center",
      opacity: disabled ? 0.4 : 1, borderWidth: 1,
      borderColor: variant === "outline" ? k.c.lineSoft : "transparent",
      backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : selected ? k.tone("accent").soft : variant === "soft" ? k.c.inset : "transparent",
    }, motion()]}>
    {busy ? <ActivityIndicator size="small" color={k.c.muted} /> : <Icon name={icon} size={Math.round(size * 0.5)} color={color} />}
  </Pressable>;
}

export function Button({ theme, label, icon, onPress, variant = "secondary", disabled, busy, size = "md", testID, accessibilityLabel, trailingIcon, stretch }: {
  theme: PluginTheme; label: string; icon?: string; onPress(): void; variant?: "primary" | "secondary" | "ghost" | "danger";
  disabled?: boolean; busy?: boolean; size?: "sm" | "md"; testID?: string; accessibilityLabel?: string; trailingIcon?: string; stretch?: boolean;
}) {
  const k = kit(theme);
  const primary = variant === "primary";
  const danger = variant === "danger";
  const fg = primary ? k.c.onAccent : danger ? k.tone("danger").fg : variant === "ghost" ? k.c.accent : k.c.fg;
  const base = primary ? k.c.accent : danger ? k.tone("danger").soft : variant === "ghost" ? "transparent" : k.c.raised;
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{ disabled: !!disabled || !!busy, busy: !!busy }} disabled={disabled || busy} onPress={onPress}
    style={({ hovered, pressed }: PressState) => [{
      minHeight: size === "sm" ? 28 : 34, paddingHorizontal: size === "sm" ? 10 : 13, borderRadius: radius.md,
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, alignSelf: stretch ? "stretch" : undefined,
      flexGrow: stretch ? 1 : undefined,
      opacity: disabled ? 0.45 : 1, borderWidth: 1,
      borderColor: primary ? k.c.accent : danger ? k.tone("danger").line : variant === "ghost" ? "transparent" : k.c.line,
      backgroundColor: pressed
        ? (primary ? mix(k.c.accent, k.c.fg, 0.82) : k.c.press)
        : hovered ? (primary ? mix(k.c.accent, k.c.fg, 0.9) : danger ? mix(k.tone("danger").solid, k.c.raised, 0.2) : k.c.hover) : base,
    }, motion()]}>
    {busy ? <ActivityIndicator size="small" color={fg} /> : icon ? <Icon name={icon} size={14} color={fg} /> : null}
    <Text numberOfLines={1} style={[size === "sm" ? font.small : font.body, { fontWeight: "600", color: fg }]}>{label}</Text>
    {trailingIcon ? <Icon name={trailingIcon} size={14} color={fg} /> : null}
  </Pressable>;
}

/** KPI block: eyebrow label, large tabular figure, optional unit, hint and footer slot. */
export function Stat({ theme, label, value, unit, hint, tone, size = "md", children, valueTestID, valueLabel, style, icon }: {
  theme: PluginTheme; label: string; value: string; unit?: string; hint?: string | null; tone?: Tone;
  size?: "sm" | "md" | "lg"; children?: ReactNode; valueTestID?: string; valueLabel?: string; style?: StyleProp<ViewStyle>; icon?: string;
}) {
  const k = kit(theme);
  const figure = size === "lg" ? font.display : size === "md" ? { ...font.heading, fontSize: 22, lineHeight: 27, letterSpacing: -0.6 } : font.title;
  return <View style={[{ gap: 3, minWidth: 0 }, style]}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      {icon ? <Icon name={icon} size={12} color={k.c.muted} /> : null}
      <Eyebrow theme={theme}>{label}</Eyebrow>
    </View>
    <Text testID={valueTestID} accessibilityLabel={valueLabel} numberOfLines={1}
      style={[figure, tabular, { color: tone && tone !== "neutral" ? k.tone(tone).fg : k.c.fg }]}>
      {value}{unit ? <Text style={[font.small, { letterSpacing: 0, fontWeight: "500", color: k.c.muted }]}> {unit}</Text> : null}
    </Text>
    {hint ? <Text numberOfLines={2} style={[font.caption, tabular, { color: k.c.muted }]}>{hint}</Text> : null}
    {children}
  </View>;
}

export function EmptyState({ theme, icon = "Inbox", title, body, action, compact }: {
  theme: PluginTheme; icon?: string; title: string; body?: string | null; action?: ReactNode; compact?: boolean;
}) {
  const k = kit(theme);
  return <View style={{ alignItems: "center", justifyContent: "center", gap: space.sm, paddingVertical: compact ? space.xl : space.x4, paddingHorizontal: space.xl }}>
    <View style={{ width: compact ? 32 : 40, height: compact ? 32 : 40, borderRadius: radius.lg, alignItems: "center", justifyContent: "center",
      backgroundColor: k.c.inset, borderWidth: 1, borderColor: k.c.lineSoft }}>
      <Icon name={icon} size={compact ? 16 : 18} color={k.c.muted} />
    </View>
    <Text style={[font.label, { color: k.c.fg, textAlign: "center" }]}>{title}</Text>
    {body ? <Text style={[font.small, { color: k.c.muted, textAlign: "center", maxWidth: 320 }]}>{body}</Text> : null}
    {action ? <View style={{ marginTop: space.xs }}>{action}</View> : null}
  </View>;
}

/** Inline callout for warnings, errors and hints. */
export function Notice({ theme, tone = "neutral", icon, title, body, action, testID }: {
  theme: PluginTheme; tone?: Tone; icon?: string; title?: string | null; body?: string | null; action?: ReactNode; testID?: string;
}) {
  const k = kit(theme);
  const t = k.tone(tone);
  const glyph = icon ?? (tone === "danger" ? "CircleAlert" : tone === "warning" ? "TriangleAlert" : tone === "success" ? "CircleCheck" : "Info");
  return <View testID={testID} accessibilityLiveRegion="polite" style={{
    flexDirection: "row", alignItems: "flex-start", gap: space.md, padding: space.md + 2, borderRadius: radius.md,
    backgroundColor: t.soft, borderWidth: 1, borderColor: t.line,
  }}>
    <View style={{ paddingTop: 2 }}><Icon name={glyph} size={14} color={tone === "neutral" ? k.c.muted : t.fg} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      {title ? <Text style={[font.small, { fontWeight: "600", color: tone === "neutral" ? k.c.fg : t.fg }]}>{title}</Text> : null}
      {body ? <Text style={[font.small, { color: tone === "neutral" ? k.c.muted : k.c.fg }]}>{body}</Text> : null}
    </View>
    {action}
  </View>;
}

export function Skeleton({ theme, width = "100%", height = 12, round }: {
  theme: PluginTheme; width?: number | `${number}%`; height?: number; round?: boolean;
}) {
  return <View style={{ width, height, borderRadius: round ? height / 2 : radius.sm, backgroundColor: kit(theme).c.track }} />;
}

export function Divider({ theme, inset = 0, vertical }: { theme: PluginTheme; inset?: number; vertical?: boolean }) {
  const k = kit(theme);
  return vertical
    ? <View style={{ width: 1, alignSelf: "stretch", marginVertical: inset, backgroundColor: k.c.lineSoft }} />
    : <View style={{ height: 1, marginHorizontal: inset, backgroundColor: k.c.lineSoft }} />;
}

export function KeyValue({ theme, label, value, mono: monospace, tone }: {
  theme: PluginTheme; label: string; value: ReactNode; mono?: boolean; tone?: Tone;
}) {
  const k = kit(theme);
  return <View style={{ flexDirection: "row", alignItems: "baseline", gap: space.md, minHeight: 22 }}>
    <Text numberOfLines={1} style={[font.small, { color: k.c.muted, flexShrink: 0 }]}>{label}</Text>
    <View style={{ flex: 1, minWidth: space.md, height: 1, alignSelf: "center", backgroundColor: k.c.lineSoft, opacity: 0.6 }} />
    {typeof value === "string" || typeof value === "number"
      ? <Text numberOfLines={1} style={[font.small, tabular, monospace ? mono() : null, { color: tone ? k.tone(tone).fg : k.c.fg, fontWeight: "500", flexShrink: 1 }]}>{value}</Text>
      : value}
  </View>;
}

/** Icon tile used as a leading glyph on cards and headers. */
export function IconTile({ theme, icon, tone = "neutral", size = 32 }: { theme: PluginTheme; icon: string; tone?: Tone; size?: number }) {
  const k = kit(theme);
  const t = k.tone(tone);
  return <View style={{ width: size, height: size, borderRadius: Math.round(size * 0.3), alignItems: "center", justifyContent: "center",
    backgroundColor: tone === "neutral" ? k.c.inset : t.soft, borderWidth: 1, borderColor: tone === "neutral" ? k.c.lineSoft : t.line }}>
    <Icon name={icon} size={Math.round(size * 0.5)} color={tone === "neutral" ? k.c.muted : t.fg} />
  </View>;
}

/** Shared sidebar-footer trigger. Every plugin's footer item renders inside this frame. */
export function FooterItem({ theme, icon, iconColor, onPress, accessibilityLabel, testID, children, onLayout }: {
  theme: PluginTheme; icon?: string; iconColor?: string; onPress(): void; accessibilityLabel?: string;
  testID?: string; children?: ReactNode; onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const k = kit(theme);
  return <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
    style={({ hovered, pressed }: PressState) => [{
      width: "100%", minHeight: FOOTER.height, paddingVertical: FOOTER.padY, paddingHorizontal: FOOTER.padX,
      borderRadius: FOOTER.radius, flexDirection: "row", alignItems: "center", gap: FOOTER.gap, overflow: "hidden",
      backgroundColor: pressed ? k.c.press : hovered ? k.c.hover : "transparent",
    }, motion()]}>
    {icon ? <View style={{ width: FOOTER.iconSlot, alignItems: "center" }}><Icon name={icon} size={FOOTER.icon} color={iconColor ?? k.c.muted} /></View> : null}
    <View onLayout={onLayout} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: FOOTER.gap, overflow: "hidden" }}>
      {children}
    </View>
  </Pressable>;
}

/** Header used at the top of every popover and panel. */
export function PanelHeader({ theme, icon, tone = "accent", title, subtitle, trailing }: {
  theme: PluginTheme; icon?: string; tone?: Tone; title: string; subtitle?: string | null; trailing?: ReactNode;
}) {
  const k = kit(theme);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: space.md + 2, minHeight: 34 }}>
    {icon ? <IconTile theme={theme} icon={icon} tone={tone} size={30} /> : null}
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text accessibilityRole="header" numberOfLines={1} style={[font.title, { color: k.c.fg }]}>{title}</Text>
      {subtitle ? <Text numberOfLines={1} style={[font.caption, tabular, { color: k.c.muted }]}>{subtitle}</Text> : null}
    </View>
    {trailing}
  </View>;
}
