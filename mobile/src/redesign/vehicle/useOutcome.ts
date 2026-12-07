/** The outcome draft and its saving (README §5), shared by the desktop card and the phone sheet. */
import { useCallback, useMemo, useRef, useState } from "react";

import { apiFetch } from "@/src/api";
import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { buyerOptions, EMPTY_DRAFT, outcomeBody, resolveDraft, type Cover, type Draft } from "./model";

export function useOutcome(sub: any, setSub: (f: (p: any) => any) => void, covers: Cover[], reloadCovers?: () => void) {
  const [draft, setDraftState] = useState<Draft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const options = useMemo(() => buyerOptions(covers), [covers]);
  const resolved = resolveDraft(draft, options);
  const subId = sub?.id;
  // One save or decline at a time, however it is started (a double tap lands before `saving` re-renders): a ref,
  // set before any await (#443 review).
  const inFlight = useRef(false);

  const patch = useCallback(async (body: object, after?: () => void) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSaving(true);
    try {
      const data = await apiFetch(`/api/submissions/${subId}/deal`, { method: "PATCH", body: JSON.stringify(body) });
      setSub((p: any) => (p ? { ...p, deal: data.deal, deal_profit: data.profit } : p));
      after?.();
      reloadCovers?.();
      return true;
    } catch (e: any) {
      toast.error("Couldn't save", e);
      if (e?.status === 409) reloadCovers?.(); // a cover changed or closed meanwhile: show the current ones (#231)
      return false;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }, [subId, setSub, reloadCovers]);

  return {
    draft,
    // A price typed for the buyer shown by default is pinned to that buyer, so a refresh that changes the default
    // never applies it to someone else (#443 review).
    setDraft: (p: Partial<Draft>) => setDraftState((d) => ({
      ...d,
      ...(p.final !== undefined && !d.buyer && !("buyer" in p) && resolved.chosen ? { buyer: resolved.chosen.key } : {}),
      ...p,
    })),
    options,
    ...resolved,
    saving,
    /** Decline one cover while the deal is open (#442): its dealer is told, and may give another price. */
    decline: async (c: Cover) => {
      if (inFlight.current) return false;
      const asked = authGeneration();
      const ok = await dialog.confirm({
        title: "Decline this cover?",
        message: `${c.agent_name || "The dealer"} is told, and can give you another price while the deal is open.`,
        confirmLabel: "Decline", destructive: true,
      });
      if (!ok || inFlight.current) return false; // the session or another action moved on while asking
      inFlight.current = true;
      setSaving(true);
      try {
        await apiFetch(`/api/submissions/${subId}/covers/${c.id}/decline`, {
          method: "POST", generation: asked,
          body: JSON.stringify({ expected_version: c.updated_at || c.created_at || null }), // as the owner saw it
        });
        setDraftState((d) => (d.buyer === c.id ? EMPTY_DRAFT : d));
        toast.success("Cover declined", `${c.agent_name || "The dealer"} has been told.`);
        return true;
      } catch (e: any) {
        toast.error("Couldn't decline", e);
        return false;
      } finally {
        inFlight.current = false;
        setSaving(false);
        reloadCovers?.();
      }
    },
    /** Record a ready-made draft at once (Covers received: Accept and Decline all). */
    record: (d: Draft) => {
      if (resolveDraft(d, options).canSave) return patch(outcomeBody(d, options), () => setDraftState(EMPTY_DRAFT));
      toast.info("That cover is no longer open", "It was declined, closed or expired. Choose again.");
      reloadCovers?.();
      return Promise.resolve(false);
    },
    save: () => (resolved.canSave ? patch(outcomeBody(draft, options), () => setDraftState(EMPTY_DRAFT)) : Promise.resolve(false)),
    reopen: () => patch({ done: null }, () => setDraftState(EMPTY_DRAFT)),
    saveBuyIn: (n: number | null) => patch({ purchase_price_zar: n }),
  };
}

export type Outcome = ReturnType<typeof useOutcome>;
