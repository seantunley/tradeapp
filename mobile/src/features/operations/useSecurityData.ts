import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/src/api";

const POLL_MS = 15000;
const REQUEST_TIMEOUT_MS = 8000;
const OVERVIEW = "/api/operations/security?hours=168&limit=200";

export type SecurityEvent = {
  id: string;
  at: string;
  signal: "honeypot" | "probing" | "breadth" | "rate" | "automation";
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
  events: SecurityEvent[];
  restricted_users: RestrictedUser[];
  blocked_addresses: { ip: string; until: string }[];
};

export type UserAction = "lock" | "unlock" | "release" | "sign-out";

/** What an admin is about to do, to whom. `admin` targets need the server's explicit `force`. */
export type Target =
  | { kind: "user"; id: string; action: UserAction; label: string; admin?: boolean }
  | { kind: "address"; ip: string; label: string };

export type Outcome = { tone: "ok" | "error" | "unknown"; text: string };

/** The dialog stays open to ask for the password (`password`), or closes (`closed`). */
export type SubmitResult = { step: "password"; message: string } | { step: "closed" };

export const VERB: Record<UserAction | "address", string> = {
  lock: "Lock",
  unlock: "Unlock",
  release: "Release the hold on",
  "sign-out": "Sign out everywhere",
  address: "Release address",
};

function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  return run(controller.signal).finally(() => clearTimeout(timer));
}

/**
 * Threat detection findings (backend core/threat.py), polled while the Security tab is open. One request at a time:
 * the next starts 15 s after the last one finished, and each gives up after 8 s. Each run of the polling effect is a
 * generation; a response from an earlier one (before an action or a refresh, or from before the view was remounted
 * for another signed-in user) is dropped. A failed poll keeps the last reading, marked stale, and actions are off
 * until a poll succeeds again.
 */
export function useSecurityData(enabled: boolean) {
  const [data, setData] = useState<SecurityData | null>(null);
  const [receivedAt, setReceivedAt] = useState<number | null>(null);
  const [failing, setFailing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    async function poll() {
      controller = new AbortController();
      timeout = setTimeout(() => controller?.abort(), REQUEST_TIMEOUT_MS);
      try {
        const next = await apiFetch(OVERVIEW, { signal: controller.signal });
        if (current) {
          setData(next as SecurityData);
          setReceivedAt(Date.now());
          setFailing(false);
        }
      } catch {
        if (current) setFailing(true);
      } finally {
        clearTimeout(timeout);
        if (current) timer = setTimeout(poll, POLL_MS);
      }
    }
    poll();
    return () => {
      current = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      controller?.abort();
    };
  }, [enabled, refreshKey]);

  const submit = useCallback(
    async (t: Target, reason: string, password?: string): Promise<SubmitResult> => {
      const path =
        t.kind === "user"
          ? `/api/operations/security/users/${encodeURIComponent(t.id)}/${t.action}`
          : `/api/operations/security/addresses/${encodeURIComponent(t.ip)}/release`;
      const what = `${VERB[t.kind === "user" ? t.action : "address"]} ${t.label}`;
      const body = { reason, ...(password ? { password } : {}), ...(t.kind === "user" && t.admin ? { force: true } : {}) };
      setBusy(true);
      setOutcome(null);
      try {
        await withTimeout((signal) => apiFetch(path, { method: "POST", body: JSON.stringify(body), signal }));
        setOutcome({ tone: "ok", text: `Done: ${what}.` });
      } catch (e: any) {
        if (e?.data?.step_up) return { step: "password", message: e.message };
        setOutcome(
          e?.status
            ? { tone: "error", text: `Not done: ${what}. ${e.message}` }
            : { tone: "unknown", text: `No answer from the server. ${what} may or may not have happened; check the lists below once they refresh.` },
        );
      } finally {
        setBusy(false);
        refresh();
      }
      return { step: "closed" };
    },
    [refresh],
  );

  const closeEvent = useCallback(
    async (eventId: string) => {
      setBusy(true);
      setOutcome(null);
      try {
        await withTimeout((signal) => apiFetch(`/api/operations/security/events/${eventId}/close`, { method: "POST", signal }));
      } catch (e: any) {
        setOutcome({ tone: e?.status ? "error" : "unknown", text: e?.message || "The finding could not be closed." });
      } finally {
        setBusy(false);
        refresh();
      }
    },
    [refresh],
  );

  return { data, receivedAt, stale: failing || !receivedAt, failing, busy, outcome, refresh, submit, closeEvent };
}
