/** Session-only suggestions. The existing inspection and draft keep only accepted amounts. */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiFetch } from "@/src/api";
import { authGeneration, subscribeAuthGeneration } from "@/src/context/authGeneration";
import { isOtherPart, panelConditions, type MarkedPanel } from "./options";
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
  learned?: boolean; network?: boolean; indicative?: boolean; search_pending?: boolean;
  panel: string; operation: string | null; label: string; samples: number;
  low: number | null; high: number | null; amount: number | null;
  source: string; as_of: string | null; confidence: string; reason: string;
  options: { key: string; label: string }[];
};
type Estimate = {
  lines: CostLine[]; repairer: string; checks: string[]; photo_available?: boolean;
  pending_ids?: string[];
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
    // Uncatalogued items have no safe rate or comparable repair. Keep their manual costs only.
    if (seen.has(panel) || isOtherPart(panel)) return [];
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
  const session = JSON.stringify([generation, dealership, epoch]);
  const scope = JSON.stringify([session, vm.make, vm.model, vm.derivative, vm.yearRegistered, vm.yearOfProduction]);
  const [prefs, setPrefs] = useState({ scope, session, basis: {} as Basis, work: {} as Work });
  // Correcting the vehicle can invalidate part choices, but must never opt the dealer back in.
  const { basis, work } = prefs.scope === scope ? prefs :
    { basis: { pricing: prefs.session === session ? prefs.basis.pricing : undefined } as Basis, work: {} as Work };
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
  if (result && result.key !== key) setResult(undefined);
  const send = useRef<((research: boolean) => void) | null>(null);
  const previous = useRef<{ scope: string; basis: string; requests: Set<string> } | null>(null);
  // Committing free text may refresh local evidence, never authorise a paid search.
  const basisKey = JSON.stringify([basis.pricing, basis.paint, basis.parts, basis.repairer]);
  const { formEpoch } = vm;
  const answer = result?.key === key && active ? result : null;
  const committed = useRef<{ key: string; data?: Estimate } | null>(null);
  useLayoutEffect(() => {
    committed.current = { key, data: answer?.data };
    return () => { committed.current = null; };
  }, [key, answer?.data]);
  useEffect(() => {
    if (!body) { previous.current = null; return; }
    // Opening a draft or returning to the wizard only reads existing evidence. A
    // changed finding or a pricing choice may start one bounded series of searches.
    const prior = previous.current;
    const requests = (JSON.parse(body).marks as unknown[]).map(mark => JSON.stringify(mark));
    const snapshot = { scope, basis: basisKey, requests: new Set(requests) };
    const canSearch = basis.pricing !== "local" && requests.length > 0;
    let auto = canSearch && prior?.scope === scope &&
      (prior.basis !== basisKey || requests.some(request => !prior.requests.has(request)));
    // Until a claim starts, accepting an unrelated price must not strand the new finding.
    if (!auto) previous.current = snapshot;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    let batches = 0;
    let sending = false;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && committed.current?.key === key
      && authGeneration() === generation && formEpoch?.current === epoch;
    const load = async (research: boolean, pending?: Estimate) => {
      if (!current() || sending) return;
      if (research) previous.current = snapshot;
      clearTimeout(timer);
      sending = true;
      if (!pending) {
        tries = 0;
        setResult(prev => ({ key, busy: true, data: prev?.key === key ? prev.data : undefined }));
      }
      try {
        const request: RequestInit & { generation: number } = {
          method: "POST", signal: controller.signal, generation,
          headers: dealership ? { "X-Dealership-Id": dealership } : {},
        };
        if (pending) {
          const status = await apiFetch("/api/recon/status", {
            ...request, body: JSON.stringify({ ids: pending.pending_ids }),
          });
          if (!current()) return;
          if (typeof status?.pending !== "boolean") throw new Error("Missing research status");
          if (status.pending) {
            schedule(pending);
            return;
          }
        }
        const data: Estimate = await apiFetch(research ? "/api/recon/research" : "/api/recon/estimate", {
          ...request, body,
        });
        if (!current()) return;
        if (!Array.isArray(data?.lines) || !Array.isArray(data.checks)) throw new Error("Missing recon result");
        if (data.research === "pending") {
          schedule(data);
          return;
        }
        // Wait for editing to settle. Only claim missing repair work, never photos or checks alone.
        const search = auto && !research && data.search_required && data.research === "available" && batches < 3;
        if (!search) previous.current = snapshot;
        setResult({ key, data, busy: !!search });
        if (search) timer = setTimeout(() => { batches++; void load(true); }, 1200);
      } catch {
        if (current()) {
          previous.current = snapshot;
          setResult(prev => ({ key, error: true, data: prev?.key === key ? prev.data : undefined }));
        }
      } finally { sending = false; }
    };
    // 2+4+6+8 seconds, then eight 10-second reads cover the 95-second deadline.
    // A missing id list (older API) leaves the manual read button available.
    function schedule(data: Estimate) {
      const retry = !!data.pending_ids?.length && tries < 12;
      if (!retry) previous.current = snapshot;
      setResult(prev => retry && prev?.data === data && prev.busy ? prev : { key, data, busy: retry });
      if (retry) timer = setTimeout(() => void load(false, data), Math.min(10000, 2000 * ++tries));
    }
    send.current = research => {
      if (sending || (research && basis.pricing === "local")) return;
      // Manual retry/check buttons must remain read-only, even after a failed claim.
      auto = canSearch && research;
      batches = research ? 1 : 0;
      void load(research);
    };
    timer = setTimeout(() => void load(false), 450);
    return () => { controller.abort(); clearTimeout(timer); send.current = null; };
  }, [body, basis.pricing, basisKey, dealership, epoch, formEpoch, generation, key, scope]);

  const waiting = answer?.busy && (answer.data?.search_required || answer.data?.research === "pending");
  // One slow lookup must not hide completed work for the other marked parts.
  const available = answer?.data?.lines.filter(line => marks.some(mark => mark.panel === line.panel))
    .map(line => waiting && line.search_pending && !line.learned && !line.network && !line.market
      ? { ...line, amount: null, reason: "Checking market prices…" } : line) ?? [];
  const apply = (lines: CostLine[]) => {
    if (vm.savingDraft || vm.submitting) return;
    if (generation !== authGeneration() || committed.current?.key !== key
        || committed.current.data !== answer?.data || formEpoch?.current !== epoch) return;
    const byPart = new Map(lines.filter(priced).map(line => [line.panel, line.amount]));
    // An edit or reviewed voice finding in the same tick wins over an old tap.
    vm.setMarkedPanels(current => current !== vm.markedPanels ? current : current.map((mark, i) => {
      const amount = byPart.get(mark.panel);
      return amount && mark.recon_zar == null && i === current.findIndex(m => m.panel === mark.panel)
        ? { ...mark, recon_zar: amount } : mark;
    }));
  };
  return {
    active, basis, scope, dealership, generation, vm, data: answer?.data, error: answer?.error,
    busy: active && (!answer || !!answer.busy), lines: available, marks, apply,
    read: () => { if (committed.current?.key === key) send.current?.(false); },
    research: () => { if (committed.current?.key === key) send.current?.(true); },
    change: (patch: Basis) => setPrefs({ scope, session, basis: { ...basis, ...patch }, work }),
    choose: (panel: string, operation: string) => {
      const mark = marks.find(item => item.panel === panel);
      if (mark) setPrefs({ scope, session, basis, work: { ...work, [panel]: { states: mark.states.join("|"), operation } } });
    },
  };
}

export type ReconSuggestions = ReturnType<typeof useReconSuggestions>;
