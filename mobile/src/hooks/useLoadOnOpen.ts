import { useEffect, useRef, useState } from "react";

type Handlers<T> = { apply: (data: T) => void; fail?: (error: any) => void };

/**
 * A screen's data, loaded when it opens and again whenever `request` changes (its inputs changed). State is set only
 * when the response arrives, never synchronously inside the effect (react-hooks/set-state-in-effect, issue #36).
 *
 * - `request` fetches and returns the data, and sets no state.
 * - `apply` puts the result in state; `fail` handles an error.
 * - A response for inputs that have since changed, or one arriving after the screen closed, is dropped.
 *
 * Returns true while the current request is outstanding: from opening, or from new inputs, until it settles. A
 * screen's own refresh (pull to refresh, after a save) keeps its own flag and calls `request` itself.
 */
export function useLoadOnOpen<T>(request: () => Promise<T>, handlers: Handlers<T>): boolean {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  const [settled, setSettled] = useState<(() => Promise<T>) | null>(null);
  useEffect(() => {
    let live = true;
    request()
      .then(
        (data) => { if (live) latest.current.apply(data); },
        (error) => { if (live) latest.current.fail?.(error); },
      )
      .finally(() => { if (live) setSettled(() => request); });
    return () => {
      live = false;
    };
  }, [request]);
  return settled !== request;
}
