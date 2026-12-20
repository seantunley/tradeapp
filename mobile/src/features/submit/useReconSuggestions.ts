/** Session-only suggestions. The existing inspection and draft keep only accepted amounts. */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { panelConditions, type MarkedPanel } from "./options";
import type { SubmitVehicleVM } from "./useSubmitVehicle";

type Basis = {
  pricing?: "local";
  paint?: "standard" | "metallic" | "pearl";
  parts?: "original" | "alternative";
  repairer?: "approved" | "independent";
  tyre_size?: string;
};
type Work = Record<string, { states: string; operation: string }>;
export type CostLine = {
  market?: boolean; provisional?: boolean; guide?: boolean;
  panel: string; operation: string | null; label: string; samples: number;
  low: number | null; high: number | null; amount: number | null;
  source: string; as_of: string | null; confidence: string; reason: string;
  options: { key: string; label: string }[];
};
type Estimate = {
  lines: CostLine[]; repairer: string; checks: string[]; photo_available?: boolean;
  search_required?: boolean;
  research: "unavailable" | "available" | "pending" | "review" | "ready" | "empty" | "local";
};
type Result = { key: string; data?: Estimate; error?: boolean; busy?: boolean };

export function priced(line: CostLine): line is CostLine & { amount: number; low: number; high: number } {
  const { low, amount, high } = line;
  return low != null && amount != null && high != null && [low, amount, high].every(Number.isSafeInteger)
    && low > 0 && low <= amount && amount <= high && high <= 10_000_000;
}

// A single operation prices all damage on the same part. Never infer damage
// from an old paint reading or submit photos, private notes, VIN or registration.
export function pendingRepairs(marks: MarkedPanel[], work: Work) {
  const seen = new Set(marks.filter(mark => mark.recon_zar != null).map(mark => mark.panel));
  return marks.flatMap(mark => {
    const { panel } = mark;
    if (seen.has(panel)) return [];
    seen.add(panel);
    const states = panelConditions(mark);
    if (!states.length || states.includes("No issues found")) return [];
    const selected = work[panel];
    return [{ panel, states, operation: selected?.states === states.join("|") ? selected.operation : undefined }];
  });
}

export function useReconSuggestions(vm: SubmitVehicleVM, dealership: string | null, enabled: boolean) {
  const generation = useSyncExternalStore(subscribeAuthGeneration, authGeneration, authGeneration);
  const epoch = vm.formEpoch?.current;
  const scope = JSON.stringify([generation, dealership, epoch, vm.make, vm.model, vm.derivative, vm.yearRegistered, vm.yearOfProduction]);
  const [prefs, setPrefs] = useState<{ scope: string; basis: Basis; work: Work }>({ scope, basis: {}, work: {} });
  const { basis, work } = prefs.scope === scope ? prefs : { basis: {} as Basis, work: {} as Work };
  const active = enabled && !!dealership && !vm.unseen && !!vm.make?.trim() && !!vm.model?.trim();
  const marks = active ? pendingRepairs(vm.markedPanels, work) : [];
  const mileage = vm.mileage?.replace(/\D/g, "");
  const body = active ? JSON.stringify({
    vehicle: {
      make: vm.make, model: vm.model, derivative: vm.derivative, body_type: vm.bodyType,
      year: vm.yearOfProduction ?? vm.yearRegistered,
      mileage: mileage ? Number(mileage) : null, warranty: vm.factoryWarrantyStatus,
      maintenance: vm.maintenancePlanStatus, service: vm.servicePlanStatus,
      ...basis, tyre_size: basis.tyre_size?.trim() || undefined,
    },
    marks,
  }) : "";
  const key = scope + body;
  const [result, setResult] = useState<Result>();
  const send = useRef<((research: boolean) => void) | null>(null);
  const { formEpoch } = vm;
  useEffect(() => {
    if (!body) return;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    let batches = 0;
    let sending = false;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && authGeneration() === generation && formEpoch?.current === epoch;
    const load = async (research: boolean, poll = false) => {
      if (!current() || sending) return;
      clearTimeout(timer);
      sending = true;
      if (!poll) {
        tries = 0;
        setResult(prev => ({ key, busy: true, data: prev?.key === key ? prev.data : undefined }));
      }
      try {
        const data: Estimate = await apiFetch(research ? "/api/recon/research" : "/api/recon/estimate", {
          method: "POST", body, signal: controller.signal, generation,
          headers: dealership ? { "X-Dealership-Id": dealership } : {},
        });
        if (!current()) return;
        if (!Array.isArray(data?.lines) || !Array.isArray(data.checks)) throw new Error("Missing recon result");
        // 2+4+6+8 seconds, then eight 10-second reads cover the 95-second worker deadline.
        const retry = data.research === "pending" && tries++ < 12;
        // Wait for editing to settle. Only claim missing repair work, never photos or checks alone.
        const search = !research && data.search_required && data.research === "available" && batches < 3;
        setResult({ key, data, busy: retry || !!search });
        if (retry) timer = setTimeout(() => void load(false, true), Math.min(10000, 2000 * tries));
        else if (search) timer = setTimeout(() => { batches++; void load(true); }, 1200);
      } catch {
        if (current()) setResult(prev => ({ key, error: true, data: prev?.key === key ? prev.data : undefined }));
      } finally { sending = false; }
    };
    send.current = load;
    timer = setTimeout(() => void load(false), 450);
    return () => { controller.abort(); clearTimeout(timer); send.current = null; };
  }, [body, dealership, epoch, formEpoch, generation, key]);

  const answer = result?.key === key && active ? result : null;
  const waiting = answer?.busy && (answer.data?.search_required || answer.data?.research === "pending");
  // Avoid offering a fallback that could change under the dealer's finger as the search finishes.
  const available = answer?.data?.lines.filter(line => marks.some(mark => mark.panel === line.panel))
    .map(line => waiting && line.operation && !line.market && (line.operation !== "tyre_replace" || basis.tyre_size?.trim())
      ? { ...line, amount: null, reason: "Checking market prices…" } : line) ?? [];
  const committedKey = useRef("");
  useLayoutEffect(() => {
    committedKey.current = key;
    return () => { committedKey.current = ""; };
  }, [key]);
  const apply = (lines: CostLine[]) => {
    if (vm.savingDraft || vm.submitting) return;
    if (generation !== authGeneration() || committedKey.current !== key || formEpoch?.current !== epoch) return;
    const byPart = new Map(lines.filter(priced).map(line => [line.panel, line.amount]));
    // An edit or reviewed voice finding in the same tick wins over an old tap.
    vm.setMarkedPanels(current => current !== vm.markedPanels ? current : current.map((mark, i) => {
      const amount = byPart.get(mark.panel);
      return amount && mark.recon_zar == null && i === current.findIndex(m => m.panel === mark.panel)
        ? { ...mark, recon_zar: amount } : mark;
    }));
  };
  return {
    active, basis, dealership, generation, vm, data: answer?.data, error: answer?.error,
    busy: active && (!answer || !!answer.busy), lines: available, marks, apply,
    read: () => send.current?.(false), research: () => send.current?.(true),
    change: (patch: Basis) => setPrefs({ scope, basis: { ...basis, ...patch }, work }),
    choose: (panel: string, operation: string) => {
      const mark = marks.find(item => item.panel === panel);
      if (mark) setPrefs({ scope, basis, work: { ...work, [panel]: { states: mark.states.join("|"), operation } } });
    },
  };
}

export type ReconSuggestions = ReturnType<typeof useReconSuggestions>;
