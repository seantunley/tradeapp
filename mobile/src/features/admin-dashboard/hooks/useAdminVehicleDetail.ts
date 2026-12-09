import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { authGeneration } from "@/src/context/authGeneration";
import type { CoverOffer } from "../cockpitTypes";
import type { SubmissionFull } from "../types";
import { useMountedDetailLease } from "@/src/redesign/useMountedDetailLease";
import { READ_MAX_AGE_MS } from "@/src/redesign/sessionReadStore";
import { adminVehicleRequests, isDetailDenial, mergeAdminVehicle } from "./adminVehicleRequests";

type Selection = { scope: string; generation: number; id: string | null };
type Grant = { selection: Selection };
type Detail = { selection: Selection; grant: Grant; at: number; record: SubmissionFull;
  media: any; matches: any[]; covers: CoverOffer[]; optionalFailed: boolean };
type Flight = { selection: Selection; controller: AbortController; task: Promise<void> };
const EMPTY_MATCHES: any[] = [];
const EMPTY_COVERS: CoverOffer[] = [];

/** Mounted, authoritative detail only. No shared full-record or media cache.
 * Selection objects distinguish A -> B -> A even in one session. A permission
 * fence destroys the grant immediately, including callbacks from old actions.
 */
export function useAdminVehicleDetail(scope: string, generation: number, id: string | null, leaseEnabled: boolean) {
  const selection = useMemo<Selection>(() => ({ scope, generation, id }), [scope, generation, id]);
  const active = useRef<Selection | null>(null);
  const flight = useRef<Flight | null>(null);
  const grant = useRef<Grant | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<{ selection: Selection; message: string } | null>(null);
  const [compare, setCompare] = useState<Grant | null>(null);
  const opened = useRef({ scope: "", ids: new Set<string>() });

  useLayoutEffect(() => {
    active.current = selection;
    if (opened.current.scope !== scope) opened.current = { scope, ids: new Set() };
    return () => {
      if (active.current === selection) active.current = null;
      if (flight.current?.selection === selection) {
        flight.current.controller.abort();
        flight.current = null;
      }
      grant.current = null;
    };
  }, [selection, scope]);

  const clear = useCallback((message = "Access must be rechecked.") => {
    if (active.current !== selection) return;
    grant.current = null;
    flight.current?.controller.abort();
    flight.current = null;
    setDetail(null);
    setCompare(null);
    setError({ selection, message });
  }, [selection]);

  const load = useCallback((refresh = false): Promise<void> => {
    if (!selection.id || active.current !== selection || generation !== authGeneration()) return Promise.resolve();
    if (flight.current?.selection === selection) return flight.current.task;
    const controller = new AbortController();
    const started = Date.now();
    const req = adminVehicleRequests(selection.id, generation, controller.signal, refresh);
    const current = () => active.current === selection && !controller.signal.aborted && generation === authGeneration();
    const ticket: Flight = { selection, controller, task: Promise.resolve() };
    flight.current = ticket;
    ticket.task = req.record().then(async record => {
      if (!current()) return;
      // A response older than its hard deadline is not an authorization renewal.
      if (leaseEnabled && Date.now() - started >= READ_MAX_AGE_MS) { clear(); return; }
      const accepted = grant.current ?? { selection };
      grant.current = accepted;
      setError(null);
      setDetail(previous => ({
        selection, grant: accepted, at: started, record,
        media: previous?.grant === accepted ? previous.media : null,
        matches: previous?.grant === accepted ? previous.matches : [],
        covers: previous?.grant === accepted ? previous.covers : [],
        optionalFailed: false,
      }));
      const apply = (patch: Partial<Pick<Detail, "media" | "matches" | "covers" | "optionalFailed">>) => {
        if (!current() || grant.current !== accepted) return;
        setDetail(prev => prev?.grant === accepted ? { ...prev, ...patch } : prev);
      };
      const optionalError = (e: unknown) => {
        if (!current()) return;
        if (isDetailDenial(e)) clear("Vehicle access is no longer available.");
        else apply({ optionalFailed: true });
      };
      // The authorized core has already been published. Optional data cannot
      // make a slow VIN, photo or cover endpoint hold back the primary screen.
      await Promise.allSettled([
        req.media().then(media => apply({ media }), optionalError),
        req.vin().then(matches => {
          apply({ matches });
          if (current() && grant.current === accepted && matches.length && selection.id &&
              !opened.current.ids.has(selection.id)) {
            opened.current.ids.add(selection.id);
            setCompare(accepted);
          }
        }, optionalError),
        req.covers().then(covers => apply({ covers }), optionalError),
      ]);
    }).catch(e => {
      if (!current()) return;
      if (isDetailDenial(e)) clear("Vehicle access is no longer available.");
      else setError({ selection, message: "Vehicle details could not be refreshed." });
    }).finally(() => { if (flight.current === ticket) flight.current = null; });
    return ticket.task;
  }, [selection, generation, leaseEnabled, clear]);

  useEffect(() => { void load(); }, [load]);
  const shown = detail?.selection === selection ? detail : null;
  const failure = error?.selection === selection ? error.message : null;
  useMountedDetailLease(leaseEnabled, id ? JSON.stringify([scope, generation, id]) : null,
    shown?.at ?? null, () => { void load(true); }, clear);
  const selected = useMemo(() => shown ? mergeAdminVehicle(shown.record, shown.media) : null, [shown]);
  // Capture the grant in the handler, rather than reading a newer grant when a
  // POST/confirmation eventually resolves. A late action cannot resurrect data.
  const authorized = shown?.grant;
  const isDetailCurrent = useCallback(() => !!authorized && grant.current === authorized &&
    active.current === selection && generation === authGeneration(), [authorized, selection, generation]);
  const setSelected = useCallback((value: SubmissionFull | null) => {
    if (!isDetailCurrent() || (value && value.id !== selection.id)) return;
    if (!value) { clear(); return; }
    setDetail(prev => prev && authorized && prev.grant === authorized ? { ...prev, record: value } : prev);
  }, [isDetailCurrent, authorized, selection, clear]);
  const setVinMatches = useCallback((value: any[]) => {
    if (isDetailCurrent()) setDetail(prev => prev && authorized && prev.grant === authorized ? { ...prev, matches: value } : prev);
  }, [isDetailCurrent, authorized]);
  const setCoverOffers = useCallback((value: CoverOffer[]) => {
    if (isDetailCurrent()) setDetail(prev => prev && authorized && prev.grant === authorized ? { ...prev, covers: value } : prev);
  }, [isDetailCurrent, authorized]);
  const setVinCompareOpen = useCallback((open: boolean) => {
    if (isDetailCurrent()) setCompare(open ? authorized! : null);
  }, [isDetailCurrent, authorized]);
  return {
    selected, setSelected, isDetailCurrent,
    vinMatches: shown?.matches ?? EMPTY_MATCHES, setVinMatches,
    coverOffers: shown?.covers ?? EMPTY_COVERS, setCoverOffers,
    vinCompareOpen: !!shown && compare === shown.grant && shown.matches.length > 0, setVinCompareOpen,
    detailError: failure, detailOptionalFailed: shown?.optionalFailed ?? false,
    detailLoading: !!id && !selected && !failure,
    loadSelected: () => load(true),
  };
}
