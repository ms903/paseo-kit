import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Platform, View, useColorScheme } from "react-native";

// Geometry and timing follow Paseo's StatusRing. The host exposes React Native's animation driver.
export function RunningRing() {
  const [phase] = useState(() => new Animated.Value(0));
  const [reduced, setReduced] = useState<boolean | undefined>(undefined);
  const blue = useColorScheme() === "dark" ? "#5caaf6" : "#268ae0";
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
  const circle = { position: "absolute", width: 12, height: 12, borderRadius: 6, borderWidth: 1.5 } as const;
  return <View testID="sessions-running-ring" style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
    <View style={{ ...circle, borderColor: blue, opacity: 0.3 }} />
    <Animated.View style={{ ...circle, borderColor: "transparent", borderTopColor: blue, opacity: 0.9,
      transform: [{ rotate: phase.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }} />
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: blue }} />
  </View>;
}
