/**
 * VIN reports: the dealer's orders, and the order form (VIN, scan, plate and mileage, make, report). Same endpoints and
 * checks as today's screens; the reports offered are the ones the make supports. No prices (billing is removed, #47).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { takeScannedDisc } from "@/src/features/scan/discScan";
import { openVinReportPdf } from "@/src/utils/vinReportPdf";
import { CARTRUST, missing } from "./model";

export type Order = { id: string; make?: string; vin?: string; report_type?: string; report_label?: string; status?: string; ordered_at?: string; error?: string | null };
type Report = { id: string; label: string; blurb: string };


export function useVinReports() {
  const router = useRouter();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [makes, setMakes] = useState<string[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [vin, setVin] = useState("");
  const [plate, setPlate] = useState("");
  const [km, setKm] = useState("");
  const [make, setMake] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | "pending" | "ready">(null);
  const ordering = useRef(false);

  const load = useCallback(() => {
    apiFetch("/api/vin-reports/mine")
      .then((r: any) => setOrders(Array.isArray(r?.orders) ? r.orders : []))
      .catch((e: any) => { setOrders((x) => x ?? []); toast.error("Couldn't load your VIN reports", e); });
  }, []);

  useEffect(() => {
    apiFetch("/api/vin-reports/makes").then((r: any) => Array.isArray(r?.makes) && setMakes(r.makes)).catch(() => {});
  }, []);

  // On focus: refresh the list and pick up a disc scanned for this form.
  useFocusEffect(useCallback(() => {
    load();
    takeScannedDisc().then((d) => {
      if (!d) return;
      if (d.vin) setVin(d.vin);
      if (d.plate) setPlate((p) => p || d.plate);
      const found = makes.find((m) => m.toUpperCase() === d.make.toUpperCase());
      if (found) setMake((m) => m || found);
      setDone(null);
    }).catch(() => {});
  }, [load, makes]));

  useEffect(() => {
    if (!make) return; // no make: the form shows no reports (below)
    let live = true;
    apiFetch(`/api/vin-reports/available?make=${encodeURIComponent(make)}`)
      .then((r: any) => {
        if (!live || !Array.isArray(r?.reports)) return;
        setReports(r.reports);
        setPick((p) => (r.reports.some((x: Report) => x.id === p) ? p : r.reports[0]?.id ?? null));
      })
      .catch((e: any) => live && toast.error("Couldn't load the reports for this make", e));
    return () => { live = false; };
  }, [make]);

  const order = async () => {
    if (ordering.current) return;
    const gap = missing({ vin, make, pick, plate, km });
    if (gap) { toast.warning(gap[0], gap[1]); return; }
    ordering.current = true;
    setBusy(true);
    try {
      const r: any = await apiFetch("/api/vin-reports/order", {
        method: "POST",
        body: JSON.stringify({
          make, vin: vin.trim().toUpperCase(), report_type: pick,
          ...(pick === CARTRUST ? { registration_number: plate.replace(/\s+/g, "").toUpperCase(), mileage: Number(km.replace(/\D/g, "")), vehicle_condition: "Used" } : {}),
        }),
      });
      setDone(r?.async_pending ? "pending" : "ready");
      setVin(""); setPlate(""); setKm(""); setMake("");
      load();
    } catch (e: any) {
      // A refusal (4xx) made no order; a timeout or network error may have (APP-3), so say so.
      const status: number | undefined = e?.status;
      const raw = String(e?.message || e || "");
      if (status === 404 || /no data|not found/i.test(raw)) toast.error("No report available", "The provider has no record for this VIN. Check the VIN and try again.");
      else if (typeof status === "number" && status >= 400 && status < 500) toast.error("Report couldn't be ordered", raw);
      else toast.error("Report couldn't be ordered", `${raw}\n\nWe couldn't confirm whether the order went through. Check the list before ordering again.`);
    } finally {
      ordering.current = false;
      setBusy(false);
    }
  };

  const download = (o: Order) => openVinReportPdf(o, "download").catch((e) => toast.error("Couldn't open the report PDF", e));
  const scan = () => router.push({ pathname: "/(app)/scan", params: { returnPath: "vinReports" } } as never);

  return {
    loading: orders === null, orders: orders ?? [], makes, reports: make ? reports : [], vin, setVin, plate, setPlate, km, setKm, make, setMake,
    pick: make ? pick : null, setPick, busy, done, again: () => setDone(null), order, download, scan,
  };
}

export type VinReports = ReturnType<typeof useVinReports>;
