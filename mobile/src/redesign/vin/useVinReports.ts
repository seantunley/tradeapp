/**
 * VIN reports: the dealer's orders (useScopedLoad: per user and acting dealership, on focus, error told from empty) and
 * the order form. Same endpoints and checks as today's screens; the reports offered are the ones the make supports, and
 * Order waits for that list. Orders cost vendor money, so each press of Order carries its own request_id: an order
 * whose answer was lost (timeout, network, 408, 5xx) is looked up by that key, and Try again resends the same key, so
 * the server returns the order already made instead of ordering twice (#244). Until it is found the form says it
 * couldn't confirm the order, never that it didn't go through. The screen is keyed by scope, so forms and pending
 * actions reset on a change. No prices (billing is removed, #47). Car Feed (#482): a missing field is said under that
 * field until it changes, a refusal under the form, and a placed order is a toast with the form cleared.
 */
import { ownershipMessage, ownershipWake, scheduleOwnershipWake } from "@/src/utils/ownershipSchedule";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { AppState } from "react-native";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useAuth } from "@/src/context/AuthContext";
import { takeScannedDisc } from "@/src/features/scan/discScan";
import { typedVin } from "@/src/utils/vin";
import { useScopedLoad } from "../useScopedLoad";
import { afterDisc, CARTRUST, missing, newRequestId, outcomeOf, type Order, type Report } from "./model";
import { findAttempt, sendAttempt, type Attempt, type Outcome } from "./order";
import { reportCaught } from "@/src/utils/reportError";

export type { Order } from "./model";
const NO_MAKES: string[] = [];

