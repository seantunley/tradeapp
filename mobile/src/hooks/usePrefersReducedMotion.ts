import { useEffect, useState } from "react";
import { Platform } from "react-native";

const QUERY = "(prefers-reduced-motion: reduce)";

function media(): MediaQueryList | null {
  return Platform.OS === "web" && typeof window !== "undefined" ? window.matchMedia?.(QUERY) ?? null : null;
}

/** The viewer's "reduce motion" setting on the web (always false on native), kept current while mounted. Read when
 * the state is created, so the first render is already right (no effect setting it a frame later). */
export function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState<boolean>(() => media()?.matches ?? false);
  useEffect(() => {
    const mql = media();
    if (!mql) return;
    const onChange = (e: MediaQueryListEvent) => setReduce(e.matches);
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return reduce;
}
