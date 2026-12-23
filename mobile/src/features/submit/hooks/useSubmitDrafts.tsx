import { useCallback, useEffect, useRef, useState } from "react";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { draftWriter } from "../draftCheckpoint";
import { draftFinishing } from "../finishDraft";
import { clipId, MAX_CLIPS } from "../inspectionRecording";
import { useDialog } from "@/src/components/feedback/dialog";
import { useAuth } from "@/src/context/AuthContext";
import { authGeneration } from "@/src/context/authGeneration";
import { offerUnfinished, takeUnfinished } from "@/src/features/session/unfinished";
import { guardWork } from "@/src/utils/unsavedWork";
import { toast } from "@/src/components/feedback/toast";
import { useFocusEffect } from "expo-router";
import { apiFetch } from "@/src/api";
import { uploadInBackground } from "@/src/utils/photoUploads";
import { formatMoneyInput } from "@/src/utils/format";
import { RECON_CATEGORIES, type ReconCategory } from "@/src/features/submit/options";
import { FEED_DAYS } from "@/src/redesign/carStatus";
import type { useSubmitFields } from "@/src/features/submit/hooks/useSubmitFields";

/** Saving, opening and applying drafts, and resetting the form. */
export function useSubmitDrafts(prev: ReturnType<typeof useSubmitFields>) {
  const { user } = useAuth();
  const uid = user?.id;
  const dealer = user?.role === "dealer";
  const [failedDraft, setFailedDraft] = useState<string | null>(null);
  const dlg = useDialog(); // closed with the screen and on a session change
  const {
    setMake,
    setFuelType,
    setYearOfProduction,
    setTransmission,
    setModel,
    setDerivative,
    setYearRegistered,
    setLicenseDisk,
    setLicenseDiskPhoto,
    setColour,
    setVin,
    setEngineNo,
    setUnseen,
    setMechanicalRating,
    setCosmeticRating,
    setInteriorRating,
    setHistoryRating,
    setServiceHistory,
    setLastServiceDate,
    setLastServiceMileage,
    setPhotos,
    setMileage,
    setPaintEvidence,
    setPaintQuality,
    setAccidentDamage,
    setAccidentTypes,
    setReconItems,
    setBodyType,
    setOverallCondition,
    setFeedDays,
    setExtrasFitted,
    setExtrasOther,
    setMarkedPanels,
    setRecordingIds,
    inspectionNotes,
    setPanelPhotos,
    setFactoryWarrantyStatus,
    setMaintenancePlanStatus,
    setServicePlanStatus,
    params,
    loadedDraftId,
    writer,
    setWriter,
    setLoadedDraftId,
    setSavingDraft,
    setResubmitFromId,
    setResubmitFromRef,
    setResubmitDealershipId,
    setResubmitLoading,
    setManualEntry,
    setResetPromptOpen,
    reloadDrafts,
    resetAll,
    collectDraftPayload,
    bumpForm,
    setLicenseDiskInfo,
    setManualLicenseNumber,
    setPendingScannedMake,
    resubmitFromId,
    resubmitFromRef,
    resubmitDealershipId,
  } = prev;
  const [blank] = useState(() => JSON.stringify(collectDraftPayload())); // the form before anything is filled in
  /** Restore all form fields from a saved draft payload. */
  const applyDraft = useCallback((d: any) => {
    bumpForm();
    inspectionNotes.set(null);
    setRecordingIds(Array.isArray(d.inspection_recording_ids)
      ? d.inspection_recording_ids.filter(clipId).slice(0, MAX_CLIPS) : []);
    setPendingScannedMake(null);
    setMake(d.make_name ?? null);
    setFuelType(d.fuel_type ?? null);
    setYearOfProduction(d.year_of_production ?? null);
    setTransmission(d.transmission ?? null);
    setModel(d.model_name ?? null);
    setDerivative(d.derivative_name ?? null);
    setYearRegistered(d.year_registered ?? null);
    setLicenseDisk(d.license_disk_data ?? null);
    const raw = d.license_disk_data;
    const info = d.license_disk_info ?? (typeof raw === "string" && raw && raw.length < 4096 && !raw.startsWith("data:")
      ? decodeLicenseDisk(raw) : null);
    setLicenseDiskInfo(info);
    setLicenseDiskPhoto(d.license_disk_photo ?? null);
    setManualLicenseNumber(d.license_number ?? info?.licenseNumber ?? info?.licenceNo ?? "");
    setManualEntry(d.manual_entry === true);
    setUnseen(d.unseen === true);
    setColour(d.colour ?? null);
    setVin(d.vin ?? "TBC");
    setEngineNo(d.engine_number ?? "TBC");
    setMechanicalRating(d.mechanical_condition ?? null);
    setCosmeticRating(d.cosmetic_condition ?? null);
    setInteriorRating(d.interior_condition ?? null);
    setHistoryRating(d.history_condition ?? null);
    setServiceHistory(d.service_history ?? null);
    setLastServiceDate(d.last_service_date ?? "");
    setLastServiceMileage(d.last_service_mileage != null ? formatMoneyInput(String(d.last_service_mileage)) : "");
    {
      const photos = d.photos ?? {};
      setPhotos({
        front_quarter: photos.front_quarter ?? "",
        front: photos.front ?? "",
        driver_side: photos.driver_side ?? "",
        passenger_side: photos.passenger_side ?? "",
        rear: photos.rear ?? "",
        interior: photos.interior ?? "",
      });
      Object.values(photos).forEach((v) => typeof v === "string" && uploadInBackground(v)); // a draft or re-submit too (#565)
    }
    setMileage(d.mileage != null ? formatMoneyInput(String(d.mileage)) : "");
    setPaintEvidence(!!d.paint_evidence);
    setPaintQuality(d.paint_quality ?? null);
    setAccidentDamage(!!d.accident_damage);
    setAccidentTypes(Array.isArray(d.accident_damage_types) ? d.accident_damage_types : []);
    // Recon items — migrate legacy `{label, photo}` shape (single photo,
    // free-text label) into the new `{category, amount, photos[]}` shape
    // so old drafts still load without losing data.
    setReconItems(
      Array.isArray(d.recon_items)
        ? d.recon_items.filter((r: any) => !r?.body_panel).map((r: any) => {
            const category = (RECON_CATEGORIES as readonly string[]).includes(r?.category)
              ? (r.category as ReconCategory)
              : null;
            const photos: string[] = Array.isArray(r?.photos)
              ? r.photos.filter((p: any) => typeof p === "string" && p)
              : [];
            // Legacy: single `photo` string → put it in photos[0].
            if (photos.length === 0 && typeof r?.photo === "string" && r.photo) {
              photos.push(r.photo);
            }
            photos.forEach(uploadInBackground); // as the car's own photos above (#1029)
            return {
              category,
              amount: r?.amount != null ? formatMoneyInput(String(r.amount)) : "",
              photos,
              area: typeof r?.area === "string" ? r.area : "",
            };
          })
        : [],
    );
    setBodyType(d.body_type ?? null);
    setOverallCondition(d.overall_condition ?? null);
    setFeedDays(String(d.feed_days ?? FEED_DAYS));
    setExtrasFitted(Array.isArray(d.extras_fitted) ? d.extras_fitted : []); // #631; none on older drafts and cars
    setExtrasOther(typeof d.extras_other === "string" ? d.extras_other : "");
    setMarkedPanels(Array.isArray(d.marked_panels) ? d.marked_panels : []);
    const panelPhotos = Object.fromEntries(
      Object.entries(d.panel_photos ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string" && !!entry[1]),
    );
    setPanelPhotos(panelPhotos);
    Object.values(panelPhotos).forEach(uploadInBackground);
    // Warranty / Maintenance Plan (optional on legacy drafts)
    setFactoryWarrantyStatus(
      d.factory_warranty_status === "active" || d.factory_warranty_status === "expired"
        ? d.factory_warranty_status
        : null,
    );
    setMaintenancePlanStatus(
      d.maintenance_plan_status === "active" || d.maintenance_plan_status === "expired"
        ? d.maintenance_plan_status
        : null,
    );
    setServicePlanStatus(
      d.service_plan_status === "active" || d.service_plan_status === "expired"
        ? d.service_plan_status
        : null,
    );
  }, [bumpForm, setRecordingIds, inspectionNotes]);
  // Signed out by the app with this form unfinished: it is kept for this person (features/session/unfinished.ts).
  // Keep the last confirmed revision too, so a later edit from another device cannot be overwritten.
  useEffect(() => offerUnfinished(() => {
    const draft = collectDraftPayload();
    const notes = inspectionNotes.get();
    if (!uid || (JSON.stringify(draft) === blank && !notes)) return null;
    return { uid, data: { draft, notes, saved: writer?.snapshot(), key: writer?.usedKey(), loadedDraftId, resubmitFromId, resubmitFromRef, resubmitDealershipId } };
  }), [uid, blank, writer, collectDraftPayload, inspectionNotes, loadedDraftId, resubmitFromId, resubmitFromRef, resubmitDealershipId]);
  // What the form holds that its draft doesn't: the page is not reloaded over it (#1499).
  useEffect(() => guardWork(() => {
    const data = collectDraftPayload();
    return !!inspectionNotes.get() || (JSON.stringify(data) !== blank && (!writer?.live() || writer.leaves(data)));
  }), [blank, writer, collectDraftPayload, inspectionNotes]);
  // Opened for another car (a draft, a re-submit, a scan link, a plate typed in, a disc just scanned, #1499): the kept
  // one waits for a visit that brings nothing, New valuation or Enter manually.
  const asked = ["draft", "resubmit_from", "link", "reg", "vin", "scan"].some(k => !!(params as Record<string, unknown> | undefined)?.[k]);
  useEffect(() => {
    const kept = uid && !asked ? (takeUnfinished(uid) as any) : null;
    if (!kept) return;
    applyDraft(kept.draft);
    inspectionNotes.set(kept.notes ?? null);
    setWriter(draftWriter(kept.saved, true, kept.key));
    setLoadedDraftId(kept.saved?.id ?? kept.loadedDraftId);
    setResubmitFromId(kept.resubmitFromId);
    setResubmitFromRef(kept.resubmitFromRef);
    setResubmitDealershipId(kept.resubmitDealershipId ?? null);
    toast.info("Your unfinished valuation is back", "Check it and carry on where you stopped.");
  }, [uid, asked, applyDraft, inspectionNotes]);
  const restore = useCallback((draft: any) => {
    applyDraft(draft.data);
    setWriter(draftWriter(draft));
    setLoadedDraftId(draft.id);
    setResubmitFromId(null);
    setResubmitFromRef(null);
    setResubmitDealershipId(null);
  }, [applyDraft, setWriter, setLoadedDraftId, setResubmitFromId, setResubmitFromRef, setResubmitDealershipId]);
  // Load draft when navigated to with ?draft=<id>. Runs once on mount / when id changes.
  useEffect(() => {
    const id = params?.draft;
    if (!id || typeof id !== "string" || params?.resubmit_from) return;
    const request = new AbortController();
    const generation = authGeneration();
    (async () => {
      try {
        await draftFinishing(id);
        const res = await apiFetch(`/api/drafts/${encodeURIComponent(id)}`, { signal: request.signal });
        if (request.signal.aborted || generation !== authGeneration()) return;
        if (!res?.draft?.data) throw new Error("Draft not available");
        setFailedDraft(null);
        restore(res.draft);
      } catch {
        if (!request.signal.aborted && generation === authGeneration()) {
          setFailedDraft(id);
          toast.warning("Couldn’t open this draft", "Check your connection or return to Saved drafts.");
        }
      }
    })();
    return () => request.abort();
  }, [params?.draft, params?.resubmit_from, restore]);
  // Edit & Re-submit — when navigated to with ?resubmit_from=<sub_id>,
  // fetch the original submission, prefill every editable field, and
  // remember the source id so the final submit knows to POST to the
  // `/resubmit` endpoint (which retracts the original in the same call).
  // Runs once on mount / when the id changes.
  useEffect(() => {
    const id = params?.resubmit_from;
    if (!id || typeof id !== "string") return;
    setResubmitLoading(true);
    (async () => {
      try {
        // The record has no photos (#546): they come as uploaded from /media, so the new version keeps them
        // at full size.
        const [res, med] = await Promise.all([
          apiFetch(`/api/submissions/${id}`),
          apiFetch(`/api/submissions/${id}/media?original=1`),
        ]);
        const sub = res?.submission ? { ...res.submission, ...(med?.media || {}) } : null;
        if (!sub) throw new Error("not found");
        // Guard (#1117): only a car with no outcome recorded can be edited. The server checks this too, with the
        // archive date; this saves filling in the form for nothing.
        if ((sub.retracted && !sub.resubmit_in_progress) || sub.deal?.done != null) { // a stuck edit is released by the server
          toast.warning("Can't edit this vehicle", "It has an outcome recorded or was already edited.");
          setResubmitLoading(false);
          return;
        }
        // Panel prices travel on marked_panels. Copying the derived rows would charge twice.
        // Map the submission's `reconditioning_items` shape into the
        // draft's `recon_items` shape so `applyDraft` can reuse its
        // existing normalisation logic (categories, photo migration,
        // amount formatting).
        const draftShape = {
          ...sub,
          recon_items: Array.isArray(sub.reconditioning_items)
            ? sub.reconditioning_items.filter((r: any) => !r?.body_panel).map((r: any) => ({
                category: r?.category ?? r?.label ?? null,
                amount: r?.amount_zar != null ? String(r.amount_zar) : "",
                area: r?.area ?? "",
                photos: Array.isArray(r?.photos)
                  ? r.photos.filter((p: any) => typeof p === "string" && p)
                  : (r?.photo ? [r.photo] : []),
              }))
            : [],
        };
        applyDraft(draftShape);
        setWriter(draftWriter());
        setLoadedDraftId(null);
        setResubmitFromId(sub.id);
        setResubmitFromRef(sub.reference || null);
        setResubmitDealershipId(sub.dealership_id || null);
      } catch {
        toast.error("Couldn't re-submit", "The original valuation couldn't be loaded. It may have been retracted already.");
      } finally {
        setResubmitLoading(false);
      }
    })();
  }, [params?.resubmit_from, applyDraft]);
  // The dealer wizard opens Saved drafts separately. Only the old inline card uses this list.
  useFocusEffect(useCallback(() => {
    if (!dealer) reloadDrafts();
  }, [dealer, reloadDrafts]));
  /** Load a specific draft into the form (used by the inline drafts card). */
  const openDraft = useCallback(async (id: string) => {
    try {
      const res = await apiFetch(`/api/drafts/${id}`);
      if (res?.draft?.data) restore(res.draft);
    } catch {
      toast.warning("Draft not found", "This draft may have been deleted.");
      reloadDrafts();
    }
  }, [restore, reloadDrafts]);
  /** Delete a draft from the inline card (with a lightweight confirm). */
  const deleteDraft = useCallback(async (id: string) => {
    const generation = authGeneration(); // the delete goes out under this session or not at all
    const proceed = await dlg.confirm({
      title: "Delete draft?", message: "This cannot be undone.", confirmLabel: "Delete", destructive: true,
    });
    if (!proceed) return;
    try {
      await apiFetch(`/api/drafts/${id}`, { method: "DELETE", generation });
      if (loadedDraftId === id) resetAll();
      reloadDrafts();
    } catch (e: any) {
      toast.error("Couldn't delete the draft", e);
    }
  }, [dlg, loadedDraftId, reloadDrafts, resetAll]);
  /** Save the current in-progress form as a draft and then reset the form. */
  const latest = useRef(collectDraftPayload);
  useEffect(() => { latest.current = collectDraftPayload; }, [collectDraftPayload]);
  const saveAsDraft = useCallback(async (wizardStep?: number) => {
    if (!writer.live()) {
      toast.warning("Draft not saved", "Your sign-in changed while this form was open, so it can’t be saved as a draft. Submit the vehicle to keep it.");
      return false;
    }
    if (resubmitFromId || params?.resubmit_from || (params?.draft && loadedDraftId !== params.draft)) return false;
    setSavingDraft(true);
    setResetPromptOpen(false);
    try {
      const data = { ...collectDraftPayload(), wizard_step: wizardStep };
      if (loadedDraftId && !writer.snapshot()?.updated_at) {
        // Legacy drafts without a revision always send the complete form.
        await apiFetch("/api/drafts", { method: "POST", body: JSON.stringify({ id: loadedDraftId, data }), generation: authGeneration() });
      } else {
        await writer.save(data);
      }
      if (!writer.live() || latest.current !== collectDraftPayload) return false;
      resetAll();
      // Refresh the inline drafts list so the new entry appears immediately.
      if (!dealer) reloadDrafts();
      toast.success("Draft saved", "You can resume this valuation from Saved drafts.");
      return true; // saved and the form cleared
    } catch (e: any) {
      toast.error("Couldn't save the draft", e);
      return false;
    } finally {
      setSavingDraft(false);
    }
  }, [collectDraftPayload, loadedDraftId, params?.draft, params?.resubmit_from, resubmitFromId, writer, resetAll, reloadDrafts, dealer]);
  /**
   * Prompt: Reset (wipe) vs Save-to-Drafts vs Cancel.
   *
   * Uses a custom Modal instead of Alert.alert because React Native Web's
   * Alert implementation ignores the buttons array (it only shows the
   * title/message via window.alert), making 3-option prompts non-functional
   * on the web platform. The modal renders identically on iOS, Android and
   * Web.
   */
  const handleResetPress = useCallback(() => {
    setResetPromptOpen(true);
  }, []);
  /** Confirm-reset action from the modal. */
  const confirmHardReset = useCallback(() => {
    setResetPromptOpen(false);
    resetAll();
  }, [resetAll]);

  return {
    blank,
    failedDraft,
    applyDraft,
    loadedWizardStep: writer?.openedStep,
    openDraft,
    deleteDraft,
    saveAsDraft,
    handleResetPress,
    confirmHardReset,
  };
}
