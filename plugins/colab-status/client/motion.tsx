import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";

const TRANSITION_MS = 560;

function useMotionAllowed() {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let mounted = true;
    let preferenceChanged = false;
    const subscription = AccessibilityInfo?.addEventListener?.("reduceMotionChanged", reduced => {
      preferenceChanged = true;
      if (mounted) setAllowed(!reduced);
    });
    void AccessibilityInfo?.isReduceMotionEnabled?.().then(reduced => {
      if (mounted && !preferenceChanged) setAllowed(!reduced);
    }, () => {});
    return () => {
      mounted = false;
      subscription?.remove();
    };
  }, []);
  return allowed;
}

/** Visual value only. The accessible label uses the exact reading from the daemon. */
export function useKpiReading(value: number | null, { scope, reliable }: { scope: string; reliable: boolean }) {
  const allowed = useMotionAllowed();
  const [display, setDisplay] = useState(() => ({ value, scope, reliable }));
  const shown = useRef(value);
  const last = useRef({ value, scope, reliable });

  useLayoutEffect(() => {
    const previous = last.current;
    last.current = { value, scope, reliable };
    const start = shown.current;
    const show = (next: number | null) => {
      shown.current = next;
      setDisplay({ value: next, scope, reliable });
    };
    if (!allowed || !reliable || !previous.reliable || previous.scope !== scope ||
      start === null || previous.value === null || value === null || previous.value === value ||
      typeof requestAnimationFrame !== "function" || typeof cancelAnimationFrame !== "function") {
      show(value);
      return;
    }

    let startedAt: number | undefined;
    let frame: number;
    const tick = (now: number) => {
      startedAt ??= now;
      const progress = Math.min(1, (now - startedAt) / TRANSITION_MS);
      if (progress >= 1) {
        show(value);
        return;
      }
      const eased = 1 - (1 - progress) ** 3;
      show(start + (value - start) * eased);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [allowed, reliable, scope, value]);

  return allowed && reliable && display.reliable && display.scope === scope ? display.value : value;
}
