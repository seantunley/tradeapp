import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/src/api";

const POLL_MS = 15000;

export type SecurityEvent = {
  id: string;
  at: string;
  signal: "honeypot" | "probing" | "breadth" | "rate" | "automation";
  severity: "critical" | "high" | "medium";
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
  summary: {
    events: number;
    open: number;
    locked_users: number;
    held_users: number;
    blocked_addresses: number;
    by_signal: Record<string, number>;
  };
  events: SecurityEvent[];
  restricted_users: RestrictedUser[];
  blocked_addresses: { ip: string; until: string }[];
};

export type UserAction = "lock" | "unlock" | "release" | "sign-out";

/** Threat detection findings (backend core/threat.py), polled while the Security tab is open. */
export function useSecurityData(enabled: boolean) {
  const [data, setData] = useState<SecurityData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = async () => {
      try {
        const r = await apiFetch("/api/operations/security?hours=168");
        if (live) {
          setData(r as SecurityData);
          setError(null);
        }
      } catch (e: any) {
        if (live) setError(e?.message || "Security findings could not be loaded.");
      }
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [enabled, tick]);

  const run = useCallback(
    async (path: string) => {
      setBusy(true);
      try {
        await apiFetch(path, { method: "POST" });
        refresh();
      } catch (e: any) {
        setError(e?.message || "That action failed.");
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  return {
    data,
    error,
    busy,
    refresh,
    userAction: (userId: string, action: UserAction) => run(`/api/operations/security/users/${userId}/${action}`),
    closeEvent: (eventId: string) => run(`/api/operations/security/events/${eventId}/close`),
    releaseAddress: (ip: string) => run(`/api/operations/security/addresses/${encodeURIComponent(ip)}/release`),
  };
}
