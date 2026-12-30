import { trackRead } from "./readMeter";
import { manualMonitoring, monitoringTimeout, OperationsRefresh, ReadScope } from "./economy";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/src/api";
import { needsStepUp } from "@/src/features/admin-shell/ActionDialog";
import { hidden } from "./noc/useInsight";

const POLL_MS = 15000;
const REQUEST_TIMEOUT_MS = 8000;
const OVERVIEW = "/api/operations/security?hours=168&limit=200";

export type SecurityEvent = {
  id: string;
  at: string;
  signal: "honeypot" | "probing" | "breadth" | "rate" | "budget" | "automation" | "dropped";
  severity: "critical" | "high" | "medium" | "low";
  action: string;
  path: string;
  method?: string;
  ip: string;
  user_agent?: string;
  user_id?: string | null;
  email?: string | null;
  role?: string | null;
  status: "open" | "closed";
};

export type RestrictedUser = {
  id: string;
  email: string;
  role?: string;
  security_locked_at?: string | null;
  security_hold_until?: string | null;
};

export type SecurityData = {
  summary: { events: number; open: number; locked_users: number; held_users: number; blocked_addresses: number };
  mode?: "observe" | "enforce";
  events: SecurityEvent[];
  next_cursor?: string | null;
  restricted_users: RestrictedUser[];
  blocked_addresses: { ip: string; until: string }[];
  truncated?: { restricted_users: boolean; blocked_addresses: boolean };
};

export type UserAction = "lock" | "unlock" | "release" | "sign-out" | "reset-factors";

/** What an operator is about to do, to what. Another admin account needs a second operator's approval (#85). */
export type Target =
  | { kind: "user"; id: string; action: UserAction; label: string; admin?: boolean }
  | { kind: "address"; ip: string; label: string }
  | { kind: "event"; id: string; label: string };

/** The other security operator an action on an admin account needs (#1611): who approved it, or whom it is approved for. */
export type SecondPerson = { mode: "act" | "approve"; id: string; name: string };

export type Outcome = { tone: "ok" | "error" | "unknown"; text: string };

export const VERB: Record<UserAction | "address" | "event", string> = {
  lock: "Lock",
  unlock: "Unlock",
  release: "Release the hold on",
  "sign-out": "Sign out everywhere",
  "reset-factors": "Reset two-factor for",
  address: "Release address",
  event: "Close finding",
};

export const verbFor = (t: Target) => VERB[t.kind === "user" ? t.action : t.kind];

function pathFor(t: Target) {
  if (t.kind === "user") return `/api/operations/security/users/${encodeURIComponent(t.id)}/${t.action}`;
  if (t.kind === "address") return `/api/operations/security/addresses/${encodeURIComponent(t.ip)}/release`;
  return `/api/operations/security/events/${encodeURIComponent(t.id)}/close`;
}

/** Sends the action, or this operator's approval of it for the one who will do it. Returns what to say when it worked. */
export async function sendAction(t: Target, reason: string, generation: number, second?: SecondPerson, signal?: AbortSignal) {
  const what = `${verbFor(t)} ${t.label}`;
  const post = (path: string, body: object) => apiFetch(path, { method: "POST", body: JSON.stringify(body), signal, generation });
  if (t.kind === "user" && second?.mode === "approve") {
    await post("/api/operations/security/approvals", { target_id: t.id, action: t.action, actor_id: second.id, reason });
    return `Approved: ${what}. ${second.name} has 10 minutes to do it. Stay signed in until then.`;
  }
  await post(pathFor(t), { reason, ...(second && { second_approver_id: second.id }) });
  return `Done: ${what}.`;
}

function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), monitoringTimeout(REQUEST_TIMEOUT_MS));
  return run(controller.signal).finally(() => clearTimeout(timer));
}

