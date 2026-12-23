/** The car's external covers (#1478): one small private read for its managers, never polled. Read again after a change
 *  here, and whenever the page reads its covers again (a reply signals that, like a new cover). */
import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { useActingDealership } from "@/src/features/groups/DealershipSwitcher";
import type { Buyer, BuyerForm } from "../ExternalDealers";
import { C } from "../tokens";

export type ExternalCover = {
  id: string; amount: number; dealer: string; person: string; email: string; mobile: string;
  /** The dealer's directory entry while it is the one this cover was given under: only then can they be picked. */
  buyer: Buyer | null;
  /** The entry as it is now, edited or not; null once archived. */
  contact: Buyer | null;
  phase: string; reason?: string | null; expires?: string | null; answered?: string | null; created_at: string;
  revision: string; bought: boolean;
};
type Answer = { items: ExternalCover[]; enabled: boolean; open: boolean };
export type NewExternalCover = { amount: number; send: boolean } &
  ({ contact_id: string; contact_version: string } | { contact: BuyerForm & { permission: boolean } });

const PHASES: Record<string, string> = {
  matched: "Confirmed", review: "Needs review", changed: "Vehicle changed",
  dealer_changed: "Dealer details changed", archived: "Dealer archived", unrequested: "Not confirmed",
  queued: "Sending request", sent: "Awaiting reply", opened: "Awaiting reply", verified: "Awaiting reply",
  retrying: "Retrying email", failed: "Delivery failed", withdrawn: "Request stopped", expired: "Request expired",
};
export const coverPhase = (phase: string) => PHASES[phase] ?? "Not confirmed";
export const externalStatus = (c: ExternalCover) => c.bought ? "Bought" : coverPhase(c.phase);
export const externalColor = (c: ExternalCover) => c.bought || c.phase === "matched" ? C.green
  : ["review", "failed", "changed", "dealer_changed", "archived"].includes(c.phase) ? C.amber : C.sand;
export const externalTime = (c: ExternalCover) => c.answered || c.created_at;

export function useExternalCovers(sub: any, manager: boolean, coversLoadedAt?: string | null) {
  const id: string | undefined = sub?.id;
  // From All dealerships, a car's private reads and writes name the car's own dealership.
  const dealership = useActingDealership() === "all" ? sub?.dealership_id : undefined;
  const url = manager && id ? `/api/submissions/${encodeURIComponent(id)}/external-covers` : null;
  const key = `${url}|${dealership ?? ""}`;
  const [result, setResult] = useState<{ key: string; data?: Answer; error?: boolean }>({ key: "" });
  const [turn, setTurn] = useState(0);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const done = sub?.deal?.done ?? null;
  const reload = useCallback(() => setTurn(n => n + 1), []);

  useEffect(() => {
    if (!url || coversLoadedAt === undefined) return; // one read when the page opens, after its covers
    const controller = new AbortController();
    apiFetch(url, { signal: controller.signal, generation: authGeneration(), headers: dealership ? { "X-Dealership-Id": dealership } : undefined })
      .then((data: Answer) => { if (!controller.signal.aborted) setResult({ key, data }); })
      // Keep what is shown: a failed refresh never empties the list.
      .catch(() => { if (!controller.signal.aborted) setResult(old => ({ key, data: old.key === key ? old.data : undefined, error: true })); });
    return () => controller.abort();
  }, [url, key, dealership, turn, coversLoadedAt, done]);

  const post = async (path: string, body: object) => {
    if (!url || busy.current) return false;
    busy.current = true;
    setSaving(true);
    const generation = authGeneration();
    try {
      await apiFetch(url + path, { generation, method: "POST", body: JSON.stringify(body),
        headers: dealership ? { "X-Dealership-Id": dealership } : undefined });
      return authGeneration() === generation;
    } catch (e: any) {
      toast.error("Couldn’t save the external cover", e);
      return false;
    } finally {
      busy.current = false;
      setSaving(false);
      reload();
    }
  };
  const current = result.key === key ? result : undefined;
  return {
    items: current?.data?.items ?? [], enabled: !!current?.data?.enabled, open: !!current?.data?.open && done === null,
    loaded: !!current?.data, error: !!current?.error, manager: !!url, saving, reload,
    add: (body: NewExternalCover) => post("", body),
    change: (cover: ExternalCover, body: { action: "amount"; amount: number; send: boolean } | { action: "send" | "remove" }) =>
      post("/" + cover.id, { ...body, revision: cover.revision, contact_version: cover.contact?.version }),
  };
}
