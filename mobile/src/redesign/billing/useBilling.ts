/**
 * Billing reads for managers (#887). The account (on hold or not, what is outstanding) is a small read made when the
 * screen gains focus and when the app comes back to the front (useScopedLoad), never on a timer. The invoice list is
 * read once the billing section is first shown, and again only when the account's outstanding invoices change (a
 * payment, a new invoice). An invoice's lines are read when it is opened, once each (again on reopening while its PDF is
 * still being built). Nothing is read for anyone else.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { useAuth } from "@/src/context/AuthContext";
import { useFeatures } from "@/src/utils/features";
import { newAttemptKey } from "@/src/utils/moneyAttempt";
import { useScopedLoad } from "../useScopedLoad";
import { canSeeBilling, type Account, type Credits, type Invoice, type InvoiceDetail } from "./model";

/** null: not a manager, or billing is off on this server. The server says so in its app settings (#924), so the
 *  account isn't asked for on every screen change; until they answer nothing is decided. An older server, or settings
 *  that can't be read, leave the switch unknown: then the account is asked for as before (its routes 404 when off),
 *  so a failed settings read never hides the on-hold notice. */
export function useBillingAccount() {
  const { user } = useAuth();
  const allowed = canSeeBilling(user);
  const { loaded, billingOff } = useFeatures();
  const ask = allowed && loaded && !billingOff;
  return useScopedLoad<Account | null>(async (signal) => {
    if (!ask) return null;
    try {
      return (await apiFetch("/api/billing/account", { signal })) as Account;
    } catch (e: any) {
      if (e?.status === 403 || e?.status === 404) return null;
      throw e;
    }
  }, { requestKey: String(ask), key: () => String(ask) });
}

/** `stamp`: outstandingStamp of the account; the list waits for the account's first answer. */
export function useInvoices(stamp: string | null) {
  const [wanted, setWanted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ rows: Invoice[] | null; error: boolean }>({ rows: null, error: false });
  const details = useRef(new Map<string, Promise<InvoiceDetail>>());

  useEffect(() => {
    if (!wanted || stamp === null) return;
    let live = true;
    details.current.clear(); // amounts paid may have changed
    apiFetch("/api/billing/invoices").then(
      (r: any) => { if (live) setState({ rows: r?.invoices ?? [], error: false }); },
      () => { if (live) setState((s) => ({ rows: s.rows, error: true })); },
    );
    return () => { live = false; };
  }, [wanted, stamp, attempt]);

  const detail = useCallback((id: string) => {
    let p = details.current.get(id);
    if (!p) {
      p = apiFetch(`/api/billing/invoices/${encodeURIComponent(id)}`).then((r: any) => r.invoice as InvoiceDetail);
      // A failure, or an invoice whose PDF isn't built yet, is asked again when it is next opened.
      p.then((d) => { if (!d?.pdf_at) details.current.delete(id); }, () => details.current.delete(id));
      details.current.set(id, p);
    }
    return p;
  }, []);

  return {
    ...state, detail,
    show: useCallback(() => setWanted(true), []),
    retry: useCallback(() => setAttempt((n) => n + 1), []),
  };
}

export type Invoices = ReturnType<typeof useInvoices>;

/** The payer's credits (#1479): read once when the Billing section is shown, and again after a request. Never on a timer. */
export function useCredits() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ data: Credits | null; error: boolean }>({ data: null, error: false });
  useEffect(() => {
    let live = true;
    apiFetch("/api/billing/credits").then(
      (r: any) => { if (live) setState({ data: r as Credits, error: false }); },
      () => { if (live) setState((s) => ({ data: s.data, error: true })); },
    );
    return () => { live = false; };
  }, [attempt]);
  // One key per ask, sent again until the server has answered it, so a lost answer never becomes a second invoice.
  const keys = useRef<Record<string, string>>({});
  const request = useCallback(async (bundleId: string) => {
    keys.current[bundleId] ??= newAttemptKey();
    await apiFetch("/api/billing/credits/requests", {
      method: "POST", headers: { "Idempotency-Key": keys.current[bundleId] }, body: JSON.stringify({ bundle_id: bundleId }),
    });
    delete keys.current[bundleId];
    setAttempt((n) => n + 1);
  }, []);
  return { ...state, request, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}
