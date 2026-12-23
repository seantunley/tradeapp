import type { WarrantyStatus, DraftRow } from "@/src/features/submit/submitTypes";
import { useCallback, useMemo, useRef, useState } from "react";
import { Platform, useWindowDimensions } from "react-native";
import { useNavigation, useRouter, useLocalSearchParams } from "expo-router";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { useThemeColors } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { LicenseDiskInfo } from "@/src/utils/licenseDisk";
import { photosOfMarkedPanels, type PhotoKey, type ServiceHistory, type PaintQuality, type AccidentDamageType, type ReconCategory, type MarkedPanel } from "@/src/features/submit/options";
import { FEED_DAYS } from "@/src/redesign/carStatus";
import { type WheelField } from "@/src/features/submit/fields";
import { makeStyles } from "@/src/features/submit/styles";
import { draftWriter } from "../draftCheckpoint";
import { notesHolder } from "../guidedInspection";

/** Every field of the submission form, with its setter. */
export function useSubmitFields() {
  // Bumped whenever the form is replaced wholesale (reset, a draft or re-submit loaded, a disc applied): work started
  // on the old form (the redesigned Submit's catalogue checks, #239) sees the change and drops its result.
  const formEpoch = useRef(0);
  const [recordingIds, setRecordingIds] = useState<string[]>([]);
  const [inspectionNotes] = useState(notesHolder);
  // A disc scan or manual catalogue change invalidates lookups, not the inspection.
  const bumpForm = useCallback(() => { formEpoch.current += 1; }, []);
  const colors = useThemeColors();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const tabBarHeight = useBottomTabBarHeight();
  const { width: _winWidth } = useWindowDimensions();
  // Rev C (Feb 2026) — Submit screen desktop-web redesign gate.
  // Native, narrow web and admin desktop all fall through to the
  // existing layout untouched. The new 2-column grid lives inside
  // the dedicated branch wired into the main return() below.
  const isWebDesktop = Platform.OS === "web" && _winWidth >= 1024;
  // Progressive-filter picks
  const [make, setMake] = useState<string | null>(null);
  const [fuelType, setFuelType] = useState<string | null>(null);
  const [yearOfProduction, setYearOfProduction] = useState<number | null>(null);
  const [transmission, setTransmission] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [derivative, setDerivative] = useState<string | null>(null);
  const [yearRegistered, setYearRegistered] = useState<number | null>(null);
  // Identity (license-disc-scan-fed or manual)
  const [licenseDisk, setLicenseDisk] = useState<string | null>(null);
  const [licenseDiskInfo, setLicenseDiskInfo] = useState<LicenseDiskInfo | null>(null);
  // Dealer-typable registration number. Feeds `license_number` on the
  // submit payload so the backend's primary TU/CarTrust lookup path
  // succeeds even when the licence-disc scan is skipped or the
  // `/api/vehicles/license-disk/decode` endpoint omits `raw`. When a
  // scan does succeed, `applyLicenseDiskParsed` auto-populates this
  // field (unless the dealer already typed something) via the same
  // reconciler pattern used for Make.
  const [manualLicenseNumber, setManualLicenseNumber] = useState<string>("");
  // Base64 photo of the disc — captured during camera scan or uploaded
  // from gallery. Sent alongside the raw PDF-417 string so admins can
  // visually verify if the decode ever looks off.
  const [licenseDiskPhoto, setLicenseDiskPhoto] = useState<string | null>(null);
  const [colour, setColour] = useState<string | null>(null);
  const [vin, setVin] = useState<string>("TBC");
  const [engineNo, setEngineNo] = useState<string>("TBC");
  // "Vehicle Unseen, Subject to View & Less to Spend" toggle. When ON,
  // every physical-inspection section (condition rating, recon, service
  // history, damage) hides from the form and becomes non-required at
  // submit. The valuation is stamped loudly across the PDF and every UI.
  const [unseen, setUnseen] = useState(false);
  // The four condition pillars. Each starts unrated so the dealer must
  // consciously grade the vehicle across all four before we compute the
  // overall condition average.
  const [mechanicalRating, setMechanicalRating] = useState<number | null>(null);
  const [cosmeticRating, setCosmeticRating] = useState<number | null>(null);
  const [interiorRating, setInteriorRating] = useState<number | null>(null);
  const [historyRating, setHistoryRating] = useState<number | null>(null);
  // Service
  const [serviceHistory, setServiceHistory] = useState<ServiceHistory | null>(null);
  const [lastServiceDate, setLastServiceDate] = useState<string>("");
  const [lastServiceMileage, setLastServiceMileage] = useState<string>("");
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  // Photos + mileage
  const [photos, setPhotos] = useState<Record<PhotoKey, string>>({ front_quarter: "", front: "", driver_side: "", passenger_side: "", rear: "", interior: "" });
  const [mileage, setMileage] = useState<string>("");
  // Damage / paint
  const [paintEvidence, setPaintEvidence] = useState(false);
  const [paintQuality, setPaintQuality] = useState<PaintQuality | null>(null);
  const [accidentDamage, setAccidentDamage] = useState(false);
  const [accidentTypes, setAccidentTypes] = useState<AccidentDamageType[]>([]);
  // Reconditioning line items. Each is a `{category, amount, photos}` —
  // dealers pick a category from RECON_CATEGORIES, type an estimate, and
  // attach up to MAX_RECON_PHOTOS photos to show what work is needed.
  const [reconItems, setReconItems] = useState<{
    category: ReconCategory | null;
    amount: string;
    photos: string[];
    /** The part of the car ("Rear bumper"), from the redesigned Submit (#211). */
    area?: string;
  }[]>([]);
  // Dealer portal redesign (#211): body type (Give cover filters by it) and the dealer's one-word overall condition.
  const [bodyType, setBodyType] = useState<string | null>(null);
  const [overallCondition, setOverallCondition] = useState<string | null>(null);
  // How many days the car stays in the live feed, as typed (#1063).
  const [feedDays, setFeedDays] = useState(String(FEED_DAYS));
  // Extras fitted and Body panels (#631).
  const [extrasFitted, setExtrasFitted] = useState<string[]>([]);
  const [extrasOther, setExtrasOther] = useState("");
  const [markedPanels, setMarkedPanels] = useState<MarkedPanel[]>([]);
  const [panelPhotos, setPanelPhotos] = useState<Record<string, string>>({});
  const [factoryWarrantyStatus, setFactoryWarrantyStatus] = useState<WarrantyStatus>(null);
  const [maintenancePlanStatus, setMaintenancePlanStatus] = useState<WarrantyStatus>(null);
  const [servicePlanStatus, setServicePlanStatus] = useState<WarrantyStatus>(null);
  // Wheel state + option cache
  const [wheelField, setWheelField] = useState<WheelField | null>(null);
  const [options, setOptions] = useState<{ makes: string[]; fuel_types: string[]; years: number[]; transmissions: string[]; models: string[]; derivatives: string[]; derivative_mm_codes: Record<string, string> }>({ makes: [], fuel_types: [], years: [], transmissions: [], models: [], derivatives: [], derivative_mm_codes: {} });
  // Full manufacture-year range for the currently-selected variant. We look
  // it up once the derivative is chosen so we can flag registration years
  // that fall outside the years the variant was actually built (i.e. the
  // vehicle was registered after the model was discontinued).
  const [variantYearRange, setVariantYearRange] = useState<{ min: number; max: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Post-submit confirmation modal — cross-platform replacement for
  // Alert.alert (which is a no-op on react-native-web).
  const [submittedModalOpen, setSubmittedModalOpen] = useState(false);
  const [submittedReference, setSubmittedReference] = useState<string | null>(null);
  // Draft tracking — if the dealer is editing a saved draft, we keep the id so
  // "Save to Drafts" upserts back into the same document.
  const params = useLocalSearchParams<{ draft?: string; resubmit_from?: string; intent?: string }>();
  const [loadedDraftId, setLoadedDraftId] = useState<string | null>(null);
  const [writer, setWriter] = useState(() => draftWriter());
  const navigation = useNavigation<{ setParams: (params: { draft: undefined }) => void }>();
  // The tab survives a save, reset or submission. Clear only this tab's draft link
  // so opening that same ID again triggers a fresh read, even after switching tabs.
  const clearDraft = useCallback(() => {
    writer.drop();
    setWriter(draftWriter());
    setLoadedDraftId(null);
    if (params.draft) navigation.setParams({ draft: undefined });
  }, [navigation, params.draft, writer]);
  const [savingDraft, setSavingDraft] = useState(false);
  // Edit & Re-submit — when present, the Submit form is pre-populated
  // from an existing priced submission and, on final submit, POSTs to
  // `/api/submissions/{resubmitFromId}/resubmit` instead of the normal
  // `/api/submissions` route. The backend retracts the original in the
  // same call and stamps the new record with `-vN` chain metadata.
  const [resubmitFromId, setResubmitFromId] = useState<string | null>(null);
  const [resubmitFromRef, setResubmitFromRef] = useState<string | null>(null);
  // The dealership that loaded the car being edited (#1117): the new version is sent for it, whatever the switcher says.
  const [resubmitDealershipId, setResubmitDealershipId] = useState<string | null>(null);
  const [resubmitLoading, setResubmitLoading] = useState(false);
  // Free-text vehicle entry — turned on when the dealer taps "Enter
  // vehicle manually" at the bottom of the Vehicle Specification
  // section. Used for pre-M&M-catalogue classics (e.g. 1981 Ferrari)
  // and rare imports where the wheel-picker options simply don't
  // exist. Manual submissions are stamped with a sentinel M&M code
  // (`FREETEXT`) on the backend and skip the Kredo variant-range
  // discontinuation notice entirely.
  const [manualEntry, setManualEntry] = useState(false);
  // A disc's make, read before the catalogue's own spelling is known (useVehiclePicker).
  const [pendingScannedMake, setPendingScannedMake] = useState<string | null>(null);
  // 3-option modal replacement for Alert.alert (which is single-button-only
  // on React Native Web — the multi-button variant is silently ignored).
  const [resetPromptOpen, setResetPromptOpen] = useState(false);
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  /** Fetch the dealer's most recent drafts. Silent on failure. */
  const reloadDrafts = useCallback(async () => {
    setDraftsLoading(true);
    try {
      const res = await apiFetch("/api/drafts");
      setDrafts(Array.isArray(res?.drafts) ? res.drafts : []);
    } catch { /* silent-ok: apiFetch reports a failed request; the drafts list is a convenience, not a blocker */ } finally {
      setDraftsLoading(false);
    }
  }, []);
  /**
   * Wipe every editable field back to its initial state: after Reset, Save draft and a submission, so the form is
   * fresh for the next vehicle. The one list of the form's fields for all three (#1499): a field missing here would
   * go out with the next car, and would save a draft of its own.
   */
  const resetAll = useCallback(() => {
    bumpForm();
    inspectionNotes.set(null);
    setRecordingIds([]);
    setMake(null);
    setFuelType(null);
    setYearOfProduction(null);
    setTransmission(null);
    setModel(null);
    setDerivative(null);
    setYearRegistered(null);
    setLicenseDisk(null);
    setLicenseDiskInfo(null);
    setLicenseDiskPhoto(null);
    setUnseen(false);
    setManualEntry(false);
    setManualLicenseNumber("");
    setPendingScannedMake(null);
    setColour(null);
    setVin("TBC");
    setEngineNo("TBC");
    setMechanicalRating(null);
    setCosmeticRating(null);
    setInteriorRating(null);
    setHistoryRating(null);
    setServiceHistory(null);
    setLastServiceDate("");
    setLastServiceMileage("");
    setPhotos({ front_quarter: "", front: "", driver_side: "", passenger_side: "", rear: "", interior: "" });
    setMileage("");
    setPaintEvidence(false);
    setPaintQuality(null);
    setAccidentDamage(false);
    setAccidentTypes([]);
    setReconItems([]);
    setBodyType(null);
    setOverallCondition(null);
    setFeedDays(String(FEED_DAYS));
    setExtrasFitted([]); setExtrasOther(""); setMarkedPanels([]); setPanelPhotos({});
    setFactoryWarrantyStatus(null);
    setMaintenancePlanStatus(null);
    setServicePlanStatus(null);
    setVariantYearRange(null);
    setError(null);
    setResubmitFromId(null); setResubmitFromRef(null); setResubmitDealershipId(null);
    clearDraft();
  }, [clearDraft, bumpForm, inspectionNotes]);
  /** Collect current form state into a plain object for draft persistence. */
  const collectDraftPayload = useCallback(() => ({
    make_name: make,
    fuel_type: fuelType,
    year_of_production: yearOfProduction,
    transmission,
    model_name: model,
    derivative_name: derivative,
    year_registered: yearRegistered,
    license_disk_data: licenseDisk,
    license_disk_info: licenseDiskInfo,
    license_disk_photo: licenseDiskPhoto,
    license_number: manualLicenseNumber,
    manual_entry: manualEntry,
    unseen,
    colour,
    vin,
    engine_number: engineNo,
    mechanical_condition: mechanicalRating,
    cosmetic_condition: cosmeticRating,
    interior_condition: interiorRating,
    history_condition: historyRating,
    service_history: serviceHistory,
    last_service_date: lastServiceDate,
    last_service_mileage: lastServiceMileage,
    photos,
    mileage,
    paint_evidence: paintEvidence,
    paint_quality: paintQuality,
    accident_damage: accidentDamage,
    accident_damage_types: accidentTypes,
    recon_items: reconItems,
    factory_warranty_status: factoryWarrantyStatus,
    maintenance_plan_status: maintenancePlanStatus,
    service_plan_status: servicePlanStatus,
    body_type: bodyType,
    overall_condition: overallCondition,
    feed_days: feedDays,
    extras_fitted: extrasFitted,
    extras_other: extrasOther,
    marked_panels: markedPanels,
    ...(recordingIds.length ? { inspection_recording_ids: recordingIds } : {}),
    panel_photos: photosOfMarkedPanels(panelPhotos, markedPanels),
  }), [recordingIds, make, fuelType, yearOfProduction, transmission, model, derivative, yearRegistered, licenseDisk, licenseDiskInfo, licenseDiskPhoto, manualLicenseNumber, manualEntry, unseen, colour, vin, engineNo, mechanicalRating, cosmeticRating, interiorRating, historyRating, serviceHistory, lastServiceDate, lastServiceMileage, photos, mileage, paintEvidence, paintQuality, accidentDamage, accidentTypes, reconItems, factoryWarrantyStatus, maintenancePlanStatus, servicePlanStatus, bodyType, overallCondition, feedDays, extrasFitted, extrasOther, markedPanels, panelPhotos]);

  return {
    formEpoch,
    inspectionNotes,
    recordingIds,
    setRecordingIds,
    bumpForm,
    colors,
    styles,
    router,
    tabBarHeight,
    _winWidth,
    isWebDesktop,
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
    licenseDisk,
    setLicenseDisk,
    licenseDiskInfo,
    setLicenseDiskInfo,
    manualLicenseNumber,
    setManualLicenseNumber,
    licenseDiskPhoto,
    setLicenseDiskPhoto,
    colour,
    setColour,
    vin,
    setVin,
    engineNo,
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
    lastServiceDate,
    setLastServiceDate,
    lastServiceMileage,
    setLastServiceMileage,
    datePickerOpen,
    setDatePickerOpen,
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
    bodyType,
    setBodyType,
    overallCondition,
    setOverallCondition,
    feedDays,
    setFeedDays,
    extrasFitted,
    setExtrasFitted,
    extrasOther,
    setExtrasOther,
    markedPanels,
    setMarkedPanels,
    panelPhotos,
    setPanelPhotos,
    factoryWarrantyStatus,
    setFactoryWarrantyStatus,
    maintenancePlanStatus,
    setMaintenancePlanStatus,
    servicePlanStatus,
    setServicePlanStatus,
    wheelField,
    setWheelField,
    options,
    setOptions,
    variantYearRange,
    setVariantYearRange,
    submitting,
    setSubmitting,
    error,
    setError,
    submittedModalOpen,
    setSubmittedModalOpen,
    submittedReference,
    setSubmittedReference,
    params,
    loadedDraftId,
    writer,
    setWriter,
    setLoadedDraftId,
    clearDraft,
    savingDraft,
    setSavingDraft,
    resubmitFromId,
    setResubmitFromId,
    resubmitFromRef,
    setResubmitFromRef,
    resubmitDealershipId,
    setResubmitDealershipId,
    resubmitLoading,
    setResubmitLoading,
    manualEntry,
    setManualEntry,
    pendingScannedMake,
    setPendingScannedMake,
    resetPromptOpen,
    setResetPromptOpen,
    drafts,
    setDrafts,
    draftsLoading,
    setDraftsLoading,
    reloadDrafts,
    resetAll,
    collectDraftPayload,
  };
}
