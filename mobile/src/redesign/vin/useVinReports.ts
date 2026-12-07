/**
 * VIN reports: the dealer's orders (useScopedLoad: per user and acting dealership, on focus, error told from empty) and
 * the order form. Same endpoints and checks as today's screens; the reports offered are the ones the make supports, and
 * Order waits for that list. Orders cost vendor money, so each press of Order carries its own request_id: an order
 * whose answer was lost (timeout, network, 408, 5xx) is looked up by that key, and Try again resends the same key, so
 * the server returns the order already made instead of ordering twice (#244). Until it is found the form says it
 * couldn't confirm the order, never that it didn't go through. The screen is keyed by scope, so forms and pending
 * actions reset on a change. No prices (billing is removed, #47).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { takeScannedDisc } from "@/src/features/scan/discScan";
import { typedVin } from "@/src/utils/vin";
import { openVinReportPdf } from "@/src/utils/vinReportPdf";
import { useScopedLoad } from "../useScopedLoad";
import { ambiguous, CARTRUST, missing, newRequestId, outcomeOf, type Order, type Report } from "./model";

export type { Order } from "./model";

/** One press of Order: its key and what it asked for (resent unchanged by Try again). */
type Attempt = { id: string; body: Record<string, unknown> };

export function useVinReports() {
  const router = useRouter();
  const owner = useAuth().user?.id;
  const orders = useScopedLoad(async (signal) => {
    const r: any = await apiFetch("/api/vin-reports/mine", { signal });
    return (Array.isArray(r?.orders) ? r.orders : []) as Order[];
  });
  const [makes, setMakes] = useState<string[]>([]);
  const [avail, setAvail] = useState<{ make: string; list: Report[]; failed?: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  const [vin, setVin] = useState("");
  const [plate, setPlate] = useState("");
  const [km, setKm] = useState("");
  const [make, setMakeRaw] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | "pending" | "ready">(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** A press whose answer was lost and whose order hasn't been found yet. */
  const [unsure, setUnsure] = useState<Attempt | null>(null);
  const ordering = useRef(false);

  /** A new make: no report chosen, and Order waits, until that make's list arrives. */
  const setMake = (m: string) => { setMakeRaw(m); setPick(null); };

  useEffect(() => {
    const c = new AbortController();
    apiFetch("/api/vin-reports/makes", { signal: c.signal }).then((r: any) => !c.signal.aborted && Array.isArray(r?.makes) && setMakes(r.makes)).catch(() => {});
    return () => c.abort();
  }, []);

  useEffect(() => {
    if (!make) return;
    const c = new AbortController();
    apiFetch(`/api/vin-reports/available?make=${encodeURIComponent(make)}`, { signal: c.signal })
      .then((r: any) => {
        if (c.signal.aborted) return;
        const list: Report[] = Array.isArray(r?.reports) ? r.reports : [];
        setAvail({ make, list });
        setPick((p) => p ?? list[0]?.id ?? null);
      })
      .catch(() => !c.signal.aborted && setAvail({ make, list: [], failed: true }));
    return () => c.abort();
  }, [make, tries]);

  // A disc scanned for this form, left for this user on this screen (takeScan, #225).
  useFocusEffect(useCallback(() => {
    let live = true;
    takeScannedDisc(owner).then((d) => {
      if (!live || !d) return;
      if (d.vin) setVin(d.vin);
      if (d.plate) setPlate((p) => p || d.plate);
      const found = makes.find((m) => m.toUpperCase() === d.make.toUpperCase());
      if (found) setMakeRaw((m) => m || found);
      setDone(null);
    }).catch(() => {});
    return () => { live = false; };
  }, [makes, owner]));

  const ready = !!make && avail?.make === make && !avail.failed;
  const reports = ready ? avail!.list : [];

  const clearForm = () => { setVin(""); setPlate(""); setKm(""); setMakeRaw(""); setPick(null); };

  /** The server has an order for the press: show its real state. */
  const settle = (o: Order) => {
    setUnsure(null);
    orders.reload();
    const out = outcomeOf(o);
    if ("failed" in out) { setFailed(out.failed); return; }
    setDone(out.done);
    clearForm();
  };

  /** Look the press's order up by its key; nothing found keeps the form unsure (Check again / Try again). */
  const lookUp = async (a: Attempt) => {
    if (ordering.current) return;
    ordering.current = true;
    setBusy(true);
    try {
      const r: any = await apiFetch(`/api/vin-reports/request/${encodeURIComponent(a.id)}`);
      if (r?.order) settle(r.order);
    } catch {
      // 404 (no order for this key yet) or no answer: still unconfirmed, the form keeps Check again and Try again
    } finally {
      ordering.current = false;
      setBusy(false);
    }
  };

  const send = async (a: Attempt) => {
    if (ordering.current) return;
    ordering.current = true;
    setBusy(true);
    setFailed(null);
    let lost = false;
    try {
      const r: any = await apiFetch("/api/vin-reports/order", { method: "POST", body: JSON.stringify({ ...a.body, request_id: a.id }) });
      settle(r?.order ?? { id: "", status: r?.async_pending ? "pending" : "completed" });
    } catch (e: any) {
      const raw = String(e?.message || e || "");
      if (ambiguous(e)) {
        lost = true;
        setUnsure(a);
        toast.error("Couldn't confirm the order", `${raw}\n\nChecking whether it was placed.`);
      } else {
        setUnsure(null);
        if (e?.status === 404) toast.error("No report available", "The provider has no record for this VIN. Check the VIN and try again.");
        else toast.error("Report couldn't be ordered", raw);
      }
    } finally {
      ordering.current = false;
      setBusy(false);
    }
    if (lost) await lookUp(a);
  };

  const order = () => {
    if (unsure) return;
    const gap = missing({ vin, make, pick, plate, km, reports });
    if (gap) { toast.warning(gap[0], gap[1]); return; }
    send({
      id: newRequestId(),
      body: {
        make, vin: typedVin(vin), report_type: pick,
        ...(pick === CARTRUST ? { registration_number: plate.replace(/\s+/g, "").toUpperCase(), mileage: Number(km.replace(/\D/g, "")), vehicle_condition: "Used" } : {}),
      },
    });
  };

  return {
    loading: orders.loading, error: orders.data ? null : orders.error, refreshError: orders.data ? orders.error : null, reload: orders.reload,
    orders: orders.data ?? [], makes, reports, reportsLoading: !!make && avail?.make !== make,
    reportsFailed: !!make && avail?.make === make && !!avail.failed, retryReports: () => { setAvail(null); setTries((n) => n + 1); },
    vin, setVin, plate, setPlate, km, setKm, make, setMake, pick, setPick, busy, failed,
    canOrder: !busy && !unsure && ready && reports.some((r) => r.id === pick),
    unsure: !!unsure, checkAgain: () => unsure && lookUp(unsure), tryAgain: () => unsure && send(unsure),
    done, again: () => { setDone(null); setFailed(null); clearForm(); },
    order, download: (o: Order) => openVinReportPdf(o, "download").catch((e) => toast.error("Couldn't open the report PDF", e)),
    scan: () => router.push({ pathname: "/(app)/scan", params: { returnPath: "vinReports" } } as never),
  };
}

export type VinReports = ReturnType<typeof useVinReports>;
