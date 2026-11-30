import { toUploadDataUrl } from "@/src/utils/photo";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, TextInput, Image, ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Alert, Modal, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useBottomTabBarHeight } from "@/src/utils/useSafeTabBarHeight";
import { storage } from "@/src/utils/storage";
import { SCAN_BUFFER_KEY, SCAN_PARSED_KEY, SCAN_PHOTO_KEY } from "./scan";
import { Ionicons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import { spacing, radius, fonts } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import WheelPicker from "@/src/components/WheelPicker";
import MonthYearPicker, { formatIsoMonthYear } from "@/src/components/MonthYearPicker";
import { formatMoneyInput } from "@/src/utils/format";
import { decodeLicenseDisk, LicenseDiskInfo } from "@/src/utils/licenseDisk";
import { type PhotoKey, PHOTO_ORDER, SERVICE_HISTORY, type ServiceHistory, COLOURS, PAINT_QUALITY_OPTIONS, type PaintQuality, ACCIDENT_DAMAGE_OPTIONS, type AccidentDamageType, RECON_CATEGORIES, type ReconCategory, MAX_RECON_PHOTOS, ratingColor, ratingLabelFor } from "@/src/features/submit/options";
import { type WheelField, ManualTextField } from "@/src/features/submit/fields";
import { makeStyles } from "@/src/features/submit/styles";
import { WebDesktopSubmit } from "@/src/features/submit/WebDesktopSubmit";

export default function SubmitVehicle() {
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
  }[]>([]);

  // Factory Warranty & Maintenance Plan — dealer answers at valuation
  // stage. Independent toggles so a car can have one but not the other.
  // Values: null = not answered, "active" | "expired".
  type WarrantyStatus = "active" | "expired" | null;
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
  const [billingConfirmOpen, setBillingConfirmOpen] = useState(false);
  // Post-submit confirmation modal — cross-platform replacement for
  // Alert.alert (which is a no-op on react-native-web).
  const [submittedModalOpen, setSubmittedModalOpen] = useState(false);
  const [submittedReference, setSubmittedReference] = useState<string | null>(null);
  const [billingAckChecked, setBillingAckChecked] = useState(false);

  // Draft tracking — if the dealer is editing a saved draft, we keep the id so
  // "Save to Drafts" upserts back into the same document.
  const params = useLocalSearchParams<{ draft?: string; resubmit_from?: string; intent?: string }>();
  const [loadedDraftId, setLoadedDraftId] = useState<string | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  // Edit & Re-submit — when present, the Submit form is pre-populated
  // from an existing priced submission and, on final submit, POSTs to
  // `/api/submissions/{resubmitFromId}/resubmit` instead of the normal
  // `/api/submissions` route. The backend retracts the original in the
  // same call and stamps the new record with `-vN` chain metadata.
  const [resubmitFromId, setResubmitFromId] = useState<string | null>(null);
  const [resubmitFromRef, setResubmitFromRef] = useState<string | null>(null);
  const [resubmitLoading, setResubmitLoading] = useState(false);
  // Free-text vehicle entry — turned on when the dealer taps "Enter
  // vehicle manually" at the bottom of the Vehicle Specification
  // section. Used for pre-M&M-catalogue classics (e.g. 1981 Ferrari)
  // and rare imports where the wheel-picker options simply don't
  // exist. Manual submissions are stamped with a sentinel M&M code
  // (`FREETEXT`) on the backend and skip the Kredo variant-range
  // discontinuation notice entirely.
  const [manualEntry, setManualEntry] = useState(false);
  // 3-option modal replacement for Alert.alert (which is single-button-only
  // on React Native Web — the multi-button variant is silently ignored).
  const [resetPromptOpen, setResetPromptOpen] = useState(false);
  // Inline drafts list rendered at the top of the Submit screen so dealers
  // can pick up where they left off without hunting through History.
  type DraftRow = { id: string; label?: string; updated_at?: string; data?: any };
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);

  /** Fetch the dealer's most recent drafts. Silent on failure. */
  const reloadDrafts = useCallback(async () => {
    setDraftsLoading(true);
    try {
      const res = await apiFetch("/api/drafts");
      setDrafts(Array.isArray(res?.drafts) ? res.drafts : []);
    } catch {
      // Silent — drafts list is a convenience, not a blocker.
    } finally {
      setDraftsLoading(false);
    }
  }, []);

  /**
   * Wipe every editable field back to its initial state. Called after either
   * confirming a hard reset OR after successfully saving-as-draft (so the form
   * is fresh for the next vehicle).
   */
  const resetAll = useCallback(() => {
    setMake(null);
    setFuelType(null);
    setYearOfProduction(null);
    setTransmission(null);
    setModel(null);
    setDerivative(null);
    setYearRegistered(null);
    setLicenseDisk(null);
    setLicenseDiskInfo(null);
    setManualLicenseNumber("");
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
    setFactoryWarrantyStatus(null);
    setMaintenancePlanStatus(null);
    setError(null);
    setLoadedDraftId(null);
  }, []);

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
  }), [make, fuelType, yearOfProduction, transmission, model, derivative, yearRegistered, licenseDisk, colour, vin, engineNo, mechanicalRating, cosmeticRating, interiorRating, historyRating, serviceHistory, lastServiceDate, lastServiceMileage, photos, mileage, paintEvidence, paintQuality, accidentDamage, accidentTypes, reconItems, factoryWarrantyStatus, maintenancePlanStatus, servicePlanStatus]);

  /** Restore all form fields from a saved draft payload. */
  const applyDraft = useCallback((d: any) => {
    setMake(d.make_name ?? null);
    setFuelType(d.fuel_type ?? null);
    setYearOfProduction(d.year_of_production ?? null);
    setTransmission(d.transmission ?? null);
    setModel(d.model_name ?? null);
    setDerivative(d.derivative_name ?? null);
    setYearRegistered(d.year_registered ?? null);
    setLicenseDisk(d.license_disk_data ?? null);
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
    if (d.photos && typeof d.photos === "object") {
      setPhotos({
        front_quarter: d.photos.front_quarter ?? "",
        front: d.photos.front ?? "",
        driver_side: d.photos.driver_side ?? "",
        passenger_side: d.photos.passenger_side ?? "",
        rear: d.photos.rear ?? "",
        interior: d.photos.interior ?? "",
      });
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
        ? d.recon_items.map((r: any) => {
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
            return {
              category,
              amount: r?.amount != null ? formatMoneyInput(String(r.amount)) : "",
              photos,
            };
          })
        : [],
    );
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
  }, []);

  // Load draft when navigated to with ?draft=<id>. Runs once on mount / when id changes.
  useEffect(() => {
    const id = params?.draft;
    if (!id || typeof id !== "string") return;
    (async () => {
      try {
        const res = await apiFetch(`/api/drafts/${id}`);
        if (res?.draft?.data) {
          applyDraft(res.draft.data);
          setLoadedDraftId(res.draft.id);
        }
      } catch {
        Alert.alert("Draft not found", "This draft may have been deleted.");
      }
    })();
  }, [params?.draft, applyDraft]);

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
        const res = await apiFetch(`/api/submissions/${id}`);
        const sub = res?.submission;
        if (!sub) throw new Error("not found");
        // Guard: only priced valuations inside the 14d window can be
        // re-submitted. Backend enforces the same rule but a friendly
        // client-side check saves an extra round-trip.
        if (sub.status !== "priced") {
          Alert.alert(
            "Cannot re-submit",
            "Only priced valuations can be edited & re-submitted.",
          );
          setResubmitLoading(false);
          return;
        }
        // Map the submission's `reconditioning_items` shape into the
        // draft's `recon_items` shape so `applyDraft` can reuse its
        // existing normalisation logic (categories, photo migration,
        // amount formatting).
        const draftShape = {
          ...sub,
          recon_items: Array.isArray(sub.reconditioning_items)
            ? sub.reconditioning_items.map((r: any) => ({
                category: r?.category ?? r?.label ?? null,
                amount: r?.amount_zar != null ? String(r.amount_zar) : "",
                photos: Array.isArray(r?.photos)
                  ? r.photos.filter((p: any) => typeof p === "string" && p)
                  : (r?.photo ? [r.photo] : []),
              }))
            : [],
        };
        applyDraft(draftShape);
        // Preserve the licence-disc photo (not part of the draft schema)
        // so admins still see the original disc image on the new record.
        if (typeof sub.license_disk_photo === "string" && sub.license_disk_photo) {
          setLicenseDiskPhoto(sub.license_disk_photo);
        }
        // Copy the "Vehicle Unseen" flag and manual-entry mode across
        // so the re-submit stays on the same valuation track (desktop
        // vs physical, catalogue vs free-text).
        setUnseen(!!sub.unseen);
        setManualEntry(!!sub.manual_entry);
        setResubmitFromId(sub.id);
        setResubmitFromRef(sub.reference || null);
      } catch {
        Alert.alert(
          "Cannot re-submit",
          "The original valuation couldn't be loaded. It may have been retracted already.",
        );
      } finally {
        setResubmitLoading(false);
      }
    })();
  }, [params?.resubmit_from, applyDraft]);

  // Load the drafts list whenever the Submit screen gains focus. This covers
  // both the first mount and any subsequent return from a nested screen.
  useFocusEffect(useCallback(() => {
    reloadDrafts();
  }, [reloadDrafts]));

  /** Load a specific draft into the form (used by the inline drafts card). */
  const openDraft = useCallback(async (id: string) => {
    try {
      const res = await apiFetch(`/api/drafts/${id}`);
      if (res?.draft?.data) {
        applyDraft(res.draft.data);
        setLoadedDraftId(res.draft.id);
      }
    } catch {
      Alert.alert("Draft not found", "This draft may have been deleted.");
      reloadDrafts();
    }
  }, [applyDraft, reloadDrafts]);

  /** Delete a draft from the inline card (with a lightweight confirm). */
  const deleteDraft = useCallback(async (id: string) => {
    // A single-button confirm works on web; for a destructive prompt we
    // use window.confirm on web and Alert.alert on native.
    const proceed = Platform.OS === "web"
      ? (typeof window !== "undefined" ? window.confirm("Delete this draft? This cannot be undone.") : true)
      : await new Promise<boolean>((resolve) => {
          Alert.alert(
            "Delete draft?",
            "This cannot be undone.",
            [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: "Delete", style: "destructive", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) },
          );
        });
    if (!proceed) return;
    try {
      await apiFetch(`/api/drafts/${id}`, { method: "DELETE" });
      // If the currently-loaded draft was deleted, drop the tracking id
      // so the next save creates a fresh document.
      if (loadedDraftId === id) setLoadedDraftId(null);
      reloadDrafts();
    } catch (e: any) {
      Alert.alert("Could not delete draft", e?.message || "Please try again.");
    }
  }, [loadedDraftId, reloadDrafts]);

  /** Save the current in-progress form as a draft and then reset the form. */
  const saveAsDraft = useCallback(async () => {
    setSavingDraft(true);
    setResetPromptOpen(false);
    try {
      const body: any = { data: collectDraftPayload() };
      if (loadedDraftId) body.id = loadedDraftId;
      await apiFetch(`/api/drafts`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      resetAll();
      // Refresh the inline drafts list so the new entry appears immediately.
      reloadDrafts();
      Alert.alert("Saved", "Your progress has been saved as a draft. You can pick it up from the Drafts card at the top of this screen.");
    } catch (e: any) {
      Alert.alert("Could not save draft", e?.message || "Please try again.");
    } finally {
      setSavingDraft(false);
    }
  }, [collectDraftPayload, loadedDraftId, resetAll, reloadDrafts]);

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

  // Fetch options with current filters applied. Called before opening each wheel.
  const fetchOptions = useCallback(async (partial: Partial<Record<string, any>>) => {
    const params = new URLSearchParams();
    if (partial.make ?? make) params.set("make", partial.make ?? make ?? "");
    if (partial.fuel_type ?? fuelType) params.set("fuel_type", partial.fuel_type ?? fuelType ?? "");
    const y = partial.year_of_production ?? yearOfProduction;
    if (y != null) params.set("year_of_production", String(y));
    if (partial.transmission ?? transmission) params.set("transmission", partial.transmission ?? transmission ?? "");
    if (partial.model ?? model) params.set("model", partial.model ?? model ?? "");
    const q = params.toString();
    const data = await apiFetch(`/api/vehicles/options${q ? "?" + q : ""}`);
    setOptions({
      makes: data.makes || [],
      fuel_types: data.fuel_types || [],
      years: data.years || [],
      transmissions: data.transmissions || [],
      models: data.models || [],
      derivatives: data.derivatives || [],
      derivative_mm_codes: data.derivative_mm_codes || {},
    });
  }, [make, fuelType, yearOfProduction, transmission, model]);

  // Whenever a full make/model/derivative triple is available, fetch the
  // manufacture-year range for that variant (unfiltered by year) so we can
  // warn the user when the registration year falls outside the years the
  // variant was actually built (i.e. registered after the model was
  // discontinued).
  useEffect(() => {
    let cancelled = false;
    if (!make || !model || !derivative) {
      setVariantYearRange(null);
      return;
    }
    (async () => {
      const params = new URLSearchParams();
      params.set("make", make);
      params.set("model", model);
      params.set("derivative", derivative);
      try {
        const data = await apiFetch(`/api/vehicles/options?${params.toString()}`);
        const years: number[] = (data.years || []) as number[];
        if (!cancelled && years.length > 0) {
          setVariantYearRange({ min: Math.min(...years), max: Math.max(...years) });
        } else if (!cancelled) {
          setVariantYearRange(null);
        }
      } catch {
        if (!cancelled) setVariantYearRange(null);
      }
    })();
    return () => { cancelled = true; };
  }, [make, model, derivative]);

  const openWheel = async (field: WheelField) => {
    // For the discrete pickers, we don't need to hit the API.
    // Recon-category wheel is also discrete (fixed 5-option list).
    const isDiscrete =
      field === "service_history" ||
      field === "colour" ||
      field === "year_registered" ||
      (typeof field === "string" && field.startsWith("recon_category:"));
    if (!isDiscrete) {
      await fetchOptions({});
    }
    setWheelField(field);
  };

  // Whenever the picks change, clear downstream fields that no longer apply.
  const setMakePick = (v: string) => { setMake(v); setFuelType(null); setYearOfProduction(null); setTransmission(null); setModel(null); setDerivative(null); };
  const setFuelPick = (v: string) => { setFuelType(v); setYearOfProduction(null); setTransmission(null); setModel(null); setDerivative(null); };
  const setYearPick = (v: number) => { setYearOfProduction(v); setTransmission(null); setModel(null); setDerivative(null); };
  const setTransPick = (v: string) => { setTransmission(v); setModel(null); setDerivative(null); };
  const setModelPick = (v: string) => { setModel(v); setDerivative(null); };

  // Apply a decoded licence-disc payload to Section 01 form state. The
  // mapping below MUST stay in sync with the native scan path so the
  // final Submit state is byte-identical whether the scan came from the
  // native camera / native gallery (via `useFocusEffect` below) or from
  // the web desktop in-page file picker (via `handleWebDesktopScan`).
  // Keep the setter calls (and their `(prev) => prev || …` guards)
  // exactly as they were in the original useFocusEffect inline block.
  //
  // CASE-RESOLVER: eNaTIS discs emit the make in SHOUTING-CASE
  // ("TOYOTA", "LAND ROVER"), but the catalogue stores title-case
  // ("Toyota", "Land Rover") and backend `/api/vehicles/options`
  // filters CASE-SENSITIVELY. If `options.makes` is loaded at scan
  // time we resolve to its canonical casing in-line; if not, we stash
  // the raw scanned string into `pendingScannedMake` and kick off a
  // catalogue fetch so the useEffect reconciler below swaps it to the
  // canonical form once `options.makes` populates. Without this, the
  // Fuel Type picker returns zero options for every scan performed
  // before the dealer opens Make / Fuel / Year themselves.
  const [pendingScannedMake, setPendingScannedMake] = useState<string | null>(null);
  const applyLicenseDiskParsed = useCallback((parsed: LicenseDiskInfo | null) => {
    setLicenseDiskInfo(parsed);
    if (!parsed) return;
    // Resolve the vehicle's NUMBER PLATE off the parsed disc.
    //
    // SA licence-disc terminology (confirmed with Dave 2026-10-23, with
    // reference to his Nissan NP200 physical disc):
    //   • "Licence no. / Lisensienr." (e.g. JS38YRGP)
    //     — this IS the alphanumeric NUMBER PLATE and the value
    //     TransUnion queries on. The parser (`_parse_license_disk_string`
    //     in the backend) exposes it as `licenseNumber`, with
    //     `licenceNo` as a legacy alias. This populates the Submit
    //     form's "Registration (Licence Disc)" input.
    //   • "Veh. register no. / Vrt.registernr." (e.g. CFV481X)
    //     — eNaTIS administrative Register / Control Number. The
    //     parser exposes it as `registerNumber` / `registration`. We
    //     do NOT seed Registration from this field — it's displayed
    //     as a muted secondary row in the Decoded card for context
    //     only.
    //
    // Only auto-populate the manual input if the dealer hasn't
    // already typed something.
    const scannedPlate =
      parsed.licenseNumber ||
      (parsed as any).licenceNo ||
      null;
    if (scannedPlate) {
      setManualLicenseNumber((prev) => prev || String(scannedPlate).toUpperCase());
    }
    if (parsed.colour) setColour((prev) => prev || parsed.colour!);
    if (parsed.vin) setVin(parsed.vin);
    if (parsed.engineNo) setEngineNo(parsed.engineNo);
    if (parsed.make) {
      const diskMake = parsed.make.trim();
      const makes = options.makes || [];
      if (makes.length > 0) {
        const match = makes.find(
          (m: any) => String(m).toLowerCase() === diskMake.toLowerCase(),
        );
        setMake((prev) => prev || (match ? String(match) : diskMake));
      } else {
        // Catalogue not loaded yet — defer resolution. Trigger an
        // unfiltered /api/vehicles/options fetch so `options.makes`
        // populates immediately; the reconciler useEffect downstream
        // then swaps to canonical casing.
        setPendingScannedMake(diskMake);
        fetchOptions({}).catch(() => {});
      }
    }
  }, [options.makes, fetchOptions]);

  // Reconcile a stashed scanned make against the catalogue once it
  // loads. Runs on every `options.makes` update. If a case-insensitive
  // match is found and the user hasn't already overridden Make with
  // something else in the meantime, swap to canonical. If no match at
  // all (catalogue coverage gap), fall back to the raw scanned string.
  useEffect(() => {
    if (!pendingScannedMake) return;
    const makes = options.makes || [];
    if (makes.length === 0) return;
    const match = makes.find(
      (m: any) => String(m).toLowerCase() === pendingScannedMake.toLowerCase(),
    );
    if (match) {
      setMake((prev) => (!prev || prev === pendingScannedMake) ? String(match) : prev);
    } else {
      setMake((prev) => prev || pendingScannedMake);
    }
    setPendingScannedMake(null);
  }, [options.makes, pendingScannedMake]);

  // Web desktop (>=1024px): in-page file-picker + decode fallback. On
  // native and narrow web, the Scan button still navigates to `scan.tsx`;
  // this handler is only wired into the web-desktop branch. See
  // `onScanPress` assignment below.
  const [webScanning, setWebScanning] = useState(false);
  const [webScanError, setWebScanError] = useState<string | null>(null);
  // Shared POST + apply used by BOTH the click-to-upload path
  // (`handleWebDesktopScan`) and the drag-and-drop path
  // (`handleDroppedLicenseFile`). Keeping this logic in one place
  // ensures the error-banner wording, loading state, and
  // `applyLicenseDiskParsed` call sequence stay identical across the
  // two entry points.
  const decodeAndApplyLicenseImage = useCallback(async (b64DataUrl: string) => {
    if (webScanning) return;
    setWebScanError(null);
    setWebScanning(true);
    let json: any;
    try {
      json = await apiFetch("/api/vehicles/license-disk/decode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_base64: b64DataUrl }),
      });
    } catch (apiErr: any) {
      setWebScanning(false);
      setWebScanError(
        apiErr?.message ||
          "Could not read the barcode on that photo. Please try a clearer, close-up shot of the license disc.",
      );
      return;
    }
    setWebScanning(false);
    if (json?.raw) setLicenseDisk(json.raw);
    setLicenseDiskPhoto(b64DataUrl);
    applyLicenseDiskParsed(json?.parsed || null);
  }, [webScanning, applyLicenseDiskParsed]);
  // Drag-and-drop entry: validates mime, reads the dropped file into a
  // base64 data URL, then funnels through the shared decoder. Non-image
  // drops surface an inline error without hitting the backend.
  const handleDroppedLicenseFile = useCallback((file: File) => {
    if (webScanning) return;
    if (!file || !file.type || !file.type.startsWith("image/")) {
      setWebScanError("Please drop an image file (JPG, PNG, WEBP, HEIC).");
      return;
    }
    setWebScanError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === "string") {
        decodeAndApplyLicenseImage(result);
      }
    };
    reader.onerror = () => {
      setWebScanError("Could not read the dropped file.");
    };
    try {
      reader.readAsDataURL(file);
    } catch {
      setWebScanError("Could not read the dropped file.");
    }
  }, [webScanning, decodeAndApplyLicenseImage]);
  const handleWebDesktopScan = useCallback(async () => {
    if (webScanning) return;
    setWebScanError(null);
    try {
      const res = await ImagePicker.launchImageLibraryAsync({
        base64: true,
        quality: 0.8,
        allowsEditing: false,
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
      });
      if (res.canceled || !res.assets?.[0]?.base64) return;
      const b64 = `data:image/jpeg;base64,${res.assets[0].base64}`;
      await decodeAndApplyLicenseImage(b64);
    } catch (err: any) {
      setWebScanning(false);
      setWebScanError(err?.message || "Something went wrong reading the photo.");
    }
  }, [webScanning, decodeAndApplyLicenseImage]);

  // ------ License disc parsing on focus ------
  useFocusEffect(
    useCallback(() => {
      (async () => {
        const buf = await storage.getItem<string>(SCAN_BUFFER_KEY, "");
        const parsedStr = await storage.getItem<string>(SCAN_PARSED_KEY, "");
        // Either a raw PDF-417 string, OR an OCR-only parsed payload
        // (backend Gemini fallback) should trigger auto-fill.
        if (buf || parsedStr) {
          if (buf) setLicenseDisk(buf);
          let parsed: LicenseDiskInfo | null = null;
          try {
            parsed = parsedStr
              ? JSON.parse(parsedStr)
              : (buf ? decodeLicenseDisk(buf) : null);
          } catch {
            parsed = buf ? decodeLicenseDisk(buf) : null;
          }
          setLicenseDiskInfo(parsed);
          // --- DIAG (temporary): what shape does licenseDiskInfo have at the
          //     moment the UI will try to render it? Remove once the native
          //     "License Number" bug is pinned.
          try {
            console.log("[DIAG licenseDiskInfo keys]", Object.keys(parsed ?? {}));
            console.log("[DIAG licenseDiskInfo.licenseNumber]", parsed?.licenseNumber);
            console.log("[DIAG licenseDiskInfo.licenceNo]", (parsed as any)?.licenceNo);
            console.log("[DIAG licenseDiskInfo full]", JSON.stringify(parsed));
          } catch (diagErr) {
            console.log("[DIAG licenseDiskInfo] stringify-failed", diagErr);
          }
          // Field mapping lives in `applyLicenseDiskParsed` so the web
          // desktop in-page scan path produces the same Submit state as
          // this native route. `applyLicenseDiskParsed` calls
          // `setLicenseDiskInfo(parsed)` again — a no-op for the second
          // call, kept so the helper is standalone.
          applyLicenseDiskParsed(parsed);
          // Also pull the licence-disc photograph if the scan flow
          // captured one (camera still-frame or gallery upload).
          const photo = await storage.getItem<string>(SCAN_PHOTO_KEY, "");
          if (photo) setLicenseDiskPhoto(photo);
          await storage.removeItem(SCAN_BUFFER_KEY);
          await storage.removeItem(SCAN_PARSED_KEY);
          await storage.removeItem(SCAN_PHOTO_KEY);
        }
      })();
    }, [])
  );

  const pickPhoto = async (key: PhotoKey) => {
    const b64 = await promptPickImage();
    if (b64) setPhotos((p) => ({ ...p, [key]: b64 }));
  };

  /** Prompts the user to Take/Choose a photo and returns a data-URL or null.
   *
   * Platform behaviour:
   *   • Native (iOS/Android): shows an action sheet with "Take Photo" /
   *     "Choose from Library" / "Cancel". Requests the appropriate
   *     permission before launching each source.
   *   • Web: skips the action sheet entirely (Alert.alert can only show
   *     an OK button in the browser) and opens the OS file picker
   *     directly via `launchImageLibraryAsync`. On mobile browsers this
   *     picker also offers "Take Photo" via the underlying <input
   *     type=file capture=environment> element, so no functionality is
   *     lost.
   */
  const promptPickImage = (): Promise<string | null> => {
    if (Platform.OS === "web") {
      // Direct-to-library on web — no permission gate needed, the
      // browser handles it.
      return (async () => {
        const res = await ImagePicker.launchImageLibraryAsync({
          base64: true,
          quality: 0.5,
          allowsEditing: false, // web crop UI is jank; skip it
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
        });
        if (res.canceled || !res.assets?.[0]) return null;
        return toUploadDataUrl(res.assets[0]);
      })();
    }
    return new Promise((resolve) => {
      const done = (uri: string | null) => resolve(uri);
      Alert.alert(
        "Add photo",
        "Would you like to take a photo or choose one from your library?",
        [
          {
            text: "Take Photo",
            onPress: async () => {
              const perm = await ImagePicker.requestCameraPermissionsAsync();
              if (!perm.granted) {
                Alert.alert(
                  "Camera permission needed",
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
              const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
              if (!perm.granted) {
                Alert.alert(
                  "Photo library permission needed",
                  "Enable photo library access in Settings to pick an image.",
                );
                return done(null);
              }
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
    patch: Partial<{ category: ReconCategory | null; amount: string; photos: string[] }>,
  ) => setReconItems((r) => r.map((x, ix) => (ix === i ? { ...x, ...patch } : x)));
  const removeReconItem = (i: number) => setReconItems((r) => r.filter((_, ix) => ix !== i));
  const addReconPhoto = async (i: number) => {
    const b64 = await promptPickImage();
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

  const validate = (): string | null => {
    if (!make || !fuelType || !yearOfProduction || !transmission || !model || !derivative) return "Please complete all vehicle spec fields.";
    if (!yearRegistered) return "Please choose year registered.";
    // Kredo variant-range guard doesn't apply to free-text entries —
    // they explicitly bypass the M&M catalogue so there's no manufacture
    // range to compare against.
    if (!manualEntry && variantYearRange && yearRegistered < variantYearRange.min) {
      return `Registration year cannot be earlier than ${variantYearRange.min} — the first year this variant was built.`;
    }
    if (!mileage || isNaN(parseInt(mileage.replace(/,/g, "")))) return "Enter mileage.";
    // If no VIN from scan and no manual colour picked → force colour.
    if ((!vin || vin === "TBC") && !colour) return "Please pick a colour (or scan the license disc).";
    for (const p of PHOTO_ORDER) if (!photos[p.key]) return `Photo missing: ${p.label}`;
    // Inspection-derived fields — skipped entirely when the dealer
    // toggled "Vehicle Unseen" (a desktop-only valuation request).
    if (!unseen) {
      // Condition ratings must be explicitly chosen — all four pillars.
      if (!mechanicalRating) return "Please rate the mechanical health.";
      if (!cosmeticRating) return "Please rate the cosmetic appearance.";
      if (!interiorRating) return "Please rate the interior condition.";
      if (!historyRating) return "Please rate the general condition.";
      if (!serviceHistory) return "Please choose the service history.";
      if (paintEvidence && !paintQuality) return "Choose the paintwork quality (Excellent, Fair or Poor).";
      if (accidentDamage && accidentTypes.length === 0) return "Select at least one type of previous accident damage.";
      // If a recon line has an amount but no category (or vice versa),
      // stop the dealer submitting so we don't lose or mis-label spend.
      for (let i = 0; i < reconItems.length; i++) {
        const r = reconItems[i];
        const amt = parseFloat((r.amount || "").replace(/,/g, ""));
        const hasAmt = !isNaN(amt) && amt > 0;
        if (r.category && !hasAmt) return `Recon line ${i + 1}: please enter an amount.`;
        if (hasAmt && !r.category) return `Recon line ${i + 1}: please choose a category.`;
      }
    }
    return null;
  };

  const handleSubmit = () => {
    const err = validate();
    if (err) { setError(err); return; }
    setError(null);
    setBillingConfirmOpen(true);
  };

  // Reset every user-editable field back to first-mount defaults.
  // Called after a successful submission so the tab-router's cached
  // submit screen shows an empty form the next time the dealer opens
  // it (previously it would still be filled with the just-submitted
  // vehicle's data — visually looked like a duplicate submission).
  const resetForm = () => {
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
    setFactoryWarrantyStatus(null); setMaintenancePlanStatus(null); setServicePlanStatus(null);
    setVariantYearRange(null);
    setError(null);
    setLoadedDraftId(null);
    setResubmitFromId(null); setResubmitFromRef(null);
    setManualEntry(false);
  };

  const submitInFlight = useRef(false);
  const submitKey = useRef<string | null>(null);
  const performSubmit = async () => {
    // A ref (set synchronously) stops a second tap before React re-renders; the key lets the server ignore a
    // repeat of this same attempt, e.g. a retry after a timeout (APP-4).
    if (submitInFlight.current) return;
    submitInFlight.current = true;
    if (!submitKey.current) submitKey.current = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    setBillingConfirmOpen(false);
    setSubmitting(true);
    setError(null);
    try {
      // Edit & Re-submit: route to the retract-and-replace endpoint so
      // the backend atomically retracts the original and creates a
      // `-vN` version in one call.
      const endpoint = resubmitFromId
        ? `/api/submissions/${resubmitFromId}/resubmit`
        : "/api/submissions";
      const resp: any = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Idempotency-Key": submitKey.current },
        body: JSON.stringify({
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
          vin: vin || "TBC", engine_number: engineNo || "TBC",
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
                  amount_zar: parseFloat((r.amount || "").replace(/,/g, "")),
                  photos: (r.photos || []).slice(0, MAX_RECON_PHOTOS),
                })),
          // Warranty & Maintenance Plan status. Unseen submissions leave
          // these unanswered so we don't record a guess for the AI.
          factory_warranty_status: unseen ? null : factoryWarrantyStatus,
          maintenance_plan_status: unseen ? null : maintenancePlanStatus,
          service_plan_status: unseen ? null : servicePlanStatus,
          billing_accepted: true,
          // Live Submissions Ticker — persisted iff the dealer entered
          // via a "Get Cover" entry point (home hero / quick-action
          // tile). Reads /(app)/submit?intent=cover from the route.
          // Any other entry point (tab bar, "Submit similar", resubmit,
          // draft resume) defaults to false → labelled "for Trade".
          seeking_cover: params.intent === "cover",
        }),
      });
      // If this submission originated from a saved draft, delete the draft now
      // that the vehicle is officially submitted to avoid clutter.
      if (loadedDraftId) {
        try {
          await apiFetch(`/api/drafts/${loadedDraftId}`, { method: "DELETE" });
        } catch {
          /* non-blocking */
        }
      }
      // Aug 2026 fix: reset every form field back to its initial
      // state BEFORE navigating so the tab-router's cached submit
      // screen doesn't repopulate with the just-sent submission next
      // time the dealer opens it. Also fire a native confirmation
      // Alert with the newly-issued submission reference so the
      // dealer sees an explicit "success" before the app whisks them
      // back to Home. Extracted into `resetForm()` for reuse from
      // the "Clear form" affordance elsewhere in the file.
      resetForm();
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
      submitKey.current = null; // the next vehicle is a new attempt
      setSubmittedReference(submittedRef);
      setSubmitting(false);
      setSubmittedModalOpen(true);
    } catch (e: any) {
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
              try { parts.push(JSON.stringify(entry)); } catch { /* skip */ }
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
            options: [...RECON_CATEGORIES],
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

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      {isWebDesktop ? (
        <WebDesktopSubmit
          state={{
            make, fuelType, yearOfProduction, transmission, model, derivative,
            yearRegistered, colour, mileage, vin, engineNo,
            unseen, manualEntry,
            mechanicalRating, cosmeticRating, interiorRating, historyRating,
            serviceHistory, lastServiceDate, lastServiceMileage,
            factoryWarrantyStatus, maintenancePlanStatus, servicePlanStatus,
            photos, paintEvidence, paintQuality, accidentDamage, accidentTypes,
            reconItems, reconTotal,
            submitting, savingDraft, error,
            loadedDraftId, resubmitFromId,
            webScanning, webScanError,
            licenseDiskInfo,
            manualLicenseNumber,
            derivativeMmCode,
          }}
          setters={{
            setMileage, setMechanicalRating, setCosmeticRating,
            setInteriorRating, setHistoryRating,
            setLastServiceDate, setLastServiceMileage,
            setFactoryWarrantyStatus, setMaintenancePlanStatus,
            setServicePlanStatus, setPaintEvidence, setPaintQuality,
            setAccidentDamage, setAccidentTypes, setUnseen,
            setManualEntry, setDatePickerOpen,
            setManualLicenseNumber,
          }}
          actions={{
            router, openWheel, pickPhoto, removePhoto: (k: PhotoKey) =>
              setPhotos((p) => ({ ...p, [k]: "" })),
            addReconItem, updateReconItem, removeReconItem,
            addReconPhoto, removeReconPhoto,
            handleSubmit, handleResetPress,
            onScanPress: handleWebDesktopScan,
            onDroppedImageFile: handleDroppedLicenseFile,
          }}
          colors={colors}
        />
      ) : (
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Back"><Ionicons name="chevron-back" size={22} color={colors.text} /></TouchableOpacity>
          <Text style={styles.headerTitle}>
            {resubmitFromId
              ? "EDIT & RE-SUBMIT"
              : loadedDraftId ? "EDITING DRAFT" : "SUBMIT VEHICLE"}
          </Text>
          <TouchableOpacity
            testID="reset-submission-button"
            onPress={handleResetPress}
            disabled={savingDraft}
            style={{ padding: 6 }}
            accessibilityLabel="Reset or save draft"
          >
            {savingDraft ? (
              <ActivityIndicator color={colors.text} size="small" />
            ) : (
              <Ionicons name="refresh-outline" size={20} color={colors.text} />
            )}
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: tabBarHeight + 40 }]} keyboardShouldPersistTaps="handled">
          {/* Edit & Re-submit banner — surfaces which submission is being
              replaced and reminds the dealer that the original will be
              retracted on submit, and that a fresh R50 will be invoiced
              once TradeAPP prices the new version. */}
          {resubmitFromId ? (
            <View style={styles.resubmitBanner} testID="resubmit-banner">
              <View style={styles.resubmitBannerIcon}>
                <Ionicons name="refresh" size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.resubmitBannerTitle}>
                  Re-submitting {resubmitFromRef || "valuation"}
                </Text>
                <Text style={styles.resubmitBannerSub}>
                  {resubmitLoading
                    ? "Loading original details…"
                    : "The original will be retracted on submit. R50 applies once TradeAPP prices the new version."}
                </Text>
              </View>
            </View>
          ) : null}
          {/* Inline drafts — dealers can resume any in-progress submission
              directly from the top of the Submit screen. Hidden when the
              user is already editing a draft (no need to switch mid-edit)
              or when the list is empty. */}
          {!loadedDraftId && drafts.length > 0 ? (
            <View style={styles.inlineDraftsCard} testID="submit-inline-drafts">
              <View style={styles.inlineDraftsHeader}>
                <View style={styles.inlineDraftsBadge}>
                  <Ionicons name="bookmark-outline" size={14} color={colors.onPrimary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.inlineDraftsTitle}>PICK UP WHERE YOU LEFT OFF</Text>
                  <Text style={styles.inlineDraftsSub}>
                    {drafts.length} saved draft{drafts.length === 1 ? "" : "s"}
                  </Text>
                </View>
                {draftsLoading ? <ActivityIndicator size="small" color={colors.text} /> : null}
              </View>
              <View style={styles.inlineDraftsList}>
                {drafts.slice(0, 5).map((d) => (
                  <View key={d.id} style={styles.inlineDraftRow} testID={`inline-draft-${d.id}`}>
                    <TouchableOpacity
                      style={{ flex: 1 }}
                      onPress={() => openDraft(d.id)}
                      testID={`inline-draft-open-${d.id}`}
                    >
                      <Text style={styles.inlineDraftLabel} numberOfLines={1}>
                        {d.label || "Untitled draft"}
                      </Text>
                      <Text style={styles.inlineDraftMeta}>
                        Updated {d.updated_at ? new Date(d.updated_at).toLocaleString() : "recently"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.inlineDraftDelete}
                      onPress={() => deleteDraft(d.id)}
                      testID={`inline-draft-delete-${d.id}`}
                      accessibilityLabel="Delete draft"
                    >
                      <Ionicons name="trash-outline" size={16} color={colors.danger} />
                    </TouchableOpacity>
                  </View>
                ))}
                {drafts.length > 5 ? (
                  <Text style={styles.inlineDraftsMore}>+ {drafts.length - 5} more in History</Text>
                ) : null}
              </View>
            </View>
          ) : null}

          <Text style={styles.sectionTitle}>IDENTITY</Text>
          <TouchableOpacity testID="scan-license-disk-button" style={styles.scanBtn} onPress={() => router.push({ pathname: "/(app)/scan", params: { returnPath: "submit" } } as any)}>
            <Ionicons name="barcode-outline" size={22} color={colors.text} />
            <View style={{ flex: 1 }}>
              <Text style={styles.scanText}>{licenseDisk ? (scannedIdentity ? "License Disc Decoded" : "Scanned") : "Scan License Disc (optional)"}</Text>
              {licenseDisk && <Text style={styles.scanHint}>Tap to re-scan</Text>}
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          {scannedIdentity && licenseDiskInfo ? (
            <View style={styles.diskInfo}>
              {/* Field 1 — Registration / NUMBER PLATE (printed on the
                  physical disc as "Licence no. / Lisensienr." e.g.
                  JS38YRGP). This is the alphanumeric plate and the
                  value TransUnion queries on. The barcode parser
                  exposes it as `licenseNumber`; older client scans
                  used `licenceNo` as an alias. */}
              {(licenseDiskInfo.licenseNumber || licenseDiskInfo.licenceNo) ? (
                <Text style={styles.diskLine}>
                  Registration: <Text style={styles.diskMono}>{licenseDiskInfo.licenseNumber || licenseDiskInfo.licenceNo}</Text>
                </Text>
              ) : null}
              {/* Field 2 — VIN */}
              {licenseDiskInfo.vin ? (
                <Text style={styles.diskLine}>VIN: <Text style={styles.diskMono}>{licenseDiskInfo.vin}</Text></Text>
              ) : null}
              {/* Field 3 — Engine Number */}
              {licenseDiskInfo.engineNo ? (
                <Text style={styles.diskLine}>Engine Number: <Text style={styles.diskMono}>{licenseDiskInfo.engineNo}</Text></Text>
              ) : null}
              {/* Field 4 — Register / Control No. (printed on the
                  physical disc as "Veh. register no. / Vrt.registernr."
                  e.g. CFV481X). This is an eNaTIS administrative
                  tracking number — NOT the plate. Shown as a muted
                  secondary line to prevent dealers from confusing it
                  with the Registration above. */}
              {(licenseDiskInfo.registerNumber || licenseDiskInfo.vehicleRegisterNo || licenseDiskInfo.registration) ? (
                <Text style={[styles.diskLine, styles.diskLineMuted]}>
                  Register / Control No.: <Text style={styles.diskMono}>{licenseDiskInfo.registerNumber || licenseDiskInfo.vehicleRegisterNo || licenseDiskInfo.registration}</Text>
                </Text>
              ) : null}
              {/* Field 5 — Make (title-cased for display) */}
              {licenseDiskInfo.make ? (
                <Text style={styles.diskLine}>Make: <Text style={styles.diskMono}>{licenseDiskInfo.make}</Text></Text>
              ) : null}
              {/* Field 6 — License Disk Expiry */}
              {licenseDiskInfo.expiryDate ? (
                <Text style={styles.diskLine}>
                  License Disk Expiry: <Text style={styles.diskMono}>{licenseDiskInfo.expiryDate}</Text>
                </Text>
              ) : null}
              {/* Colour editability hint — still useful because colour is
                  the one disc field that stays user-editable via the
                  picker below. */}
              {licenseDiskInfo.colour ? (
                <Text style={styles.diskLine}>
                  Colour: <Text style={styles.diskMono}>{licenseDiskInfo.colour}</Text>
                  <Text style={styles.diskHint}> · editable below</Text>
                </Text>
              ) : (
                <Text style={styles.diskLine}>
                  <Text style={styles.diskHint}>Colour not detected on disc — please pick below.</Text>
                </Text>
              )}
            </View>
          ) : null}
          {/* Colour picker is always available. If the scan decoded a colour it
              pre-fills automatically, but the dealer can still override here
              in case the disc has an outdated or unusual entry. */}
          <Field
            label="Colour"
            value={colour}
            hint={licenseDiskInfo?.colour ? "Change colour" : "Choose colour"}
            onPress={() => openWheel("colour")}
            testID="pick-colour"
          />
          {!scannedIdentity ? (
            <View style={styles.tbcRow}>
              <Text style={styles.tbcLabel}>VIN & Engine will default to <Text style={styles.tbcHl}>TBC</Text> until scanned.</Text>
            </View>
          ) : null}

          <Text style={styles.sectionTitle}>VEHICLE SPECIFICATION</Text>
          {manualEntry ? (
            <>
              {/* Manual / free-text mode — for vehicles older than the
                  M&M catalogue or rare imports not in the picker.
                  Values are typed straight into the payload; the
                  backend stamps them with a sentinel `FREETEXT` M&M
                  code so the valuation pipeline knows to skip the
                  Kredo variant lookup. */}
              <View style={styles.manualBanner} testID="manual-entry-banner">
                <Ionicons name="create-outline" size={16} color={colors.warning} />
                <Text style={styles.manualBannerText}>
                  Manual entry — this submission won&apos;t carry an M&amp;M code and will be tagged for admin review.
                </Text>
              </View>
              <ManualTextField styles={styles} colors={colors} label="Make" value={make} onChange={setMake} testID="pick-make" hint="e.g. Ferrari" />
              <ManualTextField styles={styles} colors={colors} label="Fuel Type" value={fuelType} onChange={setFuelType} testID="pick-fuel" hint="e.g. Petrol" />
              <ManualTextField
                styles={styles} colors={colors}
                label="Year of Production"
                value={yearOfProduction?.toString() ?? null}
                onChange={(v) => setYearOfProduction(v ? parseInt(v, 10) : null)}
                testID="pick-yop"
                hint="e.g. 1981"
                numeric
                maxLength={4}
              />
              <ManualTextField styles={styles} colors={colors} label="Transmission" value={transmission} onChange={setTransmission} testID="pick-trans" hint="Manual / Automatic" />
              <ManualTextField styles={styles} colors={colors} label="Model" value={model} onChange={setModel} testID="pick-model" hint="e.g. 308 GTSi" />
              <ManualTextField styles={styles} colors={colors} label="Derivative" value={derivative} onChange={setDerivative} testID="pick-deriv" hint="e.g. 2.9 V8 Coupe" />
              <ManualTextField
                styles={styles} colors={colors}
                label="Year Registered"
                value={yearRegistered?.toString() ?? null}
                onChange={(v) => setYearRegistered(v ? parseInt(v, 10) : null)}
                testID="pick-yr-reg"
                hint="e.g. 1981"
                numeric
                maxLength={4}
              />
            </>
          ) : (
            <>
              <Field label="Make" value={make} onPress={() => openWheel("make")} testID="pick-make" />
              <Field label="Fuel Type" value={fuelType} onPress={() => make ? openWheel("fuel_type") : setError("Choose Make first")} testID="pick-fuel" />
              <Field label="Year of Production" value={yearOfProduction?.toString() ?? null} onPress={() => fuelType ? openWheel("year_of_production") : setError("Choose Fuel first")} testID="pick-yop" />
              <Field label="Transmission" value={transmission} onPress={() => yearOfProduction ? openWheel("transmission") : setError("Choose Year first")} testID="pick-trans" />
              <Field label="Model" value={model} onPress={() => transmission ? openWheel("model") : setError("Choose Transmission first")} testID="pick-model" />
              <Field label="Derivative" value={derivative} onPress={() => model ? openWheel("derivative") : setError("Choose Model first")} testID="pick-deriv" />
              {derivativeMmCode ? (
                <View style={styles.mmCodeHint} testID="submit-derivative-mm-code">
                  <Text style={styles.mmCodeHintLabel}>M&M code</Text>
                  <Text style={styles.mmCodeHintValue}>{derivativeMmCode}</Text>
                </View>
              ) : null}
              <Field label="Year Registered" value={yearRegistered?.toString() ?? null} onPress={() => openWheel("year_registered")} testID="pick-yr-reg" />
            </>
          )}
          {/* Manual-entry toggle — sits at the very end of the Vehicle
              Specification group so it doesn't distract from the
              picker path for the 99% case. */}
          <TouchableOpacity
            style={styles.manualToggle}
            onPress={() => {
              // Flipping mode clears any half-completed picker state
              // so we never send a "make from picker + year_of_production
              // typed in" hybrid payload the backend can't square with
              // the Kredo catalogue.
              setManualEntry((v) => {
                const next = !v;
                setMake(null); setFuelType(null); setYearOfProduction(null);
                setTransmission(null); setModel(null); setDerivative(null);
                setYearRegistered(null);
                setVariantYearRange(null);
                setError(null);
                return next;
              });
            }}
            testID="toggle-manual-entry"
            activeOpacity={0.75}
          >
            <Ionicons
              name={manualEntry ? "list-outline" : "create-outline"}
              size={16}
              color={colors.primary}
            />
            <Text style={styles.manualToggleText}>
              {manualEntry
                ? "Switch back to the model picker"
                : "Can't find your vehicle? Enter manually"}
            </Text>
          </TouchableOpacity>
          {(() => {
            // Show a contextual notice about registration year vs the
            // variant's actual manufacture range from Kredo. Skipped
            // entirely for free-text entries since they don't carry
            // an M&M variant reference.
            if (manualEntry) return null;
            if (!yearRegistered || !variantYearRange) return null;
            const { min, max } = variantYearRange;
            if (yearRegistered < min) {
              return (
                <View style={styles.regNoticeErr} testID="reg-notice-before-manuf">
                  <Ionicons name="close-circle" size={14} color={colors.danger} />
                  <Text style={styles.regNoticeErrText}>
                    This variant was first manufactured in {min}. Registration in {yearRegistered} isn&apos;t possible for this model.
                  </Text>
                </View>
              );
            }
            if (yearRegistered > max) {
              return (
                <View style={styles.regNoticeWarn} testID="reg-notice-post-discontinued">
                  <Ionicons name="alert-circle" size={14} color={colors.warning} />
                  <Text style={styles.regNoticeWarnText}>
                    This variant was discontinued after {max}. Your vehicle is registered in {yearRegistered} — you can still submit, but TradeAPP will use {max} as the reference model year for valuation.
                  </Text>
                </View>
              );
            }
            return (
              <View style={styles.regNoticeOk} testID="reg-notice-ok">
                <Ionicons name="checkmark-circle" size={14} color={colors.success} />
                <Text style={styles.regNoticeOkText}>
                  Manufactured {min}–{max}. Registration year matches.
                </Text>
              </View>
            );
          })()}

          {/* ---- Vehicle Unseen toggle ----
              Sits between the identity section and the condition rating
              so the dealer sees it BEFORE they start rating anything.
              Toggling it ON hides the condition, service-history,
              damage and reconditioning sections entirely (see the
              `{!unseen && ...}` guards below), relaxes backend
              validation, and stamps the resulting valuation with the
              "Vehicle Unseen, Subject to View & Less to Spend" banner
              across the PDF and every UI. */}
          <View style={styles.unseenBox}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.unseenTitle}>
                <Ionicons name="eye-off-outline" size={13} color={colors.textSecondary} />  Vehicle Unseen — Subject to View
              </Text>
              <Text style={styles.unseenHint}>
                Turn this on if you have NOT physically inspected the vehicle.
                Condition rating, service history, damage & reconditioning will
                be skipped. TradeAPP will price it as an unseen desktop
                valuation ({'"Less to Spend"'}).
              </Text>
            </View>
            <TouchableOpacity
              testID="unseen-toggle"
              accessibilityRole="switch"
              accessibilityState={{ checked: unseen }}
              onPress={() => setUnseen((v) => !v)}
              style={[styles.unseenSwitch, unseen && styles.unseenSwitchOn]}
            >
              <View style={[styles.unseenKnob, unseen && styles.unseenKnobOn]} />
            </TouchableOpacity>
          </View>

          {!unseen ? (
          <>
          <Text style={styles.sectionTitle}>CONDITION</Text>
          <Text style={styles.sectionHint}>
            Four pillars — weighted average forms the overall condition score
            (Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%).
          </Text>

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>Mechanical Health</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(mechanicalRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(mechanicalRating, colors) }]}>
                {mechanicalRating != null ? `${mechanicalRating}/10 · ${ratingLabelFor(mechanicalRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={mechanicalRating} onChange={setMechanicalRating} />

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>Cosmetic Appearance</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(cosmeticRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(cosmeticRating, colors) }]}>
                {cosmeticRating != null ? `${cosmeticRating}/10 · ${ratingLabelFor(cosmeticRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={cosmeticRating} onChange={setCosmeticRating} />

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>Interior Condition</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(interiorRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(interiorRating, colors) }]}>
                {interiorRating != null ? `${interiorRating}/10 · ${ratingLabelFor(interiorRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={interiorRating} onChange={setInteriorRating} />

          <View style={styles.ratingHeader}>
            <Text style={styles.ratingTitle}>General Condition</Text>
            <View style={[styles.ratingBadge, { borderColor: ratingColor(historyRating, colors) }]}>
              <Text style={[styles.ratingBadgeText, { color: ratingColor(historyRating, colors) }]}>
                {historyRating != null ? `${historyRating}/10 · ${ratingLabelFor(historyRating)}` : "Not rated"}
              </Text>
            </View>
          </View>
          <RatingDots value={historyRating} onChange={setHistoryRating} />

          <Text style={styles.sectionTitle}>SERVICE HISTORY</Text>
          <Field label="Service History" value={serviceHistory} hint="Choose service history" onPress={() => openWheel("service_history")} testID="pick-service" />
          <View style={styles.row2}>
            <View style={{ flex: 1 }}>
              <Text style={styles.subLabel}>LAST SERVICE DATE</Text>
              <TouchableOpacity
                testID="pick-last-service-date"
                style={styles.dateBtn}
                onPress={() => setDatePickerOpen(true)}
              >
                <Ionicons name="calendar-outline" size={16} color={colors.textSecondary} />
                <Text style={[styles.dateBtnText, !lastServiceDate && styles.dateBtnPlaceholder]}>
                  {lastServiceDate ? (lastServiceDate === "TBC" ? "TBC" : formatIsoMonthYear(lastServiceDate)) : "Tap to pick"}
                </Text>
              </TouchableOpacity>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.subLabel}>LAST SERVICE MILEAGE</Text>
              <TextInput style={styles.input} value={lastServiceMileage} onChangeText={(t) => setLastServiceMileage(formatMoneyInput(t))} placeholder="TBC" placeholderTextColor={colors.textDisabled} keyboardType="numeric" />
            </View>
          </View>

          {/* --- Factory Warranty, Maintenance Plan & Service Plan --- */}
          <Text style={styles.sectionTitle}>WARRANTY, MAINTENANCE &amp; SERVICE PLAN</Text>
          <Text style={styles.helpText}>
            Is the vehicle under Factory Warranty, Maintenance Plan and/or Service Plan?
          </Text>
          <View style={styles.warrantyRow}>
            <Text style={styles.warrantyLabel}>Factory Warranty</Text>
            <View style={styles.segRow}>
              {(["active", "expired"] as const).map((v) => {
                const on = factoryWarrantyStatus === v;
                return (
                  <TouchableOpacity
                    key={v}
                    testID={`fw-${v}`}
                    style={[styles.segBtn, on && (v === "active" ? styles.segBtnOnActive : styles.segBtnOnExpired)]}
                    onPress={() => setFactoryWarrantyStatus(on ? null : v)}
                  >
                    <Ionicons
                      name={v === "active" ? "shield-checkmark" : "close-circle"}
                      size={14}
                      color={on ? "#fff" : colors.textSecondary}
                    />
                    <Text style={[styles.segBtnText, on && styles.segBtnTextOn]}>
                      {v === "active" ? "Active" : "Expired"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <View style={styles.warrantyRow}>
            <Text style={styles.warrantyLabel}>Maintenance Plan</Text>
            <View style={styles.segRow}>
              {(["active", "expired"] as const).map((v) => {
                const on = maintenancePlanStatus === v;
                return (
                  <TouchableOpacity
                    key={v}
                    testID={`mp-${v}`}
                    style={[styles.segBtn, on && (v === "active" ? styles.segBtnOnActive : styles.segBtnOnExpired)]}
                    onPress={() => setMaintenancePlanStatus(on ? null : v)}
                  >
                    <Ionicons
                      name={v === "active" ? "construct" : "close-circle"}
                      size={14}
                      color={on ? "#fff" : colors.textSecondary}
                    />
                    <Text style={[styles.segBtnText, on && styles.segBtnTextOn]}>
                      {v === "active" ? "Active" : "Expired"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <View style={styles.warrantyRow}>
            <Text style={styles.warrantyLabel}>Service Plan</Text>
            <View style={styles.segRow}>
              {(["active", "expired"] as const).map((v) => {
                const on = servicePlanStatus === v;
                return (
                  <TouchableOpacity
                    key={v}
                    testID={`sp-${v}`}
                    style={[styles.segBtn, on && (v === "active" ? styles.segBtnOnActive : styles.segBtnOnExpired)]}
                    onPress={() => setServicePlanStatus(on ? null : v)}
                  >
                    <Ionicons
                      name={v === "active" ? "build" : "close-circle"}
                      size={14}
                      color={on ? "#fff" : colors.textSecondary}
                    />
                    <Text style={[styles.segBtnText, on && styles.segBtnTextOn]}>
                      {v === "active" ? "Active" : "Expired"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          </>
          ) : null}
          {/* --- end !unseen: CONDITION + SERVICE HISTORY --- */}

          <Text style={styles.sectionTitle}>ODOMETER</Text>
          <TextInput testID="mileage-input" style={styles.input} value={mileage} onChangeText={(t) => setMileage(formatMoneyInput(t))} placeholder="Current mileage (km)" placeholderTextColor={colors.textDisabled} keyboardType="numeric" />

          <Text style={styles.sectionTitle}>PHOTOS</Text>
          <View style={styles.photoGrid}>
            {PHOTO_ORDER.map((p) => (
              <TouchableOpacity key={p.key} style={styles.photoBox} onPress={() => pickPhoto(p.key)} testID={`photo-${p.key}`}>
                {photos[p.key] ? (
                  <Image source={{ uri: photos[p.key] }} style={styles.photo} />
                ) : (
                  <View style={styles.photoEmpty}>
                    <Ionicons name="camera-outline" size={20} color={colors.textSecondary} />
                  </View>
                )}
                <Text style={styles.photoLabel} numberOfLines={1}>{p.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {!unseen ? (
          <>
          <Text style={styles.sectionTitle}>DAMAGE</Text>
          <TouchableOpacity
            style={styles.checkRow}
            onPress={() => {
              setPaintEvidence((v) => {
                const next = !v;
                if (!next) setPaintQuality(null);
                return next;
              });
            }}
            testID="toggle-paint"
          >
            <View style={[styles.checkbox, paintEvidence && styles.checkboxOn]}>{paintEvidence ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}</View>
            <Text style={styles.checkText}>Evidence of paint work</Text>
          </TouchableOpacity>
          {paintEvidence ? (
            <View style={styles.subPanel}>
              <Text style={styles.subPanelLabel}>Paint repair quality</Text>
              <View style={styles.pillRow}>
                {PAINT_QUALITY_OPTIONS.map((q) => {
                  const active = paintQuality === q;
                  return (
                    <TouchableOpacity
                      key={q}
                      testID={`paint-quality-${q.toLowerCase()}`}
                      onPress={() => setPaintQuality(q)}
                      style={[styles.pill, active && styles.pillActive]}
                    >
                      <Text style={[styles.pillText, active && styles.pillTextActive]}>{q}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ) : null}

          <TouchableOpacity
            style={styles.checkRow}
            onPress={() => {
              setAccidentDamage((v) => {
                const next = !v;
                if (!next) setAccidentTypes([]);
                return next;
              });
            }}
            testID="toggle-accident"
          >
            <View style={[styles.checkbox, accidentDamage && styles.checkboxOn]}>{accidentDamage ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}</View>
            <Text style={styles.checkText}>Evidence of previous accident damage</Text>
          </TouchableOpacity>
          {accidentDamage ? (
            <View style={styles.subPanel}>
              <Text style={styles.subPanelLabel}>Damage identified · select all that apply</Text>
              {ACCIDENT_DAMAGE_OPTIONS.map((opt) => {
                const on = accidentTypes.includes(opt);
                return (
                  <TouchableOpacity
                    key={opt}
                    testID={`accident-type-${opt.split(" ")[0].toLowerCase()}`}
                    style={styles.subCheckRow}
                    onPress={() => {
                      setAccidentTypes((prev) =>
                        prev.includes(opt) ? prev.filter((x) => x !== opt) : [...prev, opt]
                      );
                    }}
                  >
                    <View style={[styles.checkbox, on && styles.checkboxOn]}>
                      {on ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}
                    </View>
                    <Text style={styles.checkText}>{opt}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}

          <Text style={styles.sectionTitle}>RECONDITIONING COSTS</Text>
          <Text style={styles.sectionHint}>
            Add a line per area of the vehicle that needs work. Pick a category,
            enter your estimate, and attach up to {MAX_RECON_PHOTOS} photos to
            show what needs to be done.
          </Text>
          {reconItems.map((item, i) => (
            <View key={i} style={styles.reconCard}>
              <View style={styles.reconCardHeadRow}>
                <TouchableOpacity
                  testID={`recon-category-${i}`}
                  style={[styles.input, styles.reconCategoryBtn, !item.category && styles.reconCategoryBtnEmpty]}
                  onPress={() => openWheel(`recon_category:${i}` as WheelField)}
                >
                  <Text
                    style={[styles.reconCategoryText, !item.category && styles.reconCategoryTextEmpty]}
                    numberOfLines={1}
                  >
                    {item.category || "Choose area"}
                  </Text>
                  <Ionicons name="chevron-down" size={14} color={colors.textSecondary} />
                </TouchableOpacity>
                <TextInput
                  style={[styles.input, styles.reconAmountInput]}
                  value={item.amount}
                  onChangeText={(v) => updateReconItem(i, { amount: formatMoneyInput(v) })}
                  placeholder="R"
                  placeholderTextColor={colors.textDisabled}
                  keyboardType="numeric"
                  testID={`recon-amount-${i}`}
                />
                <TouchableOpacity
                  style={styles.reconRemove}
                  onPress={() => removeReconItem(i)}
                  testID={`recon-remove-${i}`}
                 accessibilityRole="button" accessibilityLabel="Close">
                  <Ionicons name="close" size={16} color={colors.danger} />
                </TouchableOpacity>
              </View>

              {/* Photo strip — up to MAX_RECON_PHOTOS thumbnails, then an
                  Add button. Tapping a thumbnail removes that photo. */}
              <View style={styles.reconPhotoStrip}>
                {(item.photos || []).map((p, pIdx) => (
                  <TouchableOpacity
                    key={pIdx}
                    style={styles.reconPhotoThumbWrap}
                    onPress={() => removeReconPhoto(i, pIdx)}
                    testID={`recon-photo-${i}-${pIdx}`}
                    accessibilityLabel="Tap to remove photo"
                  >
                    <Image source={{ uri: p }} style={styles.reconPhotoThumb} />
                    <View style={styles.reconPhotoBadge}>
                      <Ionicons name="close" size={10} color="#fff" />
                    </View>
                  </TouchableOpacity>
                ))}
                {(item.photos?.length ?? 0) < MAX_RECON_PHOTOS ? (
                  <TouchableOpacity
                    style={styles.reconPhotoAddBtn}
                    onPress={() => addReconPhoto(i)}
                    testID={`recon-photo-add-${i}`}
                  >
                    <Ionicons name="camera-outline" size={18} color={colors.text} />
                    <Text style={styles.reconPhotoAddText}>
                      {(item.photos?.length ?? 0) === 0
                        ? "Add photo"
                        : `${(item.photos?.length ?? 0)}/${MAX_RECON_PHOTOS}`}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <Text style={styles.reconPhotoMaxText}>
                    Max {MAX_RECON_PHOTOS} photos
                  </Text>
                )}
              </View>
            </View>
          ))}
          <TouchableOpacity style={styles.reconAdd} onPress={addReconItem} testID="add-recon">
            <Ionicons name="add" size={16} color={colors.text} />
            <Text style={styles.reconAddText}>ADD RECON LINE</Text>
          </TouchableOpacity>
          {reconTotal > 0 ? <Text style={styles.reconTotal}>Total reconditioning: R {reconTotal.toFixed(2)}</Text> : null}
          </>
          ) : null}
          {/* --- end !unseen: DAMAGE + RECONDITIONING --- */}

          {error ? <Text style={styles.error}>{error}</Text> : null}
          <TouchableOpacity style={[styles.submitBtn, submitting && styles.submitBtnDisabled]} onPress={handleSubmit} disabled={submitting} testID="submit-button">
            {submitting ? <ActivityIndicator color={colors.onPrimary} /> : (<><Ionicons name="paper-plane" size={18} color={colors.onPrimary} /><Text style={styles.submitBtnText}>Submit for Pricing</Text></>)}
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
      )}

      <WheelPicker
        visible={wheelField != null}
        title={wheelProps.title}
        options={wheelProps.options}
        value={wheelProps.value}
        onSelect={wheelProps.onSelect}
        onClose={() => setWheelField(null)}
        formatter={wheelProps.formatter}
        testID={`wheel-${wheelField ?? "none"}`}
      />

      <MonthYearPicker
        visible={datePickerOpen}
        value={lastServiceDate || null}
        onSelect={(iso) => setLastServiceDate(iso)}
        onClose={() => setDatePickerOpen(false)}
      />

      {/* Billing confirmation */}
      <Modal visible={billingConfirmOpen} transparent animationType="fade" onRequestClose={() => setBillingConfirmOpen(false)}>
        <View style={styles.billBackdrop}>
          <View style={styles.billCard} testID="billing-confirm-modal">
            <View style={styles.billHeader}>
              <Ionicons name="cash-outline" size={22} color={colors.text} />
              <Text style={styles.billTitle}>CONFIRM SUBMISSION</Text>
            </View>
            <View style={{ padding: spacing.md }}>
              <View style={styles.billFeeBox}>
                <Text style={styles.billFeeAmount}>R50.00</Text>
                <Text style={styles.billFeeCaption}>per submission · incl. VAT</Text>
              </View>
              <Text style={styles.billNote}>Charged when you submit, whether or not TradeAPP makes an offer.</Text>
              <TouchableOpacity testID="billing-confirm-check" style={styles.billCheckRow} onPress={() => setBillingAckChecked((v) => !v)}>
                <View style={[styles.checkbox, billingAckChecked && styles.checkboxOn]}>{billingAckChecked ? <Ionicons name="checkmark" size={14} color={colors.onPrimary} /> : null}</View>
                <Text style={styles.checkText}>I agree to the R50 fee for this submission.</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.billFooter}>
              <TouchableOpacity style={styles.billCancel} onPress={() => { setBillingConfirmOpen(false); setBillingAckChecked(false); }} testID="billing-confirm-cancel"><Text style={styles.billCancelText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.billOk, !billingAckChecked && { opacity: 0.4 }]} disabled={!billingAckChecked} onPress={() => { setBillingAckChecked(false); performSubmit(); }} testID="billing-confirm-submit">
                <Ionicons name="paper-plane" size={16} color={colors.onPrimary} />
                <Text style={styles.billOkText}>Confirm & Submit</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      {/* Post-submit confirmation modal — cross-platform replacement
          for `Alert.alert` (a no-op on react-native-web). Navigation
          now fires from the OK handler (not from performSubmit) to
          avoid a native-iOS modal-present vs. tab-switch race that
          intermittently stranded the dealer with an unresponsive OK
          button. */}
      <Modal
        visible={submittedModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          // Android back-button / RN-Web ESC: perform the same
          // close-then-navigate as the OK button so the dealer never
          // gets stranded on the Submit tab with a cleared form.
          setSubmittedModalOpen(false);
          setSubmittedReference(null);
          router.replace("/(app)/history");
        }}
      >
        <View style={styles.billBackdrop}>
          <View style={styles.billCard} testID="submitted-confirm-modal">
            <View style={styles.billHeader}>
              <Ionicons name="checkmark-circle" size={22} color="#059669" />
              <Text style={styles.billTitle}>VEHICLE SUBMITTED</Text>
            </View>
            <View style={{ padding: spacing.md }}>
              <Text style={styles.billNote}>
                {submittedReference
                  ? `Your submission ${submittedReference} was received and is now visible under My Evaluations. TradeAPP will price it and notify you when the offer is ready.`
                  : "Your submission was received and is now visible under My Evaluations. TradeAPP will price it and notify you when the offer is ready."}
              </Text>
            </View>
            <View style={styles.billFooter}>
              <TouchableOpacity
                style={styles.billOk}
                onPress={() => {
                  // Nov 2026 P1 fix: close modal state FIRST (sync),
                  // then route to the History tab where the dealer can
                  // see their new submission. history.tsx re-fetches on
                  // focus via useFocusEffect, so no cache invalidation
                  // is required. Navigating here (not in performSubmit)
                  // eliminates the race against the native-iOS modal.
                  setSubmittedModalOpen(false);
                  setSubmittedReference(null);
                  router.replace("/(app)/history");
                }}
                testID="submitted-confirm-ok"
              >
                <Ionicons name="checkmark" size={16} color={colors.onPrimary} />
                <Text style={styles.billOkText}>OK</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      <Modal
        visible={resetPromptOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setResetPromptOpen(false)}
      >
        <View style={styles.resetBackdrop}>
          <View style={styles.resetCard} testID="reset-prompt-modal">
            <View style={styles.resetHeader}>
              <Ionicons name="refresh-circle-outline" size={22} color={colors.text} />
              <Text style={styles.resetTitle}>RESET SUBMISSION?</Text>
            </View>
            <View style={{ padding: spacing.md }}>
              <Text style={styles.resetBody}>
                Would you like to save your progress as a draft so you can come back to it later, or discard everything and start again?
              </Text>
            </View>
            <View style={styles.resetFooter}>
              <TouchableOpacity
                style={styles.resetCancel}
                onPress={() => setResetPromptOpen(false)}
                testID="reset-prompt-cancel"
              >
                <Text style={styles.resetCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.resetDiscard}
                onPress={confirmHardReset}
                testID="reset-prompt-discard"
              >
                <Ionicons name="trash-outline" size={14} color={colors.danger} />
                <Text style={styles.resetDiscardText}>Discard</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.resetSave}
                onPress={saveAsDraft}
                disabled={savingDraft}
                testID="reset-prompt-save-draft"
              >
                {savingDraft ? (
                  <ActivityIndicator size="small" color={colors.onPrimary} />
                ) : (
                  <Ionicons name="bookmark-outline" size={14} color={colors.onPrimary} />
                )}
                <Text style={styles.resetSaveText}>Save Draft</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

