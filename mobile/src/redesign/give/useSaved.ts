/** Saved Give cover searches (#6a sidebar; step 4c): list, save, alerts on/off, delete, apply. */
import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { alertsLabel, filtersOn, isNew, matches, NO_FILTERS, REPORT_FILTERS, type Filters, type GiveCar } from "./filters";

export type Channel = "Push" | "Email" | "WhatsApp";
export type Saved = { id: string; name: string; filters: Filters; channels: Channel[]; alerts: boolean };

/** The filters a search is saved with (the sidebar's, without "new arrivals only", which is about this visit). */
const key = (f: Filters) => JSON.stringify({ ...NO_FILTERS, ...f, newOnly: false, q: f.q.trim(), make: [...f.make].sort(), mil: [...f.mil].sort() });

/** The prototype's automatic name: "Toyota · SUV · Automatic · from 2018 · “polo”", or "My search". */
export const autoName = (f: Filters) =>
  [...f.make, f.body, f.trans, f.fuel, f.cond, f.prov, REPORT_FILTERS.find(option => option.value === f.reports)?.label,
    f.y0 != null ? `from ${f.y0}` : null, f.q.trim() ? `“${f.q.trim()}”` : null]
    .filter(Boolean).join(" · ") || "My search";

export function useSaved(current: Filters, waiting: GiveCar[], lastVisit: string | null, partial = false) {
  const [rows, setRows] = useState<Saved[]>([]);
  /** Why WhatsApp can't reach this dealer; null: it can. Undefined until the server says, and not offered till then. */
  const [whatsappOff, setWhatsappOff] = useState<string | null>();
  useEffect(() => {
    let live = true;
    apiFetch("/api/cover/saved-searches").then((r: any) => {
      if (live) { setRows(r?.saved_searches ?? []); setWhatsappOff(r?.whatsapp_off); }
    }).catch(() => {});  // silent-ok: apiFetch reports a failed request; the list stays empty
    return () => { live = false; };
  }, []);
  const cur = key(current);
  const meta = (s: Saved) => {
    const alerts = alertsLabel(s.alerts, s.channels, whatsappOff);
    if (partial) return alerts;
    const f = { ...NO_FILTERS, ...s.filters };
    const hits = waiting.filter((c) => matches(c, f, lastVisit));
    const fresh = hits.filter((c) => isNew(c, lastVisit)).length;
    return `${hits.length} car${hits.length === 1 ? "" : "s"}${fresh ? ` · ${fresh} new` : ""} · ${alerts}`;
  };
  // One save at a time: a second tap lands before the button re-renders off (#1499).
  const flight = useRef(false);
  const [saving, setSaving] = useState(false);
  const save = useCallback(async (name: string, channels: Channel[]) => {
    if (flight.current) return false;
    flight.current = true;
    setSaving(true);
    try {
      const r = await apiFetch("/api/cover/saved-searches", { method: "POST", body: JSON.stringify({ name, filters: { ...current, newOnly: undefined }, channels }) });
      setRows((x) => [...x.filter((s) => s.id !== r.saved_search.id), r.saved_search]);
      return true;
    } catch (e: any) {
      toast.error("Couldn't save the search", e);
      return false;
    } finally {
      flight.current = false;
      setSaving(false);
    }
  }, [current]);
  const patch = async (id: string, body: Partial<Saved>) => {
    try {
      const r = await apiFetch(`/api/cover/saved-searches/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      setRows((x) => x.map((s) => (s.id === id ? r.saved_search : s)));
      return true;
    } catch (e: any) {
      toast.error("Couldn't change the search", e);
      return false;
    }
  };
  const remove = async (id: string) => {
    try {
      await apiFetch(`/api/cover/saved-searches/${id}`, { method: "DELETE" });
      setRows((x) => x.filter((s) => s.id !== id));
    } catch (e: any) {
      toast.error("Couldn't delete the search", e);
    }
  };
  /** A matching car for "Preview an alert": the first saved search with alerts on that matches one. */
  const preview = () => {
    for (const s of rows.filter((x) => x.alerts).concat(rows.filter((x) => !x.alerts))) {
      const car = waiting.find((c) => matches(c, { ...NO_FILTERS, ...s.filters }, lastVisit));
      if (car) return { s, car };
    }
    return null;
  };
  return {
    rows, meta, save, saving, remove, whatsappOff,
    isCurrent: (s: Saved) => key({ ...NO_FILTERS, ...s.filters }) === cur,
    toggle: (s: Saved) => patch(s.id, { alerts: !s.alerts }),
    /** A saved search's name and channels, corrected (#1613). True once saved. */
    edit: (id: string, name: string, channels: Channel[]) => patch(id, { name, channels }),
    canSave: filtersOn(current) > 0 && !rows.some((s) => key({ ...NO_FILTERS, ...s.filters }) === cur),
    hint: filtersOn(current) === 0 ? "Set a filter or search first" : rows.some((s) => key({ ...NO_FILTERS, ...s.filters }) === cur) ? "This search is already saved" : "",
    preview,
  };
}

export type SavedApi = ReturnType<typeof useSaved>;