/**
 * Threat detection findings (backend core/threat.py), polled while the Security tab is open. One request at a time:
 * the next starts 15 s after the last one finished, and each gives up after 8 s. Each run of the polling effect is a
 * generation; a response from an earlier one (before an action or a refresh, or from before the view was remounted
 * for another signed-in user) is dropped. A failed poll keeps the last reading, marked stale, and actions are off
 * until a poll succeeds again. Older findings are loaded a page at a time ("Load more", the server's (time, id)
 * cursor); an action or refresh starts again from the newest page.
 */
export function useSecurityData(enabled: boolean) {
  const scope = useContext(ReadScope);
  const { revision } = useContext(OperationsRefresh);
  const lastRevision = useRef(revision);
  const [data, setData] = useState<SecurityData | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [failing, setFailing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [older, setOlder] = useState<SecurityEvent[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null | undefined>(undefined); // undefined: not started
  const [refreshKey, setRefreshKey] = useState(0);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    generation.current += 1;
    setOlder([]);
    setOlderCursor(undefined);
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (revision !== lastRevision.current) {
      lastRevision.current = revision;
      refresh();
    }
  }, [revision, refresh]);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      if (hidden()) { if (current) timer = setTimeout(poll, 2000); return; }
      controller = new AbortController();
      timeout = setTimeout(() => controller?.abort(), monitoringTimeout(REQUEST_TIMEOUT_MS));
      try {
        const signal = controller.signal;
        const next = await trackRead(scope, () => apiFetch(OVERVIEW, { signal }));
        if (current) {
          setData(next as SecurityData);
          setReceivedAt(Date.now());
          setFailing(false);
        }
      } catch {
        if (current) setFailing(true);
      } finally {
        clearTimeout(timeout);
        if (current && !manualMonitoring()) timer = setTimeout(poll, POLL_MS);
      }
    }
    poll();
    return () => {
      current = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      controller?.abort();
    };
  }, [enabled, refreshKey, scope]);

  const cursor = olderCursor === undefined ? data?.next_cursor ?? null : olderCursor;
  const loadMore = useCallback(async () => {
    if (!cursor) return;
    const gen = generation.current;
    setBusy(true);
    try {
      const page = (await withTimeout((signal) =>
        apiFetch(`${OVERVIEW}&cursor=${encodeURIComponent(cursor)}`, { signal }),
      )) as SecurityData;
      if (gen !== generation.current) return; // an action or refresh started again from the newest page
      setOlder((o) => [...o, ...page.events]);
      setOlderCursor(page.next_cursor ?? null);
    } catch {
      if (gen === generation.current) setOutcome({ tone: "error", text: "Older findings could not be loaded. Try again." });
    } finally {
      setBusy(false);
    }
  }, [cursor]);

  /** Throws only when the server wants a passkey or authenticator code first: the dialog asks, then sends it again. */
  const submit = useCallback(
    async (t: Target, reason: string, generation: number, second?: SecondPerson): Promise<void> => {
      const what = `${second?.mode === "approve" ? "Approve: " : ""}${verbFor(t)} ${t.label}`;
      setBusy(true);
      setOutcome(null);
      try {
        setOutcome({ tone: "ok", text: await withTimeout((signal) => sendAction(t, reason, generation, second, signal)) });
      } catch (e: any) {
        if (needsStepUp(e)) throw e;
        setOutcome(
          e?.status
            ? { tone: "error", text: `Not done: ${what}. ${e.message}` }
            : { tone: "unknown", text: `No answer from the server. ${what} may or may not have happened; check the lists below once they refresh.` },
        );
      } finally {
        setBusy(false);
      }
      refresh(); // whatever happened, the lists are read again (an unknown outcome is reconciled there)
    },
    [refresh],
  );

  const ids = new Set(data?.events.map((e) => e.id));
  const events = data ? [...data.events, ...older.filter((e) => !ids.has(e.id))] : [];
  return {
    data,
    events,
    hasMore: !!cursor,
    loadMore,
    receivedAt,
    stale: failing || !receivedAt,
    failing,
    busy,
    outcome,
    refresh,
    submit,
  };
}