export function useVinReports(onOrdered?: () => void) {
  const router = useRouter();
  const owner = useAuth().user?.id;
  /** The report open in the sheet: the route's orderId, so a link to an order opens it in the sheet. */
  const { orderId } = useLocalSearchParams<{ orderId?: string }>();
  const orders = useScopedLoad(async (signal) => {
    const r: any = await apiFetch("/api/vin-reports/mine", { signal, headers: { Accept: "application/json; view=summary" } });
    return (Array.isArray(r?.orders) ? r.orders : []) as Order[];
  }, { clearOnDenied: true });
  // Check only stored summaries while a report is outstanding. Never reissue an order.
  const pending = orders.data?.some(o => o.ownership_stage === "processing" ||
    (o.status === "pending" && o.ownership_stage !== "scheduled"));
  const wakeAt = orders.data?.reduce((next, o) => Math.min(next, ownershipWake(o) ?? Infinity), Infinity) ?? Infinity;
  const refreshOrders = orders.reload;
  useFocusEffect(useCallback(() => {
    if (!Number.isFinite(wakeAt)) return;
    return scheduleOwnershipWake(wakeAt, refreshOrders);
  }, [refreshOrders, wakeAt]));
  useFocusEffect(useCallback(() => {
    if (!pending) return;
    let checks = 0;
    const timer = setInterval(() => {
      if (AppState.currentState !== "active") return;
      refreshOrders();
      if (++checks >= 60) clearInterval(timer);
    }, 30_000);
    return () => clearInterval(timer);
  }, [pending, refreshOrders]));
  const makeList = useScopedLoad(async (signal) => {
    const r = await apiFetch("/api/vin-reports/makes", { signal });
    return (Array.isArray(r?.makes) ? r.makes : []) as string[];
  });
  const makes = makeList.data ?? NO_MAKES;
  const [avail, setAvail] = useState<{ make: string; list: Report[]; failed?: boolean } | null>(null);
  const [tries, setTries] = useState(0);
  const [vin, setVin] = useState("");
  const [plate, setPlate] = useState("");
  const [km, setKm] = useState("");
  const [make, setMakeRaw] = useState("");
  /** The make as the last disc spells it. After a page reload the disc is read before the list of makes has arrived. */
  const [discMake, setDiscMake] = useState("");
  const listed = !make && discMake ? makes.find((m) => m.toUpperCase() === discMake.toUpperCase()) : undefined;
  if (listed) setMakeRaw(listed); // adjusted while rendering, as soon as the list can name it (#1499)
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  /** What the form was missing at the last press of Order, kept only while the form is unchanged. */
  const [gap, setGap] = useState<{ form: string; title: string; text: string } | null>(null);
  /** A press whose answer was lost and whose order hasn't been found yet. */
  const [unsure, setUnsure] = useState<Attempt | null>(null);
  const ordering = useRef(false);

  /** A new make: no report chosen, and Order waits, until that make's list arrives. */
  const setMake = (m: string) => { setMakeRaw(m); setPick(null); };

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

  // A disc scanned for this form, left for this user on this screen (takeScan, #225). The report picked stays: if the
  // new car's make doesn't offer it, Order asks for a report.
  const form = useRef({ vin, plate, km, make });
  useEffect(() => { form.current = { vin, plate, km, make }; });
  useFocusEffect(useCallback(() => {
    let live = true;
    takeScannedDisc(owner).then((d) => {
      if (!live || !d) return;
      const next = afterDisc(form.current, { ...d, make: "" });
      setVin(next.vin);
      setPlate(next.plate);
      setKm(next.km);
      setMakeRaw(next.make);
      setDiscMake((was) => d.make || (next.sameCar ? was : ""));
      if (!next.sameCar) setFailed(null); // it was about the car before
    }).catch(reportCaught("read the scanned licence disc"));
    return () => { live = false; };
  }, [owner]));

  const ready = !!make && avail?.make === make && !avail.failed;
  const reports = ready ? avail!.list : [];

  const clearForm = () => { setVin(""); setPlate(""); setKm(""); setMakeRaw(""); setDiscMake(""); setPick(null); };
  const formKey = [vin, plate, km, make, pick].join("|");

  /** The server has an order for the press: say its real state, and the form starts afresh (the list shows it). A form
   *  that holds another car by now, its disc scanned while the answer was missing, stays as it is, and what is said
   *  names the car it is about (#1499). */
  const settle = (o: Order, said: (text: string) => string, sameCar: boolean) => {
    setUnsure(null);
    orders.reload();
    const out = outcomeOf(o);
    if ("failed" in out) { setFailed(said(out.failed)); return; }
    toast.success(said(ownershipMessage(o) ?? (out.done === "pending" ? "Ordered. It appears in the list as Processing and we'll notify you when it's ready." : "Ready. Open it from the list.")));
    if (!sameCar) return;
    clearForm();
    onOrdered?.();
  };

  /** Send the press, or look it up by its key, and show where it ended: the order's real state, a refusal under the
   * form (role alert) in the server's own words (#509), or unsure (Check again / Try again keep its key and payload). */
  const run = async (a: Attempt, step: (a: Attempt) => Promise<Outcome>) => {
    if (ordering.current) return;
    ordering.current = true;
    setBusy(true);
    setFailed(null);
    try {
      const out = await step(a);
      const sameCar = typedVin(form.current.vin) === a.body.vin;
      const said = (text: string) => (sameCar ? text : `VIN ${a.body.vin}: ${text}`);
      if ("order" in out) settle(out.order, said, sameCar);
      else if ("refused" in out) { setUnsure(null); setFailed(said(out.refused[1])); }
      else setUnsure(a);
    } finally {
      ordering.current = false;
      setBusy(false);
    }
  };
  const send = (a: Attempt) => run(a, sendAttempt);
  const lookUp = (a: Attempt) => run(a, findAttempt);

  const order = () => {
    if (unsure) return;
    const g = missing({ vin, make, pick, plate, km, reports });
    setGap(g ? { form: formKey, title: g[0], text: g[1] } : null);
    if (g) return;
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
    orders: orders.data ?? [], makes, makesLoading: makeList.loading, makesError: makeList.error, retryMakes: makeList.reload,
    reports, reportsLoading: !!make && avail?.make !== make,
    reportsFailed: !!make && avail?.make === make && !!avail.failed, retryReports: () => { setAvail(null); setTries((n) => n + 1); },
    vin, setVin, plate, setPlate, km, setKm, make, setMake, pick, setPick, busy, failed,
    gap: gap && gap.form === formKey ? gap : null,
    canOrder: !busy && !unsure && ready && reports.some((r) => r.id === pick),
    unsure: !!unsure, checkAgain: () => unsure && lookUp(unsure), tryAgain: () => unsure && send(unsure),
    order,
    scan: () => router.push({ pathname: "/(app)/scan", params: { returnPath: "vinReports" } } as never),
    openId: (typeof orderId === "string" && orderId) || null,
    open: (id: string) => router.setParams({ orderId: id } as never),
    close: () => router.setParams({ orderId: undefined } as never),
  };
}

export type VinReports = ReturnType<typeof useVinReports>;
