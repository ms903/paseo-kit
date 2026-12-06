import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, View, useColorScheme } from "react-native";

// Geometry and timing follow Paseo's StatusRing. The host exposes React Native's animation driver.
export function RunningRing({ color, size = 14 }: { color?: string; size?: number } = {}) {
  const [phase] = useState(() => new Animated.Value(0));
  const [reduced, setReduced] = useState<boolean | undefined>(undefined);
  const scheme = useColorScheme();
  // Theme accent when provided; otherwise Paseo's StatusRing blue for the active scheme.
  const blue = color ?? (scheme === "dark" ? "#5caaf6" : "#268ae0");
  useEffect(() => {
    let active = true;
    const change = (value: boolean) => { if (active) setReduced(value); };
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", change);
    void AccessibilityInfo.isReduceMotionEnabled().then(change, () => change(false));
    return () => { active = false; listener.remove(); };
  }, []);
  useEffect(() => {
    if (reduced !== false) return;
    const animation = Animated.loop(Animated.timing(phase, { toValue: 1, duration: 900,
      easing: Easing.linear, useNativeDriver: Platform.OS !== "web", isInteraction: false }));
    animation.start();
    return () => { animation.stop(); phase.setValue(0); };
  }, [phase, reduced]);
  const ring = size - 2;
  const circle = { position: "absolute", width: ring, height: ring, borderRadius: ring / 2, borderWidth: 1.5 } as const;
  return <View testID="sessions-running-ring" style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
    <View style={{ ...circle, borderColor: blue, opacity: 0.3 }} />
    <Animated.View style={{ ...circle, borderColor: "transparent", borderTopColor: blue, opacity: 0.9,
      transform: [{ rotate: phase.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }} />
    <View style={{ width: Math.round(size * 0.4), height: Math.round(size * 0.4), borderRadius: size, backgroundColor: blue }} />
  </View>;
}
