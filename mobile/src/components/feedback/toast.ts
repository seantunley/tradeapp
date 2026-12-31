/**
 * Toast messages: short notices shown at the bottom right of the screen for saves, results and errors.
 * Callable from anywhere (screens, hooks, plain functions): `toast.success("Saved", "Dealership details updated.")`.
 * ToastHost (mounted once in app/_layout.tsx) shows them.
 *
 * Errors are explained, not just named: `toast.error("Couldn't save the supplier", e)` shows the server's reason
 * and what to do about it (no connection, signed out, no permission, busy, a conflicting change and so on).
 */
export type ToastKind = "success" | "error" | "warning" | "info";
type SuccessMark = "deal" | "cover";
export type Toast = { mark?: SuccessMark; id: number; kind: ToastKind; title: string; detail?: string; hint?: string };

const MAX = 4;
const listeners = new Set<(list: Toast[]) => void>();
let list: Toast[] = [];
let nextId = 1;

function emit() {
  listeners.forEach((fn) => fn(list));
}

function show(kind: ToastKind, title: string, detail?: string, hint?: string, mark?: SuccessMark): number {
  const id = nextId++;
  list = [...list, { id, kind, title, ...(mark ? { mark } : {}), detail: detail || undefined, hint: hint || undefined }].slice(-MAX);
  emit();
  return id;
}

/** Plain guidance for a failure, from its HTTP status (set by apiFetch) or the kind of error. */
export function describeError(cause: unknown, fallback?: string): { detail?: string; hint?: string } {
  if (typeof cause === "string") return { detail: cause || fallback };
  const e = cause as { status?: number; message?: string } | null | undefined;
  const raw = String(e?.message ?? "").trim();
  const message = /^HTTP \d+$/.test(raw) || raw === "[object Object]" ? "" : raw;
  const status = e?.status;
  if (!status && /network|failed to fetch|load failed|timeout|timed out|aborted/i.test(raw)) {
    return { detail: "TradeApp couldn't be reached.", hint: "Check your internet connection, then try again." };
  }
  const hints: Record<number, string> = {
    400: "Check the details you entered, then try again.",
    401: "Your session has ended. Sign in again to continue.",
    // On hold for an unpaid invoice (#887): the detail is the server's own message.
    402: "A manager at your dealership can see the outstanding invoice in Profile.",
    403: "Your account doesn't have permission to do this. Contact TradeApp support if you need it.",
    404: "It may have been deleted or moved. Refresh the page and try again.",
    409: "Someone else changed this in the meantime. Refresh to see the latest, then try again.",
    413: "The file is too large. Choose a smaller one.",
    422: "Some of the details aren't valid. Check them, then try again.",
    429: "Too many requests in a short time. Wait a few minutes, then try again.",
    500: "Something went wrong on our side. Try again; if it keeps happening, contact TradeApp support.",
    502: "TradeApp is restarting or unreachable. Try again in a moment.",
    503: "TradeApp is busy right now. Try again in a moment.",
    504: "The server took too long to answer. Check whether the change went through before trying again.",
  };
  const hint = status ? hints[status] ?? (status >= 500 ? hints[500] : undefined) : undefined;
  return { detail: message || fallback || (hint ? undefined : "Something went wrong."), hint };
}

export const toast = {
  /** A save or action that worked. Say what changed: toast.success("Saved", "Company details updated."). */
  success: (title: string, detail?: string, mark?: SuccessMark) => show("success", title, detail, undefined, mark),
  /** Something the user should know (copied, queued, nothing to do). */
  info: (title: string, detail?: string) => show("info", title, detail),
  /** Needs attention but nothing failed: a missing field, a limit reached. */
  warning: (title: string, detail?: string) => show("warning", title, detail),
  /** A failure: what failed (the title), why (from the error) and what to do. */
  error: (title: string, cause?: unknown, fallback?: string) => {
    if ((cause as { cancelled?: boolean } | null)?.cancelled) return 0; // not sent: the session changed (api.ts)
    const { detail, hint } = describeError(cause, fallback);
    return show("error", title, detail, hint);
  },
  dismiss(id: number) {
    list = list.filter((t) => t.id !== id);
    emit();
  },
};

export function subscribeToasts(fn: (list: Toast[]) => void): () => void {
  listeners.add(fn);
  fn(list);
  return () => {
    listeners.delete(fn);
  };
}

/** How long each kind stays: errors longest, so they can be read. Hovering a toast (web) holds it. */
export const DURATION_MS: Record<ToastKind, number> = { success: 4500, info: 4500, warning: 7000, error: 10000 };

/** A deliberate upward swipe, not a tap, horizontal drag, or multi-touch gesture. */
export function isToastSwipeUp(dx: number, dy: number, touches: number, threshold = 44): boolean {
  return touches <= 1 && dy <= -threshold && -dy >= 1.5 * Math.abs(dx);
}
