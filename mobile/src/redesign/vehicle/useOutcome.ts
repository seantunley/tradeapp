/** The outcome draft and its saving (README §5), shared by the desktop card and the phone sheet. */
import { useCallback, useMemo, useState } from "react";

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

  const patch = useCallback(async (body: object, after?: () => void) => {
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
      setSaving(false);
    }
  }, [subId, setSub, reloadCovers]);

  return {
    draft,
    setDraft: (p: Partial<Draft>) => setDraftState((d) => ({ ...d, ...p })),
    options,
    ...resolved,
    saving,
    /** Decline one cover while the deal is open (#442): its dealer is told, and may give another price. */
    decline: async (c: Cover) => {
      const asked = authGeneration();
      const ok = await dialog.confirm({
        title: "Decline this cover?",
        message: `${c.agent_name || "The dealer"} is told, and can give you another price while the deal is open.`,
        confirmLabel: "Decline", destructive: true,
      });
      if (!ok) return false;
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
        setSaving(false);
        reloadCovers?.();
      }
    },
    /** Record a ready-made draft at once (Covers received: Accept and Decline all). */
    record: (d: Draft) => patch(outcomeBody(d, options), () => setDraftState(EMPTY_DRAFT)),
    save: () => patch(outcomeBody(draft, options), () => setDraftState(EMPTY_DRAFT)),
    reopen: () => patch({ done: null }, () => setDraftState(EMPTY_DRAFT)),
    saveBuyIn: (n: number | null) => patch({ purchase_price_zar: n }),
  };
}

export type Outcome = ReturnType<typeof useOutcome>;
