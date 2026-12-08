import { toUploadDataUrl } from "@/src/utils/photo";
import { uploadInBackground } from "@/src/utils/photoUploads";
import { vinProblem, vinUnknown } from "@/src/utils/vin";
import { useEffect, useMemo, useRef } from "react";
import { authGeneration } from "@/src/context/authGeneration";
import { Platform, Alert } from "react-native";
import { toast } from "@/src/components/feedback/toast";
import { dialog } from "@/src/components/feedback/dialog";
import * as ImagePicker from "expo-image-picker";
import { type PhotoKey, PHOTO_ORDER, type ReconCategory, MAX_RECON_PHOTOS } from "@/src/features/submit/options";
import type { useSubmitFormState } from "@/src/features/submit/hooks/useSubmitFormState";
import type { useVehiclePicker } from "@/src/features/submit/hooks/useVehiclePicker";

/** Photos, reconditioning items and form validation. */
/** Web: on a touch screen, TradeAPP's own "Take photo" / "Choose from gallery" choice, then the camera or the gallery;
 * on a computer, the file picker directly (#616). Returns a data URL, or null when cancelled. */
export async function pickPhotoOnWeb(): Promise<string | null> {
  const touch = typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
  let camera = false;
  if (touch) {
    const i = await dialog.choose("Add photo", undefined, [
      { label: "Take photo" }, { label: "Choose from gallery" }, { label: "Cancel", style: "cancel" },
    ]);
    if (i !== 0 && i !== 1) return null;
    camera = i === 0;
  }
  const open = camera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const res = await open({
    base64: true,
    quality: 0.5,
    allowsEditing: false, // web crop UI is jank; skip it
    mediaTypes: ImagePicker.MediaTypeOptions.Images,
  });
  if (res.canceled || !res.assets?.[0]) return null;
  return toUploadDataUrl(res.assets[0]);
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
    setFactoryWarrantyStatus,
    setMaintenancePlanStatus,
    setServicePlanStatus,
    variantYearRange,
    setVariantYearRange,
    setError,
    setLoadedDraftId,
    setResubmitFromId,
    setResubmitFromRef,
    manualEntry,
    setManualEntry,
    bumpForm,
    formEpoch,
  } = prev;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  /** A photo counts only for the session, form and screen that asked for it: one coming back from the camera or the
   * gallery after a sign-out, a dealership switch, a form reset or leaving the screen is dropped, never kept or
   * uploaded under the new one (#617 review). */
  const pickForThisForm = async (): Promise<string | null> => {
    const session = authGeneration(), form = formEpoch.current;
    let b64: string | null;
    try {
      b64 = await promptPickImage();
    } catch {
      toast.warning("Photo not added", "The camera or gallery couldn't be opened. Please try again.");
      return null;
    }
    return b64 && alive.current && session === authGeneration() && form === formEpoch.current ? b64 : null;
  };
  const pickPhoto = async (key: PhotoKey) => {
    const b64 = await pickForThisForm();
    if (!b64) return;
    setPhotos((p) => ({ ...p, [key]: b64 }));
    uploadInBackground(b64); // up while the dealer works; Submit names it by reference (#565)
  };
  /** Prompts the user to Take/Choose a photo and returns a data-URL or null.
   *
   * Platform behaviour:
   *   • Native (iOS/Android): shows an action sheet with "Take Photo" /
   *     "Choose from Library" / "Cancel". Requests the appropriate
   *     permission before launching each source.
   *   • Web on a phone or tablet (touch screen): TradeAPP's own choice, "Take photo" or "Choose from gallery" (#616).
   *     Android 13+ shows its system Photo Picker for a plain file input, which offers only Photos and Collections,
   *     never the camera; "Take photo" asks for the camera itself (capture=environment), on Android and iPhone alike.
   *   • Web on a computer: the file picker directly, as before.
   */
  const promptPickImage = (): Promise<string | null> => {
    if (Platform.OS === "web") return pickPhotoOnWeb();
    return new Promise((resolve) => {
      const done = (uri: string | null) => resolve(uri);
      // iOS presents nothing (no permission prompt, no camera) while the alert is still closing: the picker never
      // opened (#334). Each choice waits for the alert to go first.
      const afterAlert = () => new Promise((r) => setTimeout(r, Platform.OS === "ios" ? 400 : 0));
      Alert.alert(
        "Add photo",
        "Would you like to take a photo or choose one from your library?",
        [
          {
            text: "Take Photo",
            onPress: async () => {
              await afterAlert();
              const perm = await ImagePicker.requestCameraPermissionsAsync();
              if (!perm.granted) {
                toast.warning(
                  "Camera access needed",
                  "Enable camera access in Settings to take photos, or choose one from your library instead.",
                );
                return done(null);
              }
              const res = await ImagePicker.launchCameraAsync({
                base64: true,
                quality: 0.5,
                allowsEditing: true,
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
              });
              if (res.canceled || !res.assets?.[0]) return done(null);
              done(await toUploadDataUrl(res.assets[0]));
            },
          },
          {
            text: "Choose from Library",
            onPress: async () => {
              await afterAlert();
              // No photos permission: the system picker shows only what the dealer chooses (#334 review).
              const res = await ImagePicker.launchImageLibraryAsync({
                base64: true,
                quality: 0.5,
                allowsEditing: true,
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
              });
              if (res.canceled || !res.assets?.[0]) return done(null);
              done(await toUploadDataUrl(res.assets[0]));
            },
          },
          { text: "Cancel", style: "cancel", onPress: () => done(null) },
        ],
        { cancelable: true, onDismiss: () => done(null) },
      );
    });
  };
  const addReconItem = () =>
    setReconItems((r) => [...r, { category: null, amount: "", photos: [] }]);
  const updateReconItem = (
    i: number,
    patch: Partial<{ category: ReconCategory | null; amount: string; photos: string[]; area: string }>,
  ) => setReconItems((r) => r.map((x, ix) => (ix === i ? { ...x, ...patch } : x)));
  const removeReconItem = (i: number) => setReconItems((r) => r.filter((_, ix) => ix !== i));
  const addReconPhoto = async (i: number) => {
    const b64 = await pickForThisForm();
    if (!b64) return;
    setReconItems((r) =>
      r.map((x, ix) =>
        ix !== i
          ? x
          : { ...x, photos: [...(x.photos || []), b64].slice(0, MAX_RECON_PHOTOS) },
      ),
    );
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
  const reconTotal = useMemo(() => reconItems.reduce((s, r) => s + (parseFloat((r.amount || "").replace(/,/g, "")) || 0), 0), [reconItems]);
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
    if (step === 3) for (const p of PHOTO_ORDER) if (!photos[p.key]) return `Photo missing: ${p.label}`;
    // Inspection-derived fields — skipped entirely when the dealer
    // toggled "Vehicle Unseen" (a desktop-only valuation request).
    if (unseen) return null;
    if (step === 2) return serviceHistory ? null : "Please choose the service history.";
    if (step === 3) {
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
    setBodyType(null); setOverallCondition(null);
    setFactoryWarrantyStatus(null); setMaintenancePlanStatus(null); setServicePlanStatus(null);
    setVariantYearRange(null);
    setError(null);
    setLoadedDraftId(null);
    setResubmitFromId(null); setResubmitFromRef(null);
    setManualEntry(false);
  };

  return {
    pickPhoto,
    promptPickImage,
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
