import { useLayoutEffect, useRef } from "react";
import { useSessionHomeCore } from "./useSessionLists";

/** Essential Home read, not an extra speculative list: identical resource and in-flight request as the screen.
 * Called from the authenticated layout before the font gate. Skip the initial deep link, unresolved scope, and
 * disabled path; no navigation is delayed and no vendor request is made.
 */
export function useAuthenticatedHomePrefetch(ready: boolean, pathname: string) {
  const { enabled, read, scope } = useSessionHomeCore();
  const seen = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!ready || !enabled || process.env.EXPO_PUBLIC_PERF_PREFETCH !== "true" || seen.current === scope) return;
    seen.current = scope;
    if (pathname !== "/") return;
    const controller = new AbortController();
    void read(controller.signal).catch(() => {}); // Home's primary loader handles real failures
    return () => controller.abort();
  }, [ready, enabled, read, scope, pathname]);
}
