import { startTransition } from "react";

export function scheduleDraft(show: () => void, signal: AbortSignal) {
  if (!signal.aborted) startTransition(show);
}
