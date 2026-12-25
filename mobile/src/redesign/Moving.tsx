/** Moving numbers (#1546): when a cover comes in or goes up while its page is open, the figure rolls to the new amount and
 * its row glows for a moment. Opening a page, a lower amount and a withdrawn cover move nothing. With "reduce motion" on,
 * nothing moves at all. */
import React, { useEffect, useState } from "react";
import { Animated, Platform, StyleSheet, Text, type StyleProp, type TextStyle } from "react-native";

import { rand } from "./format";
import { C } from "./tokens";
import { useReduceMotion } from "./useReduceMotion";

const ROLL_MS = 900;
const GLOW_MS = 2200;
/** An amount: undefined while it isn't known yet, null when there is no cover. */
export type Amount = number | null | undefined;

/** Counts the rises of an amount. `arrived`: the row itself is new on an open page, so its first amount counts too.
 *  `filling`: the page is still reading, so the amount shows at once but what the reading adds isn't a rise. */
export function useRise(amount: Amount, arrived = false, filling = false) {
  const [seen, setSeen] = useState({ amount, filling, from: 0, rises: arrived && amount != null ? 1 : 0, up: arrived && amount != null });
  if (seen.amount === amount && seen.filling === filling) return seen;
  const before = seen.amount ?? 0;
  const up = !seen.filling && seen.amount !== undefined && amount != null && amount > before;
  const next = { amount, filling, from: up ? before : 0, rises: seen.rises + (up ? 1 : 0), up };
  setSeen(next);
  return next;
}

export function RollingRand({ amount, arrived, filling, style, testID }: {
  amount: Amount; arrived?: boolean; filling?: boolean; style?: StyleProp<TextStyle>; testID?: string;
}) {
  const reduce = useReduceMotion();
  const { from, rises, up } = useRise(amount, arrived, filling);
  const [step, setStep] = useState({ rise: 0, part: 1 });
  const moving = up && !reduce && amount != null;
  useEffect(() => {
    if (!moving) return;
    let frame = 0;
    let start: number | undefined;
    const tick = (now: number) => {
      start ??= now;
      const t = Math.min(1, (now - start) / ROLL_MS);
      setStep({ rise: rises, part: 1 - (1 - t) ** 3 });
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [moving, rises]);
  const part = step.rise === rises ? step.part : 0;
  const shown = moving ? Math.round(from + (amount - from) * part) : amount;
  // Screen readers hear the amount itself, never the figures on the way.
  return <Text testID={testID} style={style} accessibilityLabel={moving && part < 1 ? rand(amount) : undefined}>{rand(shown || null)}</Text>;
}

/** Laid over a row: it lights up when the row's amount rises, then fades. */
export function RiseGlow({ amount, arrived }: { amount: Amount; arrived?: boolean }) {
  const reduce = useReduceMotion();
  const { rises } = useRise(amount, arrived);
  const [light] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!rises || reduce) return;
    light.setValue(1);
    const fade = Animated.timing(light, { toValue: 0, duration: GLOW_MS, useNativeDriver: Platform.OS !== "web" });
    fade.start();
    return () => fade.stop();
  }, [rises, reduce, light]);
  return rises && !reduce ? <Animated.View testID="rise-glow" aria-hidden style={[s.glow, { opacity: light }]} /> : null;
}

/** Which rows of an open list are new since it was first shown. */
export function useArrivals(ids: string[], loaded: boolean): Set<string> {
  const [seen, setSeen] = useState<{ known: string[] | null; arrived: Set<string> }>({ known: null, arrived: new Set() });
  const fresh = seen.known ? ids.filter(id => !seen.known!.includes(id)) : [];
  if (loaded && (!seen.known || fresh.length)) {
    const next = { known: [...(seen.known ?? []), ...(seen.known ? fresh : ids)], arrived: new Set(fresh) };
    setSeen(next);
    return next.arrived;
  }
  return seen.arrived;
}

const s = StyleSheet.create({
  glow: { ...StyleSheet.absoluteFill as object, pointerEvents: "none", borderRadius: 4, borderWidth: 1, borderColor: C.green,
    backgroundColor: "rgba(127,216,164,0.22)" },
});
