/**
 * Give cover 1g / 1h (#193): the three queues (waiting, given, declined), the car in focus with the full detail a cover
 * dealer may see, a draft number per car, and giving or declining. Giving or declining moves the car to that tab and
 * selects the next waiting car. Endpoints are the existing ones (routes/cover.py); the first cover on a car costs R10.
 */
import { useCallback, useState } from "react";
import { apiFetch } from "@/src/api";
import { toast } from "@/src/components/feedback/toast";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";

export type GiveTab = "waiting" | "given" | "declined";
type Lists = Record<GiveTab, any[]>;
const EMPTY: Lists = { waiting: [], given: [], declined: [] };

export function useGiveCover() {
  const [lists, setLists] = useState<Lists>(EMPTY);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<GiveTab>("waiting");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ id: string; sub: any; myCover: any; costZar: number } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, number | null>>({});
  const [busy, setBusy] = useState<null | "give" | "decline" | "undo">(null);
  const [version, setVersion] = useState(0);

  const request = useCallback(async () => {
    void version; // a new version reloads
    const [w, g, d] = await Promise.all([apiFetch("/api/cover/submissions"), apiFetch("/api/cover/mine"),
      apiFetch("/api/cover/declined-submissions")]);
    return { waiting: w?.submissions || [], given: g?.submissions || [], declined: d?.submissions || [] } as Lists;
  }, [version]);
  const loading = useLoadOnOpen(request, {
    apply: (l) => {
      setLists(l);
      setLoadError(null);
      setSelectedId((cur) => cur && [...l.waiting, ...l.given, ...l.declined].some((s) => s.id === cur) ? cur : l.waiting[0]?.id ?? null);
    },
    fail: (e) => setLoadError(e?.message || "We couldn't load the cover queue."),
  });

  const detailRequest = useCallback(async () => {
    if (!selectedId) return null;
    const r = await apiFetch(`/api/cover/submissions/${selectedId}`);
    return { id: selectedId, sub: r?.submission, myCover: r?.my_cover, costZar: r?.cover_cost_zar ?? 10 };
  }, [selectedId]);
  useLoadOnOpen(detailRequest, { apply: (d) => setDetail(d), fail: () => setDetail(null) });

  const focus = detail && detail.id === selectedId ? detail : null;
  const value = selectedId ? (drafts[selectedId] !== undefined ? drafts[selectedId] : focus?.myCover?.price_zar ?? null) : null;
  const setValue = (v: number | null) => selectedId && setDrafts((d) => ({ ...d, [selectedId]: v }));
  const nextWaiting = () => lists.waiting.find((s) => s.id !== selectedId)?.id ?? null;

  const run = async (kind: "give" | "decline" | "undo", call: () => Promise<unknown>, ok: string, moveTo: GiveTab | null) => {
    setBusy(kind);
    try {
      await call();
      toast.success(ok);
      if (moveTo) setSelectedId(nextWaiting());
      setVersion((v) => v + 1);
    } catch (e) {
      toast.error("That didn't go through", e);
    } finally {
      setBusy(null);
    }
  };

  return {
    lists, loading, loadError, tab, setTab, selectedId, select: setSelectedId, focus, value, setValue, busy,
    /** `price`: the phone gives the number it shows, which starts at the trade value before any step. */
    give: (price: number | null = value) => selectedId && price && run("give", () => apiFetch(`/api/submissions/${selectedId}/covers`, {
      method: "POST", body: JSON.stringify({ price_zar: price }) }), "Cover given. The dealer sees your number.", "given"),
    decline: () => selectedId && run("decline", () => apiFetch(`/api/cover/submissions/${selectedId}/decline`, { method: "POST" }),
      "Car declined.", "declined"),
    restore: (id: string) => run("undo", () => apiFetch(`/api/cover/submissions/${id}/decline`, { method: "DELETE" }),
      "Back in your queue.", null),
  };
}

export type GiveCover = ReturnType<typeof useGiveCover>;
