import { useMemo, useRef, useState } from "react";
import { typedVin, vinUnknown } from "@/src/utils/vin";
import { dealershipForNewRecord } from "@/src/features/groups/DealershipSwitcher";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, Keyboard } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { apiFetch } from "@/src/api";
import { reconSlot, sendWithUploads, useHeldUploads } from "@/src/utils/photoUploads";
import { authGeneration } from "@/src/context/authGeneration";
import { SERVICE_HISTORY, type ServiceHistory, COLOURS, manualCategories, type ReconCategory, MAX_RECON_PHOTOS, photosOfMarkedPanels, ratingColor } from "@/src/features/submit/options";
import { feedDaysOf } from "@/src/redesign/carStatus";
import { useFeatures } from "@/src/utils/features";
import type { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import type { useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";
import type { usePhotosAndRecon } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { forgetQuotes } from "@/src/features/submit/useTuQuote";
import { toast } from "@/src/components/feedback/toast";
import type { VinCheck } from "@/src/redesign/submit/vinCheck";

/** Submitting (once, with an idempotency key) and the screen's UI helpers. */
export function useSubmitAction(prev: ReturnType<typeof useSubmitFormState> & ReturnType<typeof useVehiclePicker> & ReturnType<typeof usePhotosAndRecon>, seekingCover = false, dealershipId: string | null = null) {
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const {
    colors,
    styles,
    make,
    fuelType,
    yearOfProduction,
    transmission,
    model,
    derivative,
    setDerivative,
    yearRegistered,
    setYearRegistered,
    licenseDisk,
    licenseDiskInfo,
    manualLicenseNumber,
    licenseDiskPhoto,
    colour,
    setColour,
    vin,
    engineNo,
    unseen,
    mechanicalRating,
    cosmeticRating,
    interiorRating,
    historyRating,
    serviceHistory,
    setServiceHistory,
    lastServiceDate,
    lastServiceMileage,
    photos,
    mileage,
    paintEvidence,
    paintQuality,
    accidentDamage,
    accidentTypes,
    reconItems,
    bodyType,
    overallCondition,
    feedDays,
    extrasFitted,
    extrasOther,
    markedPanels,
    panelPhotos,
    factoryWarrantyStatus,
    maintenancePlanStatus,
    servicePlanStatus,
    wheelField,
    options,
    variantYearRange,
    setSubmitting,
    setError,
    setSubmittedModalOpen,
    setSubmittedReference,
    params,
    loadedDraftId,
    resubmitFromId,
    resubmitDealershipId,
    manualEntry,
    setMakePick,
    setFuelPick,
    setYearPick,
    setTransPick,
    setModelPick,
    updateReconItem,
    resetAll,
    validate,
  } = prev;
  useHeldUploads(useMemo(() => [...Object.values(photos ?? {}), ...Object.values(panelPhotos ?? {}),
    ...(reconItems ?? []).flatMap((r) => r.photos ?? [])], [photos, panelPhotos, reconItems]));
  const submitInFlight = useRef(false);
  const { feedDays: daysKept } = useFeatures();
  // The photos this car was first sent with: a repeat is answered with that first try (#1499).
  const firstTry = useRef<{ key: string; all: Record<string, string> } | null>(null);
  // Editing a car that has active covers (#1117): the server names how many, and the dealer confirms before they are
  // cancelled. Sent again with the server's token, which binds the confirmation to those exact covers.
  const [coverConfirm, setCoverConfirm] = useState<{ count: number; token: string; quoteId: string | null; vinCheckResult: VinCheck | null } | null>(null);
  // `vinCheckResult`: how the VIN check ended (redesign/submit/vinCheck.ts, #1044), never the VIN itself, which is the
  // form's `vin` above; null for screens that don't run the check.
  const performSubmit = async (tuQuoteId: string | null = null, confirmCovers: string | null = null, vinCheckResult: VinCheck | null = null) => {
    // A ref (set synchronously) stops a second tap before React re-renders; the car's key (draftCheckpoint) lets the
    // server recognise a repeat, e.g. a retry after a timeout (APP-4), and refuse it for another car (#1499).
    if (submitInFlight.current) return;
    // Dealer groups: which dealership this car is for. A disc taken from a scan link names the dealership the link was
    // sent for (#239), so switching dealership afterwards can't move the car; otherwise the switcher decides.
    // An edited car goes to the dealership that loaded it (#1117).
    const forDealership = resubmitFromId && resubmitDealershipId ? { "X-Dealership-Id": resubmitDealershipId }
      : dealershipId ? { "X-Dealership-Id": dealershipId } : dealershipForNewRecord();
    if (!forDealership) {
      setError("Choose which dealership this car is for (at the top of the form).");
      return;
    }
    submitInFlight.current = true;
    const generation = authGeneration(); // the session this submit belongs to, from the tap on (#570 review)
    setSubmitting(true);
    setError(null);
    try {
      // Edit & Re-submit: route to the retract-and-replace endpoint so
      // the backend atomically retracts the original and creates a
      // `-vN` version in one call.
      const endpoint = resubmitFromId
        ? `/api/submissions/${encodeURIComponent(resubmitFromId)}/resubmit${confirmCovers ? `?confirm_covers=${encodeURIComponent(confirmCovers)}` : ""}`
        : "/api/submissions";
      if (prev.recordingIds?.length) await prev.writer.settled();
      const payload = {
          ...(prev.recordingIds?.length ? {
            inspection_recording_ids: prev.recordingIds,
            inspection_recording_draft_id: prev.writer.snapshot()?.id ?? loadedDraftId ?? undefined,
          } : {}),
          make, fuel_type: fuelType, year_of_production: yearOfProduction, transmission,
          model, derivative, year_registered: yearRegistered,
          // Free-text / classic-vehicle path. Sending this flag tells
          // the backend to stamp the submission with a sentinel M&M
          // code and skip the Kredo variant lookup entirely (no
          // discontinuation notice, no manufacture-range validation,
          // no auto-populated market values). Manual entries are
          // flagged in every admin view so they're prioritised for
          // human pricing.
          manual_entry: manualEntry,
          // Kredo manufacture range for the selected variant + whether the
          // registration year falls after the model was discontinued. Kept
          // as an explicit field so admins can see the discrepancy on the
          // pricing screen without recomputing.
          variant_manufacture_range: variantYearRange,
          registered_after_discontinued: !!(
            variantYearRange && yearRegistered && yearRegistered > variantYearRange.max
          ),
          colour: colour || (licenseDiskInfo?.colour ?? "TBC"),
          vin: vinUnknown(vin) ? "TBC" : typedVin(vin), engine_number: engineNo || "TBC",
          license_disk_data: licenseDisk,
          license_disk_photo: licenseDiskPhoto,
          // Phase A primary-lookup inputs for the TU values / CarTrust
          // registration-number fallback chain. The NUMBER PLATE (what
          // TransUnion queries on) is `parsed.licenseNumber` per SA
          // disc semantics — the field labelled "Licence no. /
          // Lisensienr." on the physical disc, e.g. JS38YRGP.
          //
          // Backend `_extract_reg_number_from_submission`
          // (server.py:3164) reads `license_disk_info.licenseNumber`
          // as its primary candidate (correct — this matches the
          // plate semantic the dealer sees), then falls back to the
          // top-level `license_number`. Dealer-typed manual input
          // wins over the scan when both are present.
          license_disk_info: licenseDiskInfo,
          license_number:
            (manualLicenseNumber || "").trim().toUpperCase() ||
            licenseDiskInfo?.licenseNumber ||
            (licenseDiskInfo as any)?.licenceNo ||
            null,
          // Desktop / unseen-vehicle mode: submits without inspection
          // fields. Backend relaxes validation and downstream renderers
          // stamp the valuation with the "Vehicle Unseen" banner.
          unseen,
          // Unseen submissions are priced *as if in perfect condition*
          // (10/10 across all four pillars), since the dealer hasn't
          // physically inspected the car and the valuation is on a
          // desktop/subject-to-view basis. Physical inspection fields
          // (service history, damage, recon) still get skipped below.
          mechanical_condition: unseen ? 10 : mechanicalRating,
          cosmetic_condition: unseen ? 10 : cosmeticRating,
          interior_condition: unseen ? 10 : interiorRating,
          history_condition: unseen ? 10 : historyRating,
          service_history: unseen ? null : serviceHistory,
          last_service_date: unseen ? null : (lastServiceDate || null),
          last_service_mileage: unseen ? null : (lastServiceMileage ? parseInt(lastServiceMileage.replace(/,/g, "")) : null),
          photos, mileage: parseInt(mileage.replace(/,/g, "")),
          paint_evidence: unseen ? null : paintEvidence,
          paint_quality: unseen ? null : (paintEvidence ? paintQuality : null),
          accident_damage: unseen ? null : accidentDamage,
          accident_damage_types: unseen ? [] : (accidentDamage ? accidentTypes : []),
          reconditioning_items: unseen
            ? []
            : reconItems
                .filter((r) => r.category && parseFloat((r.amount || "").replace(/,/g, "")) > 0)
                .map((r) => ({
                  // `category` is the new canonical tag; `label` is also
                  // set for backwards compat with existing PDF/admin views.
                  category: r.category,
                  label: r.category as string,
                  area: r.area?.trim() || null,
                  amount_zar: parseFloat((r.amount || "").replace(/,/g, "")),
                  photos: (r.photos || []).slice(0, MAX_RECON_PHOTOS),
                })),
          // Warranty & Maintenance Plan status. Unseen submissions leave
          // these unanswered so we don't record a guess for the AI.
          factory_warranty_status: unseen ? null : factoryWarrantyStatus,
          maintenance_plan_status: unseen ? null : maintenancePlanStatus,
          service_plan_status: unseen ? null : servicePlanStatus,
          // Dealer portal redesign (#211): Give cover filters by body type and shows the dealer's Overall word.
          body_type: bodyType,
          overall_condition: unseen ? null : overallCondition,
          feed_days: (daysKept && feedDaysOf(feedDays)) || undefined, // only when the dealer was shown the choice (#1063)
          // Extras fitted and Body panels (#631); panels come from looking at the car, so none when it's unseen.
          extras_fitted: extrasFitted,
          extras_other: extrasOther.trim() || null,
          marked_panels: unseen ? [] : markedPanels,
          // Live Submissions Ticker — persisted iff the dealer entered
          // via a "Get Cover" entry point (home hero / quick-action
          // tile). Reads /(app)/submit?intent=cover from the route.
          // Any other entry point (tab bar, "Submit similar", resubmit,
          // draft resume) defaults to false → labelled "for Trade".
          // The redesigned Submit (#211) passes seekingCover: every car there comes in through Get cover. Only that
          // screen sets it, so the legacy and admin forms are unchanged whatever the build's flag (#239).
          seeking_cover: seekingCover || params.intent === "cover",
          // The TransUnion lookup the dealer saw on the last step: submitting accepts its trade value (#331).
          ...(tuQuoteId ? { tu_quote_id: tuQuoteId } : {}),
          // The dealer carried on past the VIN warning (#1044); or the last check couldn't answer, so it isn't known
          // whether a warning would have shown.
          ...(vinCheckResult === "skipped" || vinCheckResult === "unchecked-skipped" ? { vin_warning_skipped: true } : {}),
          ...(vinCheckResult === "unchecked" || vinCheckResult === "unchecked-skipped" ? { vin_check_unavailable: true } : {}),
        };
      // Photos uploaded in the background as they were taken (#565) are named by reference, so this request is small;
      // one still uploading gets a few seconds, then is sent as before. Everything goes under the session this submit
      // began in, or not at all (#570 review): a switch of account or dealership meanwhile stops it.
      const key = prev.writer.submitKey();
      const inspectionPhotos = unseen ? {} : photosOfMarkedPanels(panelPhotos, markedPanels);
      const recon = payload.reconditioning_items;
      const reconPhotos = Object.fromEntries(recon.flatMap((r, i) => r.photos.map((p, j) => [reconSlot(i, j), p])));
      const all = { ...photos, ...inspectionPhotos, ...reconPhotos };
      const again = firstTry.current?.key === key;
      if (!again) firstTry.current = { key, all };
      const post = (idempotency: string) => sendWithUploads(all, generation, sent => apiFetch(endpoint, {
        method: "POST", headers: { ...forDealership, "Idempotency-Key": idempotency },
        body: JSON.stringify({
          ...payload,
          photos: Object.fromEntries(Object.keys(photos).map(slot => [slot, sent[slot]])),
          panel_photos: Object.fromEntries(Object.keys(inspectionPhotos).map(panel => [panel, sent[panel]])),
          reconditioning_items: recon.map((r, i) => ({ ...r, photos: r.photos.map((_p, j) => sent[reconSlot(i, j)]) })),
        }),
        generation,
      }));
      let resp: any;
      try {
        resp = await post(key);
      } catch (e: any) {
        const used = e?.status === 409 ? e.data?.detail : null;
        if (used?.code !== "already_submitted" || !used.other_vehicle) throw e;
        // The car sent before from this form was saved, though its answer was lost. This is another one: its own key.
        resp = await post(prev.writer.renewSubmitKey());
      }
      const before = firstTry.current;
      firstTry.current = null;
      // Sent before the draft was closed and opened again, or with other photos: the car saved is the first try's.
      if (resp?.duplicate && (!again || Object.keys(all).length !== Object.keys(before?.all ?? {}).length
        || Object.entries(all).some(([slot, value]) => before?.all[slot] !== value))) {
        toast.info("Already submitted the first time", "Photos you changed after that aren’t on it. Check them in My Valuations.");
      }
      // If this submission originated from a saved draft, delete the draft now
      // that the vehicle is officially submitted to avoid clutter.
      if (!resubmitFromId && (loadedDraftId || prev.writer)) {
        try {
          // Wait for any in-flight create. A newer edit on another device must survive this submission.
          if (prev.writer) await prev.writer.remove();
          else await apiFetch(`/api/drafts/${loadedDraftId}`, { method: "DELETE", generation });
        } catch { /* silent-ok: apiFetch reports a failed request; a leftover draft can be deleted from the list */ }
      }
      // Aug 2026 fix: reset every form field back to its initial
      // state BEFORE navigating so the tab-router's cached submit
      // screen doesn't repopulate with the just-sent submission next
      // time the dealer opens it. Also fire a native confirmation
      // Alert with the newly-issued submission reference so the
      // dealer sees an explicit "success" before the app whisks them
      // back to Home.
      resetAll();
      const submittedRef =
        resp?.submission?.reference || resp?.reference || null;
      // Nov 2026 iteration 2 fix (P1): the previous version opened the
      // success Modal AND fired `router.replace("/(app)")` in the same
      // frame, racing the native-iOS modal present against the Tabs
      // navigator's tab switch. Intermittent fallout: OK button
      // unresponsive, modal orphaned, dealer forced to logout. We now:
      //   (a) dismiss the keyboard FIRST (odometer numeric keypad has
      //       no "Done" bar and was still consuming the OK touch),
      //   (b) clear the `submitting` flag BEFORE the modal opens so the
      //       submit button's disabled state doesn't outlive success,
      //   (c) do NOT navigate here — navigation moves into the OK
      //       handler so the modal and the tab switch never race.
      Keyboard.dismiss();
      setCoverConfirm(null);
      setSubmittedReference(submittedRef);
      const id = resp?.submission?.id ?? resp?.id ?? resp?.submission_id;
      setSubmittedId(typeof id === "string" && id.trim() ? id : null);
      setSubmitting(false);
      setSubmittedModalOpen(true);
    } catch (e: any) {
      if (e?.cancelled) { // the session changed during the submit: nothing was sent under the new one (#570 review)
        setSubmitting(false);
        return;
      }
      const ask = e?.data?.detail;
      if (e?.status === 409 && ask?.code === "confirm_cover_cancellation" && ask.count > 0 && ask.token) {
        // Nothing was saved: the dealer is asked, and a yes sends this same edit again with the token (#1117).
        setCoverConfirm({ count: ask.count, token: ask.token, quoteId: tuQuoteId, vinCheckResult });
        setSubmitting(false);
        return;
      }
      // The TransUnion value the dealer accepted can't be used (409, #331): forget the kept quotes, so going back to
      // the last step looks the car up again instead of offering the refused one.
      // Not for a car that was already submitted (#1499): that would only look it up, and pay, once more.
      if (e?.status === 409 && tuQuoteId && ask?.code !== "already_submitted") forgetQuotes();
      // FastAPI 422 returns `detail: [{loc, msg, type, ctx}, ...]` — an
      // array of objects. `apiFetch` passes that to `new Error(detail)`
      // which stringifies via Array.prototype.toString() -> every item
      // becomes "[object Object]" so the banner reads
      //   "[object Object],[object Object],[object Object]"
      // and the dealer can't tell what's wrong. The structured array is
      // still available on `e.data.detail`; flatten it to " · "-joined
      // human-readable strings here. Any shape we don't recognise falls
      // through to the original `e.message`.
      const flattenFastApiDetail = (raw: any): string | null => {
        if (!Array.isArray(raw)) return null;
        const parts: string[] = [];
        for (const entry of raw) {
          if (typeof entry === "string") { parts.push(entry); continue; }
          if (entry && typeof entry === "object") {
            const msg = entry.msg || entry.message || entry.detail;
            const loc = Array.isArray(entry.loc) ? entry.loc.filter((x: any) => typeof x === "string" && x !== "body").join(".") : "";
            if (msg) {
              parts.push(loc ? `${loc}: ${msg}` : String(msg));
            } else {
              try { parts.push(JSON.stringify(entry)); } catch { /* silent-ok: an entry that can't be shown as text is left out of the message */ }
            }
          }
        }
        return parts.length ? parts.join(" · ") : null;
      };
      const detail = e?.data?.detail;
      const flattened = flattenFastApiDetail(detail)
        || (typeof detail === "string" ? detail : null)
        || (detail && typeof detail === "object" && typeof (detail as any).detail === "string" ? (detail as any).detail : null);
      setError(flattened || e?.message || "Failed to submit");
      setSubmitting(false);
    } finally {
      submitInFlight.current = false;
    }
  };
  // -------------------------- UI --------------------------
  const Field = ({ label, value, onPress, testID, hint }: { label: string; value: string | null; onPress: () => void; testID?: string; hint?: string }) => (
    <TouchableOpacity style={styles.field} onPress={onPress} testID={testID} activeOpacity={0.75}>
      <View style={{ flex: 1 }}>
        <Text style={styles.fieldLabel}>{label.toUpperCase()}</Text>
        <Text style={[styles.fieldValue, !value && styles.fieldValuePlaceholder]}>{value ?? hint ?? "Tap to choose"}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
    </TouchableOpacity>
  );
  const RatingDots = ({ value, onChange }: { value: number | null; onChange: (n: number) => void }) => {
    const activeColor = ratingColor(value, colors);
    return (
      <View style={styles.dotsRow}>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
          const active = value != null && n <= value;
          return (
            <TouchableOpacity
              key={n}
              style={[
                styles.dot,
                active && { backgroundColor: activeColor, borderColor: activeColor },
              ]}
              onPress={() => onChange(n)}
              testID={`rating-${n}`}
            >
              <Text style={[styles.dotText, active && styles.dotTextActive]}>{n}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    );
  };
  const wheelOptionsFor = (): { title: string; options: any[]; value: any; onSelect: (v: any) => void; formatter?: (v: any) => string } => {
    switch (wheelField) {
      case "make": return { title: "Make", options: options.makes, value: make, onSelect: setMakePick };
      case "fuel_type": return { title: "Fuel Type", options: options.fuel_types, value: fuelType, onSelect: setFuelPick };
      case "year_of_production": return { title: "Year of Production", options: options.years, value: yearOfProduction, onSelect: setYearPick };
      case "transmission": return { title: "Transmission", options: options.transmissions, value: transmission, onSelect: setTransPick };
      case "model": return { title: "Model", options: options.models, value: model, onSelect: setModelPick };
      case "derivative": return { title: "Derivative", options: options.derivatives, value: derivative, onSelect: setDerivative };
      case "year_registered": {
        const yrs: number[] = [];
        const now = new Date().getFullYear();
        // Registered year must be >= year of production, up to next year.
        // Kredo's flatfile only lists the years a variant was actually built,
        // so we always allow at least a couple of years after the discontinuation
        // year — vehicles are commonly registered a year or two after they roll
        // off the production line.
        const start = yearOfProduction ?? (now - 10);
        const end = now + 1;
        for (let y = start; y <= end; y++) yrs.push(y);
        return { title: "Year Registered", options: yrs, value: yearRegistered, onSelect: setYearRegistered };
      }
      case "colour": return { title: "Colour", options: COLOURS, value: colour, onSelect: setColour };
      case "service_history": return { title: "Service History", options: [...SERVICE_HISTORY], value: serviceHistory, onSelect: (v: any) => setServiceHistory(v as ServiceHistory) };
      default: {
        // Dynamic recon-category picker: "recon_category:<index>".
        if (typeof wheelField === "string" && wheelField.startsWith("recon_category:")) {
          const idx = parseInt(wheelField.split(":")[1] || "0", 10);
          return {
            title: "Recon Category",
            options: manualCategories(reconItems[idx]?.category),
            value: reconItems[idx]?.category ?? null,
            onSelect: (v: any) => updateReconItem(idx, { category: v as ReconCategory }),
          };
        }
        return { title: "", options: [], value: null, onSelect: () => {} };
      }
    }
  };
  const wheelProps = wheelOptionsFor();
  const scannedIdentity = !!(
    licenseDiskInfo?.vin ||
    licenseDiskInfo?.colour ||
    licenseDiskInfo?.licenseNumber ||
    licenseDiskInfo?.licenceNo ||
    licenseDiskInfo?.registerNumber ||
    licenseDiskInfo?.vehicleRegisterNo ||
    licenseDiskInfo?.registration ||
    licenseDiskInfo?.make ||
    licenseDiskInfo?.engineNo ||
    licenseDiskInfo?.expiryDate ||
    licenseDiskInfo?.dateOfTest
  );
  // Authoritative M&M catalogue code for the currently-selected
  // derivative. Resolved via the `derivative_mm_codes` map returned by
  // `/api/vehicles/options`. Shown as a muted helper line beneath the
  // Derivative picker (both native and web desktop paths). Null when
  // no derivative is picked, when manual-entry is active, or when the
  // flatfile has no code for that derivative — in which case the UI
  // simply omits the helper line (no "null" leak).
  const derivativeMmCode: string | null = useMemo(() => {
    if (manualEntry) return null;
    if (!derivative) return null;
    const code = options.derivative_mm_codes?.[derivative];
    return code ? String(code) : null;
  }, [manualEntry, derivative, options.derivative_mm_codes]);

  /** Submit: check the form, then send it, with the TransUnion quote the dealer accepted (#331), if any. */
  const handleSubmit = (tuQuoteId?: unknown, vinCheckResult: VinCheck | null = null) => {
    const err = validate();
    if (err) { setError(err); return; }
    setError(null);
    // Older screens pass this straight to onPress, so the press event can arrive here: only a string is a quote.
    performSubmit(typeof tuQuoteId === "string" ? tuQuoteId : null, null, typeof vinCheckResult === "string" ? vinCheckResult : null);
  };
  /** The dealer agreed to cancel the covers the server named: the same edit, sent again with its token (#1117). */
  const confirmCoverCancellation = () => {
    if (!coverConfirm) return;
    const { token, quoteId, vinCheckResult } = coverConfirm;
    setCoverConfirm(null);
    performSubmit(quoteId, token, vinCheckResult);
  };

  return {
    submitInFlight,
    performSubmit,
    handleSubmit,
    coverConfirm,
    setCoverConfirm,
    confirmCoverCancellation,
    submittedId,
    Field,
    RatingDots,
    wheelOptionsFor,
    wheelProps,
    scannedIdentity,
    derivativeMmCode,
  };
}
