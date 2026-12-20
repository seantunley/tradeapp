import { toUploadDataUrl } from "@/src/utils/photo";
import { uploadInBackground } from "@/src/utils/photoUploads";
import { vinProblem, vinUnknown } from "@/src/utils/vin";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { authGeneration } from "@/src/context/authGeneration";
import { Platform } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { useDialog } from "@/src/components/feedback/dialog";
import { checkVehiclePhoto, PHOTO_PROBLEMS } from "@/src/features/submit/photoQuality";
import * as ImagePicker from "expo-image-picker";
import { type PhotoKey, panelCostTotal, panelError, PHOTO_ORDER, type ReconCategory, MAX_RECON_PHOTOS, type MarkedPanel, photoSlots, statesFor, PANELS } from "@/src/features/submit/options";
import { FEED_DAYS } from "@/src/redesign/carStatus";
import type { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import type { useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";
import { useStandardPhotoChecks } from "@/src/features/submit/hooks/useStandardPhotoChecks";
import { mergeReviewedInspectionMarks, validateInspectionMarks } from "@/src/features/submit/guidedInspection";

/** Photos, reconditioning items and form validation. */
export type PhotoSource = "camera" | "gallery";

/** A phone or tablet: the native apps, or the web app on a touch screen. A computer has a fine pointer. */
export const isTouchScreen = (): boolean =>
  Platform.OS !== "web" || (typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches);

const resolveSource = (source?: PhotoSource): PhotoSource => source ?? (isTouchScreen() ? "camera" : "gallery");

/** Opens the camera or the gallery and returns a data URL, or null when cancelled (#619). With no source, a phone opens
 * the live camera straight away (the web app asks for it with capture=environment, because Android 13+'s Photo Picker
 * never offers the camera for a plain file input, #616) and a computer opens the file picker. "gallery" always opens
 * the library; the native app needs no photos permission for it, as the system picker shows only what the dealer
 * chooses (#334 review). */
export async function pickImage(source?: PhotoSource): Promise<string | null> {
  const asset = await pickAsset(resolveSource(source), false);
  return asset ? toUploadDataUrl(asset) : null;
}

async function pickAsset(source: PhotoSource, standard: boolean) {
  const web = Platform.OS === "web";
  const camera = source === "camera";
  if (camera && !web && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
    toast.warning(
      "Camera access needed",
      "Enable camera access in Settings to take photos, or choose one from your library instead.",
    );
    return null;
  }
  const open = camera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const res = await open({
    base64: true,
    quality: 0.5,
    allowsEditing: !web && !standard, // preserve the original framing of standard vehicle photos
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
    cameraType: ImagePicker.CameraType.back, // the rear camera: on the web capture="environment", not the front one
  });
  if (res.canceled || !res.assets?.[0]) return null;
  return res.assets[0];
}

export function usePhotosAndRecon(prev: ReturnType<typeof useSubmitFormState> & ReturnType<typeof useVehiclePicker>) {
  const {
    make,
    setMake,
    fuelType,
    setFuelType,
    yearOfProduction,
    setYearOfProduction,
    transmission,
    setTransmission,
    model,
    setModel,
    derivative,
    setDerivative,
    yearRegistered,
    setYearRegistered,
    setLicenseDisk,
    setLicenseDiskInfo,
    setLicenseDiskPhoto,
    colour,
    setColour,
    vin,
    setVin,
    setEngineNo,
    unseen,
    setUnseen,
    mechanicalRating,
    setMechanicalRating,
    cosmeticRating,
    setCosmeticRating,
    interiorRating,
    setInteriorRating,
    historyRating,
    setHistoryRating,
    serviceHistory,
    setServiceHistory,
    setLastServiceDate,
    setLastServiceMileage,
    photos,
    setPhotos,
    mileage,
    setMileage,
    paintEvidence,
    setPaintEvidence,
    paintQuality,
    setPaintQuality,
    accidentDamage,
    setAccidentDamage,
    accidentTypes,
    setAccidentTypes,
    reconItems,
    setReconItems,
    setBodyType,
    setOverallCondition,
    setFeedDays,
    setExtrasFitted,
    setExtrasOther,
    markedPanels,
    setMarkedPanels,
    setPanelPhotos,
    setFactoryWarrantyStatus,
    setMaintenancePlanStatus,
    setServicePlanStatus,
    variantYearRange,
    setVariantYearRange,
    setError,
    clearDraft,
    setResubmitFromId,
    setResubmitFromRef,
    setResubmitDealershipId,
    manualEntry,
    setManualEntry,
    bumpForm,
    formEpoch,
  } = prev;
  const photoDialog = useDialog();
  const standardChecks = useStandardPhotoChecks(formEpoch, photos);
  const alive = useRef(true);
  const guidedEvidence = useRef({ marks: markedPanels, photos: prev.panelPhotos });
  const evidenceBusy = useRef(false);
  useLayoutEffect(() => { guidedEvidence.current = { marks: markedPanels, photos: prev.panelPhotos }; }, [markedPanels, prev.panelPhotos]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  /** A photo counts only for the session, form and screen that asked for it: one coming back from the camera or the
   * gallery after a sign-out, a dealership switch, a form reset or leaving the screen is dropped, never kept or
   * uploaded under the new one (#617 review). */
  const selections = useRef<Partial<Record<PhotoKey, symbol>>>({});
  const pickForThisForm = async (source?: PhotoSource, slot?: PhotoKey): Promise<string | null> => {
    const session = authGeneration(), form = formEpoch.current;
    const origin = resolveSource(source);
    const camera = !!slot && origin === "camera";
    const token = Symbol();
    const current = () => alive.current && session === authGeneration() && form === formEpoch.current &&
      (!slot || selections.current[slot] === token);
    let b64: string | null;
    try {
      const asset = await pickAsset(origin, !!slot);
      if (!asset || !alive.current || session !== authGeneration() || form !== formEpoch.current) return null;
      if (slot) {
        selections.current[slot] = token;
        // An older camera verdict must not stage while the gallery image is converting.
        if (origin === "gallery") standardChecks.cancelCamera(slot);
      }
      if (camera && Platform.OS !== "web" && !(asset.width > asset.height && asset.height > 0)) {
        const { title, message } = PHOTO_PROBLEMS.orientation;
        await photoDialog.alert(title, message);
        return null;
      }
      b64 = await toUploadDataUrl(asset);
    } catch {
      toast.warning("Photo not added", "The camera or gallery couldn't be opened. Please try again.");
      return null;
    }
    if (!b64 || !current()) return null;
    // The browser/PWA can inspect the actual processed image locally. Keep damage and recon unrestricted.
    if (camera && Platform.OS === "web") {
      const problem = await checkVehiclePhoto(b64).catch(() => "unreadable" as const);
      if (!current()) return null;
      if (problem) {
        const { title, message } = PHOTO_PROBLEMS[problem];
        await photoDialog.alert(title, message);
        return null;
      }
    }
    return current() ? b64 : null;
  };
  /** A car photo: the camera on a phone, the file picker on a computer, or the gallery when asked (#619). */
  const pickPhoto = async (key: PhotoKey, source?: PhotoSource, checkView = false) => {
    const generation = authGeneration(), epoch = formEpoch.current;
    const origin = resolveSource(source);
    const b64 = await pickForThisForm(origin, key);
    if (!b64 || !alive.current || generation !== authGeneration() || epoch !== formEpoch.current) return;
    const accept = () => {
      if (!alive.current || generation !== authGeneration() || epoch !== formEpoch.current) return;
      setPhotos((p) => ({ ...p, [key]: b64 }));
      uploadInBackground(b64); // only accepted standard photos enter staging (#1353)
    };
    if (origin === "camera" && checkView && Platform.OS === "web" && isTouchScreen()) {
      standardChecks.capture(key, b64, epoch, generation, accept);
    } else {
      standardChecks.replaceUnchecked(key, b64);
      accept();
    }
  };
  const pickPanelPhoto = async (panel: string, source?: PhotoSource) => {
    const photo = await pickForThisForm(source);
    if (!photo) return;
    setPanelPhotos(previous => ({ ...previous, [panel]: photo }));
    uploadInBackground(photo);
  };
  /** Explicitly confirmed damage evidence uses the ordinary marked-part slots.
   * A cancelled/late picker cannot create a mark, upload, or overwrite an existing photo.
   */
  const pickGuidedPartPhoto = async (panel: string, proposed: MarkedPanel | null, source: PhotoSource): Promise<boolean> => {
    if (evidenceBusy.current || !PANELS.some(([key]) => key === panel)) return false;
    const generation = authGeneration(), epoch = formEpoch.current;
    const sameForm = () => alive.current && generation === authGeneration() && epoch === formEpoch.current;
    let verified: MarkedPanel | null = null;
    if (proposed) {
      if (proposed.panel !== panel) return false;
      try {
        // Evidence consent is for the condition, not an unreviewed repair cost or reading.
        verified = validateInspectionMarks([{
          panel: proposed.panel, state: proposed.state, additional_states: proposed.additional_states ?? [],
          ...(proposed.other ? { other: proposed.other } : {}),
          ...(proposed.note ? { note: proposed.note } : {}),
        }])[0];
      } catch { return false; } // silent-ok: The guide shows the existing manual-edit fallback.
      if (verified.state === "No issues found") return false;
    }
    const eligible = (marks: MarkedPanel[]) => {
      const prior = marks.find(mark => mark.panel === panel);
      if (prior?.state && statesFor(panel).includes(prior.state) && prior.state !== "No issues found") return marks;
      if (!verified) return null;
      const merged = mergeReviewedInspectionMarks(marks, [verified]);
      return merged.conflicts.length ? null : merged.marks;
    };
    if (!eligible(guidedEvidence.current.marks) || !photoSlots(panel).some(slot => !guidedEvidence.current.photos[slot])) return false;
    evidenceBusy.current = true;
    try {
      const photo = await pickForThisForm(source);
      if (!photo || !sameForm()) return false;
      const latest = guidedEvidence.current;
      if (!eligible(latest.marks)) return false;
      const slot = photoSlots(panel).find(key => !latest.photos[key]);
      if (!slot) return false;
      // A functional merge preserves a manual assessment added while the picker was open.
      setMarkedPanels(marks => sameForm() ? eligible(marks) ?? marks : marks);
      setPanelPhotos(photos => sameForm() && !photos[slot] ? { ...photos, [slot]: photo } : photos);
      uploadInBackground(photo);
      return true;
    } finally { evidenceBusy.current = false; }
  };
  const removePanelPhoto = (panel: string) => {
    setPanelPhotos(previous => {
      const next = { ...previous };
      delete next[panel];
      return next;
    });
  };
  const addReconItem = () =>
    setReconItems((r) => [...r, { category: null, amount: "", photos: [] }]);
  const updateReconItem = (
    i: number,
    patch: Partial<{ category: ReconCategory | null; amount: string; photos: string[]; area: string }>,
  ) => setReconItems((r) => r.map((x, ix) => (ix === i ? { ...x, ...patch } : x)));
  const removeReconItem = (i: number) => setReconItems((r) => r.filter((_, ix) => ix !== i));
  const addReconPhoto = async (i: number, source?: PhotoSource) => {
    const b64 = await pickForThisForm(source);
    if (!b64) return;
    setReconItems((r) =>
      r.map((x, ix) =>
        ix !== i
          ? x
          : { ...x, photos: [...(x.photos || []), b64].slice(0, MAX_RECON_PHOTOS) },
      ),
    );
    uploadInBackground(b64); // as a car photo (#1029)
  };
  const removeReconPhoto = (i: number, pIdx: number) =>
    setReconItems((r) =>
      r.map((x, ix) =>
        ix !== i ? x : { ...x, photos: (x.photos || []).filter((_p, px) => px !== pIdx) },
      ),
    );
  // Recon amounts are stored as user-typed strings (with commas for
  // display) — strip them before parseFloat so totals & validation are
  // correct.
  const reconTotal = useMemo(() => unseen ? 0 : reconItems.reduce(
    (sum, row) => sum + (parseFloat((row.amount || "").replace(/,/g, "")) || 0), panelCostTotal(markedPanels)
  ), [reconItems, markedPanels, unseen]);
  /** The first problem in one part of the form: 1 vehicle, 2 service history, 3 condition and photos, 4 recon (the
   * redesigned Submit's four steps, #211). */
  const validateStep = (step: 1 | 2 | 3 | 4): string | null => {
    if (step === 1) {
      if (!make || !fuelType || !yearOfProduction || !transmission || !model || !derivative) return "Please complete all vehicle spec fields.";
      if (!yearRegistered) return "Please choose year registered.";
      // Kredo variant-range guard doesn't apply to free-text entries —
      // they explicitly bypass the M&M catalogue so there's no manufacture
      // range to compare against.
      if (!manualEntry && variantYearRange && yearRegistered < variantYearRange.min) {
        return `Registration year cannot be earlier than ${variantYearRange.min} — the first year this variant was built.`;
      }
      if (!mileage || isNaN(parseInt(mileage.replace(/,/g, "")))) return "Enter mileage.";
      // A VIN typed wrong stops the dealer here; one not yet known (empty or TBC) doesn't (#456).
      const badVin = vinProblem(vin);
      if (badVin) return `Check the VIN. ${badVin}`;
      // If no VIN from scan and no manual colour picked → force colour.
      if (vinUnknown(vin) && !colour) return "Please pick a colour (or scan the license disc).";
      return null;
    }
    if (step === 3 && standardChecks.hasPending()) return "Please wait for the vehicle photo checks to finish.";
    if (step === 3) for (const p of PHOTO_ORDER) if (!photos[p.key]) return `Photo missing: ${p.label}`;
    // Inspection-derived fields — skipped entirely when the dealer
    // toggled "Vehicle Unseen" (a desktop-only valuation request).
    if (unseen) return null;
    if (step === 2) return serviceHistory ? null : "Please choose the service history.";
    if (step === 3) {
      const issue = panelError(markedPanels);
      if (issue) return issue;
      // Condition ratings must be explicitly chosen — all four pillars.
      if (!mechanicalRating) return "Please rate the mechanical health.";
      if (!cosmeticRating) return "Please rate the cosmetic appearance.";
      if (!interiorRating) return "Please rate the interior condition.";
      if (!historyRating) return "Please rate the general condition.";
      if (paintEvidence && !paintQuality) return "Choose the paintwork quality (Excellent, Fair or Poor).";
      if (accidentDamage && accidentTypes.length === 0) return "Select at least one type of previous accident damage.";
      return null;
    }
    // If a recon line has an amount but no category (or vice versa),
    // stop the dealer submitting so we don't lose or mis-label spend.
    for (let i = 0; i < reconItems.length; i++) {
      const r = reconItems[i];
      const amt = parseFloat((r.amount || "").replace(/,/g, ""));
      const hasAmt = !isNaN(amt) && amt > 0;
      if (r.category && !hasAmt) return `Recon line ${i + 1}: please enter an amount.`;
      if (hasAmt && !r.category) return `Recon line ${i + 1}: please choose a category.`;
    }
    return null;
  };
  const validate = (): string | null => validateStep(1) ?? validateStep(3) ?? validateStep(2) ?? validateStep(4);
  // Reset every user-editable field back to first-mount defaults.
  // Called after a successful submission so the tab-router's cached
  // submit screen shows an empty form the next time the dealer opens
  // it (previously it would still be filled with the just-submitted
  // vehicle's data — visually looked like a duplicate submission).
  const resetForm = () => {
    bumpForm();
    setMake(null); setFuelType(null); setYearOfProduction(null); setTransmission(null);
    setModel(null); setDerivative(null); setYearRegistered(null);
    setLicenseDisk(null); setLicenseDiskInfo(null); setLicenseDiskPhoto(null);
    setColour(null); setVin("TBC"); setEngineNo("TBC"); setUnseen(false);
    setMechanicalRating(null); setCosmeticRating(null);
    setInteriorRating(null); setHistoryRating(null);
    setServiceHistory(null); setLastServiceDate(""); setLastServiceMileage("");
    setPhotos({ front_quarter: "", front: "", driver_side: "", passenger_side: "", rear: "", interior: "" });
    setMileage("");
    setPaintEvidence(false); setPaintQuality(null);
    setAccidentDamage(false); setAccidentTypes([]);
    setReconItems([]);
    setBodyType(null); setOverallCondition(null); setFeedDays(String(FEED_DAYS));
    setExtrasFitted([]); setExtrasOther(""); setMarkedPanels([]); setPanelPhotos({});
    setFactoryWarrantyStatus(null); setMaintenancePlanStatus(null); setServicePlanStatus(null);
    setVariantYearRange(null);
    setError(null);
    clearDraft();
    setResubmitFromId(null); setResubmitFromRef(null); setResubmitDealershipId(null);
    setManualEntry(false);
  };

  return {
    pickPhoto,
    photoCheckFor: standardChecks.photoCheckFor,
    pickPanelPhoto,
    pickGuidedPartPhoto,
    removePanelPhoto,
    addReconItem,
    updateReconItem,
    removeReconItem,
    addReconPhoto,
    removeReconPhoto,
    reconTotal,
    validateStep,
    validate,
    resetForm,
  };
}
