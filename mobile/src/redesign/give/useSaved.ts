/** Saved Give cover searches (#6a sidebar; step 4c): list, save, alerts on/off, delete, apply. */
import { useEffect, useLayoutEffect, useMemo, useState } from "react";

import { apiFetch } from "@/src/api";
import { authGeneration } from "@/src/context/authGeneration";
import { useReadScope } from "../useSessionLists";
import { toast } from "@/src/components/feedback/toast";
import { alertsLabel, filtersOn, isNew, matches, NO_FILTERS, type Filters, type GiveCar } from "./filters";

export type Channel = "Push" | "Email" | "WhatsApp";
export type Saved = { id: string; name: string; filters: Filters; channels: Channel[]; alerts: boolean };

/** The filters a search is saved with (the sidebar's, without "new arrivals only", which is about this visit). */
const key = (f: Filters) => JSON.stringify({ ...NO_FILTERS, ...f, newOnly: false, q: f.q.trim(), make: [...f.make].sort(), mil: [...f.mil].sort() });

/** The prototype's automatic name: "Toyota · SUV · Automatic · from 2018 · “polo”", or "My search". */
export const autoName = (f: Filters) =>
  [...f.make, f.body, f.trans, f.fuel, f.cond, f.prov, f.y0 != null ? `from ${f.y0}` : null, f.q.trim() ? `“${f.q.trim()}”` : null]
    .filter(Boolean).join(" · ") || "My search";

/** Mutable controller, not React render state; publish immutable snapshots on confirmation. */
class SavedSession {
  live = false;
  rows: Saved[] = [];
  loaded = false;
  revision = 0;
  private writing = new Set<string>();
  open() { this.live = true; }
  close() { this.live = false; }
  accept(rows: Saved[]) { this.rows = rows; this.loaded = true; }
  replace(rows: Saved[]) { this.rows = rows; }
  begin(id: string) {
    if (!this.loaded || this.writing.has(id)) return false;
    this.writing.add(id);
    this.revision++;
    return true;
  }
  finish(id: string) { this.writing.delete(id); }
}

export function useSaved(current: Filters, waiting: GiveCar[], lastVisit: string | null) {
  const { scope, generation, authenticated } = useReadScope();
  const [state, setState] = useState<{ scope: string; rows: Saved[]; loaded: boolean; error: boolean }>({ scope: "", rows: [], loaded: false, error: false });
  const session = useMemo(() => new SavedSession(), [scope]);
  const live = () => session.live && generation === authGeneration();
  const publish = (error = false) => {
    if (live()) setState({ scope, rows: session.rows, loaded: session.loaded, error });
  };
  useLayoutEffect(() => {
    session.open();
    return () => session.close();
  }, [session]);
  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();
    const revision = session.revision;
    apiFetch("/api/cover/saved-searches", { signal: controller.signal, generation }).then((r: any) => {
      if (!session.live || generation !== authGeneration() || controller.signal.aborted || revision !== session.revision) return;
      if (!Array.isArray(r?.saved_searches)) throw new Error("Invalid saved searches");
      session.accept(r.saved_searches);
      setState({ scope, rows: session.rows, loaded: true, error: false });
    }).catch(() => {
      if (session.live && generation === authGeneration() && !controller.signal.aborted) setState({ scope, rows: [], loaded: false, error: true });
    });
    return () => controller.abort();
  }, [scope, generation, authenticated, session]);
  const rows = state.scope === scope && authenticated ? state.rows : [];
  const loaded = state.scope === scope && state.loaded && authenticated;
  const failed = state.scope === scope && state.error;
  const cur = key(current);
  const meta = (s: Saved) => {
    const f = { ...NO_FILTERS, ...s.filters };
    const hits = waiting.filter((c) => matches(c, f, lastVisit));
    const fresh = hits.filter((c) => isNew(c, lastVisit)).length;
    return `${hits.length} car${hits.length === 1 ? "" : "s"}${fresh ? ` · ${fresh} new` : ""} · ${alertsLabel(s.alerts, s.channels ?? [])}`;
  };
  // Server-confirmed choices. A second press on the same item while it is pending
  // is refused, rather than sending a conflicting write based on stale UI.
  const mutate = async (id: string, action: () => Promise<any>, apply: (r: any) => void, message: string) => {
    if (!live() || !session.begin(id)) return false;
    try {
      const r = await action();
      if (!live()) return false;
      apply(r);
      publish();
      return true;
    } catch (e) {
      if (live()) toast.error(message, e);
      return false;
    } finally {
      session.finish(id);
    }
  };
  const save = async (name: string, channels: Channel[]) => {
    const filterKey = key(current);
    if (session.rows.some((s) => key({ ...NO_FILTERS, ...s.filters }) === filterKey)) return false;
    return mutate("create:" + filterKey,
      () => apiFetch("/api/cover/saved-searches", { method: "POST", generation, body: JSON.stringify({ name, filters: { ...current, newOnly: undefined }, channels }) }),
      (r) => {
        if (!r?.saved_search?.id) throw new Error("Invalid saved search");
        session.replace([...session.rows.filter((s) => s.id !== r.saved_search.id), r.saved_search]);
      }, "Couldn't save the search");
  };
  const toggle = async (s: Saved) => {
    const row = session.rows.find((x) => x.id === s.id);
    if (!row) return false;
    return mutate("row:" + row.id,
      () => apiFetch(`/api/cover/saved-searches/${encodeURIComponent(row.id)}`, { method: "PATCH", generation, body: JSON.stringify({ alerts: !row.alerts }) }),
      (r) => {
        if (r?.saved_search?.id !== row.id) throw new Error("Invalid saved search");
        session.replace(session.rows.map((x) => x.id === row.id ? r.saved_search : x));
      }, "Couldn't change the search");
  };
  const remove = async (id: string) => {
    if (!session.rows.some((s) => s.id === id)) return false;
    return mutate("row:" + id,
      () => apiFetch(`/api/cover/saved-searches/${encodeURIComponent(id)}`, { method: "DELETE", generation }),
      () => { session.replace(session.rows.filter((s) => s.id !== id)); }, "Couldn't delete the search");
  };
  return {
    rows, meta, save, remove,
    isCurrent: (s: Saved) => key({ ...NO_FILTERS, ...s.filters }) === cur,
    toggle,
    canSave: loaded && filtersOn(current) > 0 && !rows.some((s) => key({ ...NO_FILTERS, ...s.filters }) === cur),
    hint: failed ? "Couldn’t load saved searches" : !loaded ? "Checking saved searches…" : filtersOn(current) === 0 ? "Set a filter or search first" : rows.some((s) => key({ ...NO_FILTERS, ...s.filters }) === cur) ? "This search is already saved" : "",
    /** A matching car for "Preview an alert": the first saved search with alerts on that matches one. */
    preview: () => {
      for (const s of rows.filter((x) => x.alerts).concat(rows.filter((x) => !x.alerts))) {
        const car = waiting.find((c) => matches(c, { ...NO_FILTERS, ...s.filters }, lastVisit));
        if (car) return { s, car };
      }
      return null;
    },
  };
}

export type SavedApi = ReturnType<typeof useSaved>;
