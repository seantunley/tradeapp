/** The outcome draft and its saving (README §5), shared by the desktop card and the phone sheet. */
import { useCallback, useMemo, useRef, useState } from "react";
import { useRouter } from "expo-router";

import type { Buyer } from "../ExternalDealers";
import { apiFetch } from "@/src/api";
import { dialog } from "@/src/components/feedback/dialog";
import { toast } from "@/src/components/feedback/toast";
import { authGeneration } from "@/src/context/authGeneration";
import { rand } from "../format";
import { phoneMotion } from "../phoneMotion";
import { offerCompletion } from "./completeOffer";
import { buyerOptions, EMPTY_DRAFT, outcomeBody, resolveDraft, type Cover, type Draft } from "./model";

export function useOutcome(sub: any, setSub: (f: (p: any) => any) => void, covers: Cover[], reloadCovers?: () => void) {
  const [draft, setDraftState] = useState<Draft>(EMPTY_DRAFT);
  const [selection, select] = useState<{ buyer: Buyer; enabled: boolean } | null>(null);
  const outsideVersion = useRef<string | null>(null);
  const evidence = useRef<string | null>(null);
  const [saleReason, setSaleReason] = useState("");
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const undecided = !!sub?.deal?.updated_at && sub.deal.done == null;
  const options = useMemo(() => buyerOptions(covers, undecided), [covers, undecided]);
  const resolved = resolveDraft(draft, options);
  const subId = sub?.id;
  // One save or decline at a time, however it is started (a double tap lands before `saving` re-renders): a ref,
  // set before any await (#443 review).
  const inFlight = useRef(false);
  const router = useRouter();
  const loadedUnseen = sub?.unseen === true && sub?.deal?.done !== true;

  const patch = useCallback(async (body: object, after?: () => void) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSaving(true);
    try {
      const data = await apiFetch(`/api/submissions/${subId}/deal`, { method: "PATCH", body: JSON.stringify(body) });
      setSub((p: any) => (p ? { ...p, deal: data.deal,
        ...("dealer_offer_zar" in body ? { dealer_offer_zar: data.deal.dealer_offer_zar } : {}) } : p));
      after?.();
      if ("done" in body && body.done === true && data.deal?.done === true && phoneMotion()) {
        toast.success("Deal done", undefined, "deal");
      }
      // Not awaited: the deal is saved, and its dialog closes whatever the dealer answers here (#1533).
      if (loadedUnseen && data.deal?.done === true) void offerCompletion(subId, router);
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
  }, [subId, setSub, reloadCovers, loadedUnseen, router]);

  return {
    draft, selection, select, review, setReview, saleReason, setSaleReason,
    reviewEvidence: (revision?: string, reason?: string) => {
      evidence.current = revision ?? null;
      setSaleReason(reason || "");
    },
    reopenOutside: (revision?: string) => patch({ done: null, expected_outside_revision: revision }, () => setDraftState(EMPTY_DRAFT)),
    outsideSale: sub?.deal?.buyer?.kind === "outside" && sub?.deal?.sold === true,
    saveOutside: (send: boolean) => {
      if (!saleReason || !resolved.canSave || resolved.chosen?.key !== "outside" || (send && !selection?.enabled)) return Promise.resolve(false);
      const outside = { contact_id: selection?.buyer.id, contact_version: selection?.buyer.version,
        expected_version: outsideVersion.current, expected_revision: evidence.current, reason: saleReason, send };
      return patch({ ...outcomeBody(draft, options), outside }, () => {
        setDraftState(EMPTY_DRAFT); select(null); setReview(false);
      });
    },
    // Pin the version only when a buyer is explicitly chosen. Clearing the buyer
    // must also release its version, even if the same update clears the price.
    setDraft: (p: Partial<Draft>) => {
      if ("buyer" in p || p.outcome === "nodeal") { select(null); setReview(false); }
      if (p.buyer === "outside") {
        outsideVersion.current = sub?.deal?.updated_at ?? null;
        evidence.current = null;
        setSaleReason("");
      }
      setDraftState((d) => {
        const next = { ...d, ...p };
        if ("buyer" in p) {
          next.version = p.buyer
            ? (p.version === undefined ? options.find((o) => o.key === p.buyer)?.version ?? null : p.version)
            : null;
        }
        return next;
      });
    },
    options,
    ...resolved,
    saving,
    /** Decline one cover while the deal is open (#442): its dealer is told, and may give another price. */
    decline: async (c: Cover) => {
      if (inFlight.current) return false;
      const asked = authGeneration();
      const ok = await dialog.confirm({
        title: "Decline this cover?",
        message: `${c.agent_name || "The dealer"} is told, and can give you another price while the car is open for covers.`,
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
        toast.success("Cover declined", `${c.agent_name || "The dealer"} will be told.`); // queued, not yet delivered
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
      toast.info("That cover is no longer open", "It was declined or closed. Choose again.");
      reloadCovers?.();
      return Promise.resolve(false);
    },
    save: () => (resolved.canSave ? patch(outcomeBody(draft, options), () => setDraftState(EMPTY_DRAFT)) : Promise.resolve(false)),
    /** Change outcome. Clearing a sale loses its price and buyer, so it is asked first (#1616). */
    reopen: async () => {
      if (inFlight.current) return false;
      const asked = authGeneration();
      const price = sub?.deal?.sale_price_zar;
      if (sub?.deal?.done === true && !(await dialog.confirm({
        title: "Clear this sale?",
        message: `The sale${price ? ` for ${rand(price)}` : ""} and its buyer are removed, and you record the outcome again.`,
        confirmLabel: "Clear the sale", destructive: true,
      }) && asked === authGeneration())) return false;
      return patch({ done: null }, () => setDraftState(EMPTY_DRAFT));
    },
    addOffer: (n: number) => patch({ dealer_offer_zar: n, offer_if_absent: true }),
    saveOffer: (n: number | null) => patch({ dealer_offer_zar: n }),
  };
}

export type Outcome = ReturnType<typeof useOutcome>;
