/**
 * VIN reports: the dealer's orders (useScopedLoad: per user and acting dealership, on focus, error told from empty) and
 * the order form. Same endpoints and checks as today's screens; the reports offered are the ones the make supports, and
 * Order waits for that list. Orders cost vendor money, so an order whose answer was lost (timeout, network, 5xx) is
 * looked for in a fresh list before another can be sent. The screen is keyed by scope, so forms and pending actions
 * reset on a change. No prices (billing is removed, #47).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { takeScannedDisc } from "@/src/features/scan/discScan";
import { openVinReportPdf } from "@/src/utils/vinReportPdf";
import { useScopedLoad } from "../useScopedLoad";
import { ambiguous, CARTRUST, missing, reconciled, type Order, type Report } from "./model";

export type { Order } from "./model";

export function useVinReports() {
  const router = useRouter();
  const owner = useAuth().user?.id;
  const orders = useScopedLoad(async () => {
    const r: any = await apiFetch("/api/vin-reports/mine");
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
  /** An order whose answer was lost: the list as it was, and what was ordered. */
  const [check, setCheck] = useState<{ before: Order[] | null; vin: string; type: string } | null>(null);
  const ordering = useRef(false);

  /** A new make: no report chosen, and Order waits, until that make's list arrives. */
  const setMake = (m: string) => { setMakeRaw(m); setPick(null); };

  useEffect(() => {
    let live = true;
    apiFetch("/api/vin-reports/makes").then((r: any) => live && Array.isArray(r?.makes) && setMakes(r.makes)).catch(() => {});
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!make) return;
    let live = true;
    apiFetch(`/api/vin-reports/available?make=${encodeURIComponent(make)}`)
      .then((r: any) => {
        if (!live) return;
        const list: Report[] = Array.isArray(r?.reports) ? r.reports : [];
        setAvail({ make, list });
        setPick((p) => p ?? list[0]?.id ?? null);
      })
      .catch(() => live && setAvail({ make, list: [], failed: true }));
    return () => { live = false; };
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
  const checking = !!check && orders.data === check.before; // the fresh list hasn't arrived yet
  const found = check && !checking ? reconciled(check.before ?? [], orders.data ?? [], check.vin, check.type) : null;
  const placed = found && found.status !== "failed" ? found : null;

  const clearForm = () => { setVin(""); setPlate(""); setKm(""); setMakeRaw(""); setPick(null); };

  const order = async () => {
    if (ordering.current || checking) return;
    const gap = missing({ vin, make, pick, plate, km, reports });
    if (gap) { toast.warning(gap[0], gap[1]); return; }
    ordering.current = true;
    setBusy(true);
    setCheck(null);
    const sent = { vin: vin.trim().toUpperCase(), type: pick as string };
    try {
      const r: any = await apiFetch("/api/vin-reports/order", {
        method: "POST",
        body: JSON.stringify({
          make, vin: sent.vin, report_type: sent.type,
          ...(pick === CARTRUST ? { registration_number: plate.replace(/\s+/g, "").toUpperCase(), mileage: Number(km.replace(/\D/g, "")), vehicle_condition: "Used" } : {}),
        }),
      });
      setDone(r?.async_pending ? "pending" : "ready");
      clearForm();
      orders.reload();
    } catch (e: any) {
      const raw = String(e?.message || e || "");
      if (ambiguous(e)) {
        // It may have gone through: check the list before another order can be sent.
        setCheck({ before: orders.data, ...sent });
        orders.reload();
        toast.error("Couldn't confirm the order", `${raw}\n\nChecking your reports before you can order again.`);
      } else if (e?.status === 404) {
        toast.error("No report available", "The provider has no record for this VIN. Check the VIN and try again.");
      } else {
        toast.error("Report couldn't be ordered", raw);
      }
    } finally {
      ordering.current = false;
      setBusy(false);
    }
  };

  const doneKind = done ?? (placed ? (placed.status === "completed" ? "ready" : "pending") : null);
  /** What the check found when nothing was placed: the provider's failure, or that it never arrived. */
  const checkNote = !check ? null : checking ? (orders.error ? "Couldn't check your reports. Retry before ordering again." : "Checking whether the order went through…")
    : placed ? null : found?.error ? `The order failed: ${found.error}` : "The order didn't go through. You can order again.";

  return {
    loading: orders.loading, error: orders.data ? null : orders.error, reload: orders.reload,
    orders: orders.data ?? [], makes, reports, reportsLoading: !!make && avail?.make !== make,
    reportsFailed: !!make && avail?.make === make && !!avail.failed, retryReports: () => { setAvail(null); setTries((n) => n + 1); },
    checkFailed: checking && !!orders.error,
    vin, setVin, plate, setPlate, km, setKm, make, setMake, pick, setPick, busy,
    canOrder: !busy && !checking && ready && reports.some((r) => r.id === pick),
    checkNote, checking, done: doneKind, again: () => { setDone(null); setCheck(null); clearForm(); },
    order, download: (o: Order) => openVinReportPdf(o, "download").catch((e) => toast.error("Couldn't open the report PDF", e)),
    scan: () => router.push({ pathname: "/(app)/scan", params: { returnPath: "vinReports" } } as never),
  };
}

export type VinReports = ReturnType<typeof useVinReports>;
