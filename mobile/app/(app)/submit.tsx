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

type PhotoKey = "front_quarter" | "front" | "driver_side" | "passenger_side" | "rear" | "interior";
const PHOTO_ORDER: { key: PhotoKey; label: string }[] = [
  { key: "front_quarter", label: "Front Quarter" },
  { key: "front", label: "Front" },
  { key: "driver_side", label: "Driver's Side" },
  { key: "passenger_side", label: "Passenger Side" },
  { key: "rear", label: "Rear" },
  { key: "interior", label: "Interior" },
];

const SERVICE_HISTORY = [
  "Full Service History with Agents",
  "Full Service History with Agents & Non-Agents",
  "Partial Service History",
  "No Service History",
] as const;
type ServiceHistory = typeof SERVICE_HISTORY[number];
const COLOURS = ["White", "Black", "Silver", "Grey", "Blue", "Red", "Green", "Yellow", "Orange", "Brown", "Beige", "Gold", "Maroon"];

const PAINT_QUALITY_OPTIONS = ["Excellent", "Fair", "Poor"] as const;
type PaintQuality = typeof PAINT_QUALITY_OPTIONS[number];

const ACCIDENT_DAMAGE_OPTIONS = [
  "Cosmetic",
  "Structural",
  "Mechanical",
  "Glass",
  "Electrical / Functional",
] as const;
type AccidentDamageType = typeof ACCIDENT_DAMAGE_OPTIONS[number];

// Reconditioning categories — each recon line item is tagged with one of
// these so admins/valuers can see at a glance what area of the vehicle
// needs money spent. "Windscreen" lives here (rather than as its own
// condition-rating field) because chipped/cracked screens are always a
// spend line, never just a rating.
const RECON_CATEGORIES = [
  "Bodywork",
  "Interior / Trim",
  "Mechanical",
  "Rims",
  "Tyres",
  "Valet",
  "Windscreen",
] as const;
type ReconCategory = typeof RECON_CATEGORIES[number];
// Max photos a dealer can attach per recon line item.
const MAX_RECON_PHOTOS = 5;

// Colour-code a 1-10 condition rating: 1-3 red, 4-6 yellow, 7-10 green.
// Kept muted so it plays well with the strict monochrome theme.
const ratingColor = (n: number | null, colors: Palette): string => {
  if (n == null || n <= 0) return colors.border;
  if (n <= 3) return "#C0392B"; // red
  if (n <= 6) return "#D4AC0D"; // yellow
  return "#27AE60"; // green
};
const ratingLabelFor = (n: number | null): string => {
  if (n == null || n <= 0) return "Not rated";
  if (n <= 3) return "Poor";
  if (n <= 6) return "Fair";
  return "Good";
};

type WheelField =
  | "make" | "fuel_type" | "year_of_production" | "transmission"
  | "model" | "derivative" | "year_registered" | "colour"
  | "service_history"
  // Each recon row's category picker uses "recon_category:<index>".
  | `recon_category:${number}`;

/**
 * Free-text spec field used when the dealer is entering a vehicle
 * manually (see the "Enter manually" toggle on the Submit screen).
 *
 * NOTE: This is intentionally defined at MODULE scope (not inline
 * inside SubmitVehicle) — RN unmounts/remounts a fresh component on
 * every parent render if it's declared inside the parent function,
 * which drops the TextInput's focus and dismisses the on-screen
 * keyboard after every keystroke on real devices. Hoisting it here
 * keeps the component identity stable across re-renders so typing
 * stays smooth. The `styles`/`colors` are passed as props so the
 * component still respects the active theme.
 */
type ManualTextFieldProps = {
  label: string;
  value: string | null;
  onChange: (v: string) => void;
  testID?: string;
  hint?: string;
  numeric?: boolean;
  maxLength?: number;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  styles: any;
  colors: any;
};

const ManualTextField = ({
  label,
  value,
  onChange,
  testID,
  hint,
  numeric,
  maxLength,
  autoCapitalize = "words",
  styles,
  colors,
}: ManualTextFieldProps) => (
  <View style={styles.field} testID={testID}>
    <View style={{ flex: 1 }}>
      <Text style={styles.fieldLabel}>{label.toUpperCase()}</Text>
      <TextInput
        value={value ?? ""}
        onChangeText={(t) => onChange(numeric ? t.replace(/[^0-9]/g, "") : t)}
        placeholder={hint || "Type here"}
        placeholderTextColor={colors.textSecondary}
        keyboardType={numeric ? "number-pad" : "default"}
        maxLength={maxLength}
        autoCapitalize={numeric ? "none" : autoCapitalize}
        style={styles.fieldValueInput}
        testID={testID ? `${testID}-input` : undefined}
      />
    </View>
  </View>
);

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

const makeStyles = (colors: Palette) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: spacing.md, paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.paper },
  headerTitle: { color: colors.text, fontSize: 17, fontWeight: "800", fontFamily: fonts.heading, letterSpacing: 0.3 },
  scroll: { padding: spacing.md, gap: spacing.sm },
  sectionTitle: { color: colors.textSecondary, fontSize: 11, fontWeight: "800", letterSpacing: 2, marginTop: spacing.md, marginBottom: 4, textTransform: "uppercase" },
  regNoticeWarn: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 6,
    marginBottom: 4,
    padding: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.warning,
    backgroundColor: colors.paper,
  },
  regNoticeWarnText: { flex: 1, color: colors.warning, fontSize: 11, lineHeight: 16, fontWeight: "700" },
  regNoticeErr: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 6,
    marginBottom: 4,
    padding: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.paper,
  },
  regNoticeErrText: { flex: 1, color: colors.danger, fontSize: 11, lineHeight: 16, fontWeight: "700" },
  regNoticeOk: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 6,
    marginBottom: 4,
    padding: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
  },
  regNoticeOkText: { flex: 1, color: colors.textSecondary, fontSize: 11, lineHeight: 15 },
  sectionHint: { color: colors.textSecondary, fontSize: 12, marginBottom: spacing.sm, fontStyle: "italic" },

  field: { flexDirection: "row", alignItems: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 14, marginBottom: 8 },
  fieldLabel: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1.5, marginBottom: 3 },
  fieldValue: { color: colors.text, fontSize: 15, fontWeight: "700" },
  fieldValuePlaceholder: { color: colors.textDisabled, fontWeight: "500" },
  // M&M catalogue code helper line shown directly under the Derivative
  // picker once a derivative is selected. Reads from the authoritative
  // mapping returned by `/api/vehicles/options`. Deliberately low-key
  // (muted label + mono value) so it never competes with the picker.
  mmCodeHint: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginTop: -4,
    marginBottom: 8,
    gap: 8,
  },
  mmCodeHintLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  mmCodeHintValue: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "ui-monospace, SFMono-Regular, Menlo, monospace" }),
  },
  // Free-text TextInput used inside the Field row when manual entry
  // is on — inherits the same colour + weight as fieldValue so the
  // form doesn't visually shift between modes.
  fieldValueInput: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "700",
    padding: 0,
    margin: 0,
    // Removes the default web outline on RN Web without touching iOS
    ...Platform.select({
      web: { /* @ts-ignore */ outlineStyle: "none" as any },
      default: {},
    }),
  },
  // Amber banner shown above the free-text spec fields explaining
  // what manual entry means to the dealer.
  manualBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "rgba(245,158,11,0.12)",
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 10,
  },
  manualBannerText: {
    color: colors.text,
    fontSize: 12,
    flex: 1,
    fontWeight: "600",
    lineHeight: 16,
  },
  // Toggle at the bottom of the Vehicle Spec section — swaps the six
  // wheel-pickers for free-text inputs and back.
  manualToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.card,
    marginTop: 4,
    marginBottom: 10,
  },
  manualToggleText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },

  scanBtn: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, padding: 14, marginBottom: 8 },
  scanText: { color: colors.text, fontSize: 14, fontWeight: "700" },
  scanHint: { color: colors.textSecondary, fontSize: 11, marginTop: 2 },
  diskInfo: { backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.borderLight, borderRadius: radius.sm, padding: spacing.sm, marginBottom: spacing.sm, gap: 4 },
  diskLine: { color: colors.text, fontSize: 12 },
  // Secondary / de-emphasised line (used for the eNaTIS Register /
  // Control Number so it reads clearly as supporting metadata, not the
  // plate).
  diskLineMuted: { opacity: 0.65 },
  diskMono: { fontFamily: fonts.mono, color: colors.text, fontWeight: "700" },
  diskHint: { color: colors.textSecondary, fontSize: 11, fontStyle: "italic" },
  tbcRow: { padding: 10, backgroundColor: colors.paper, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.borderLight, marginTop: 4 },
  // ----- Vehicle Unseen toggle -----
  unseenBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.sm + 2,
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    backgroundColor: colors.paper,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderLight,
    opacity: 0.92,
  },
  unseenTitle: {
    fontFamily: fonts.body,
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  unseenHint: {
    fontFamily: fonts.body,
    color: colors.textSecondary,
    fontSize: 11,
    lineHeight: 15,
    opacity: 0.85,
  },
  unseenSwitch: {
    width: 42,
    height: 26,
    borderRadius: 13,
    backgroundColor: colors.borderLight,
    justifyContent: "center",
    padding: 2,
  },
  unseenSwitchOn: {
    backgroundColor: colors.primary,
  },
  unseenKnob: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "#fff",
    alignSelf: "flex-start",
  },
  unseenKnobOn: {
    alignSelf: "flex-end",
  },
  tbcLabel: { color: colors.textSecondary, fontSize: 11 },
  tbcHl: { color: colors.text, fontWeight: "800" },

  ratingLabel: { color: colors.text, fontSize: 13, fontWeight: "700", marginTop: 6 },
  ratingHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.sm,
    marginBottom: 4,
  },
  ratingTitle: { color: colors.text, fontSize: 14, fontWeight: "700", letterSpacing: 0.2 },
  ratingBadge: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: radius.sm,
    borderWidth: 1,
    backgroundColor: colors.card,
  },
  ratingBadgeText: { fontSize: 11, fontWeight: "800", letterSpacing: 0.3 },

  dotsRow: { flexDirection: "row", gap: 4, marginTop: 4, marginBottom: 4 },
  dot: { flex: 1, height: 30, borderRadius: 6, borderWidth: 1, borderColor: colors.border, alignItems: "center", justifyContent: "center", backgroundColor: colors.card },
  dotActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  dotText: { color: colors.textSecondary, fontSize: 11, fontWeight: "700" },
  dotTextActive: { color: colors.onPrimary, fontWeight: "800" },

  // Sub-panels revealed when Paint/Accident checkboxes are ticked
  subPanel: {
    marginTop: 6,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    gap: 8,
  },
  subPanelLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.3,
    marginBottom: 4,
  },
  subCheckRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 6,
  },

  // Paint quality pill selector
  pillRow: { flexDirection: "row", gap: 6, flexWrap: "wrap" },
  pill: {
    flex: 1,
    minWidth: 90,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.paper,
    alignItems: "center",
  },
  pillActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: { color: colors.textSecondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.2 },
  pillTextActive: { color: colors.onPrimary, fontWeight: "800" },

  // Date picker trigger button (styled like a text input for consistency)
  dateBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: colors.inputBg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  dateBtnText: { color: colors.text, fontSize: 14, fontWeight: "700", flex: 1 },
  dateBtnPlaceholder: { color: colors.textDisabled, fontWeight: "500" },

  row2: { flexDirection: "row", gap: spacing.sm },
  subLabel: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1.2, marginBottom: 4 },
  input: { backgroundColor: colors.inputBg, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, paddingHorizontal: 12, paddingVertical: 10, color: colors.text, fontSize: 14 },

  photoGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  photoBox: { width: "31.5%", aspectRatio: 1, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, overflow: "hidden", backgroundColor: colors.card, alignItems: "center", justifyContent: "flex-end" },
  photo: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, width: "100%", height: "100%" },
  photoEmpty: { flex: 1, alignItems: "center", justifyContent: "center", alignSelf: "stretch" },
  photoLabel: { position: "absolute", bottom: 0, width: "100%", textAlign: "center", color: "#fff", fontSize: 10, backgroundColor: "rgba(0,0,0,0.6)", paddingVertical: 3, fontWeight: "700", letterSpacing: 0.5 },

  checkRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, backgroundColor: colors.card, marginTop: 6 },
  checkbox: { width: 22, height: 22, borderRadius: 4, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.card, alignItems: "center", justifyContent: "center" },
  checkboxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkText: { color: colors.text, fontSize: 13, flex: 1 },

  // Warranty & Maintenance Plan pickers
  helpText: { color: colors.textSecondary, fontSize: 13, marginBottom: 8 },
  warrantyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
    gap: spacing.sm,
    flexWrap: "wrap",
  },
  warrantyLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
    flex: 1,
    minWidth: 140,
  },
  segRow: {
    flexDirection: "row",
    gap: 6,
  },
  segBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    minWidth: 92,
    justifyContent: "center",
  },
  segBtnOnActive: {
    backgroundColor: "#22C55E",
    borderColor: "#22C55E",
    shadowColor: "#22C55E",
    shadowOpacity: 0.35,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  segBtnOnExpired: {
    backgroundColor: "#EF4444",
    borderColor: "#EF4444",
    shadowColor: "#EF4444",
    shadowOpacity: 0.30,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  segBtnText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "700",
  },
  segBtnTextOn: {
    color: colors.onPrimary,
  },

  reconRow: { flexDirection: "row", gap: 6, alignItems: "center", marginBottom: 6 },
  // New card-style recon item container (one per line).
  reconCard: {
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.sm,
    marginBottom: spacing.sm,
    gap: spacing.sm,
  },
  reconCardHeadRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  reconCategoryBtn: {
    flex: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
    paddingHorizontal: spacing.sm,
  },
  reconCategoryBtnEmpty: {
    borderStyle: "dashed",
  },
  reconCategoryText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
    flex: 1,
  },
  reconCategoryTextEmpty: {
    color: colors.textDisabled,
    fontWeight: "500",
  },
  reconAmountInput: {
    flex: 1,
    minHeight: 44,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  reconPhotoStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  reconPhotoAddBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    borderRadius: radius.sm,
    minHeight: 46,
  },
  reconPhotoAddText: {
    color: colors.text,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  reconPhotoMaxText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontStyle: "italic",
    alignSelf: "center",
  },
  reconRemove: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.danger + "55", backgroundColor: colors.danger + "12", borderRadius: radius.sm },
  reconPhotoBtn: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.border, backgroundColor: colors.paper, borderRadius: radius.sm },
  reconPhotoThumbWrap: { width: 46, height: 46, borderRadius: radius.sm, overflow: "hidden", borderWidth: 1, borderColor: colors.border, position: "relative" },
  reconPhotoThumb: { width: "100%", height: "100%" },
  reconPhotoBadge: { position: "absolute", top: -2, right: -2, backgroundColor: colors.danger, width: 14, height: 14, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  reconAdd: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, padding: 10, borderWidth: 1, borderStyle: "dashed", borderColor: colors.border, borderRadius: radius.sm, marginTop: 4 },
  reconAddText: { color: colors.text, fontSize: 12, fontWeight: "800", letterSpacing: 1 },
  reconTotal: { color: colors.text, fontSize: 13, fontWeight: "800", marginTop: 6, textAlign: "right" },

  error: { color: colors.danger, fontSize: 13, marginTop: spacing.sm, textAlign: "center" },
  submitBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, marginTop: spacing.lg, paddingVertical: 14, backgroundColor: colors.primary, borderRadius: radius.md },
  submitBtnDisabled: { opacity: 0.6 },
  submitBtnText: { color: colors.onPrimary, fontWeight: "800", fontSize: 15, letterSpacing: 1.5, textTransform: "uppercase" },

  billBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "center", alignItems: "center", padding: spacing.lg },
  billCard: { width: "100%", maxWidth: 440, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderLight, overflow: "hidden" },
  billHeader: { flexDirection: "row", alignItems: "center", gap: 10, padding: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.paper },
  billTitle: { color: colors.text, fontSize: 15, fontWeight: "800", letterSpacing: 2 },
  billFeeBox: { alignItems: "center", padding: spacing.md, borderWidth: 1, borderColor: colors.borderLight, borderRadius: radius.md, backgroundColor: colors.paper, marginBottom: spacing.md },
  billFeeAmount: { color: colors.text, fontSize: 32, fontWeight: "800", letterSpacing: 1 },
  billFeeCaption: { color: colors.textSecondary, fontSize: 11, marginTop: 4, letterSpacing: 0.5 },
  billNote: { color: colors.text, fontSize: 12, textAlign: "center", marginBottom: spacing.md },
  billCheckRow: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, backgroundColor: colors.paper },
  billFooter: { flexDirection: "row", gap: spacing.sm, padding: spacing.md, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.paper },
  billCancel: { flex: 1, paddingVertical: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, alignItems: "center", backgroundColor: colors.card },
  billCancelText: { color: colors.textSecondary, fontWeight: "700" },
  billOk: { flex: 2, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 12, borderRadius: radius.md, backgroundColor: colors.primary },
  billOkText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 1, textTransform: "uppercase" },

  // Inline drafts card at the top of the Submit screen
  inlineDraftsCard: {
    marginBottom: spacing.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  // Edit & Re-submit banner — sits at the very top of the Submit
  // scroll view when navigated to with `?resubmit_from=<id>`, so the
  // dealer sees which valuation they're replacing and the billing
  // reminder before scrolling into the form.
  resubmitBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    marginBottom: spacing.md,
    padding: spacing.md,
    backgroundColor: colors.primary + "12",
    borderWidth: 1,
    borderColor: colors.primary + "55",
    borderRadius: radius.md,
  },
  resubmitBannerIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary + "22",
    alignItems: "center",
    justifyContent: "center",
  },
  resubmitBannerTitle: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  resubmitBannerSub: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
    lineHeight: 16,
  },
  inlineDraftsHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.paper,
  },
  inlineDraftsBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineDraftsTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1.5,
  },
  inlineDraftsSub: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  inlineDraftsList: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  inlineDraftRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  inlineDraftLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  inlineDraftMeta: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  inlineDraftDelete: {
    padding: 8,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  inlineDraftsMore: {
    color: colors.textSecondary,
    fontSize: 11,
    textAlign: "center",
    paddingVertical: 8,
  },

  // Reset / Save-to-Drafts modal (custom because Alert.alert multi-button
  // is not supported on React Native Web).
  resetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.85)",
    justifyContent: "center",
    alignItems: "center",
    padding: spacing.lg,
  },
  resetCard: {
    width: "100%",
    maxWidth: 440,
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderLight,
    overflow: "hidden",
  },
  resetHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    backgroundColor: colors.paper,
  },
  resetTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: 2,
  },
  resetBody: {
    color: colors.text,
    fontSize: 13,
    lineHeight: 20,
  },
  resetFooter: {
    flexDirection: "row",
    gap: spacing.sm,
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.paper,
    flexWrap: "wrap",
  },
  resetCancel: {
    flex: 1,
    minWidth: 90,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    backgroundColor: colors.card,
  },
  resetCancelText: {
    color: colors.textSecondary,
    fontWeight: "700",
  },
  resetDiscard: {
    flex: 1,
    minWidth: 90,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.card,
  },
  resetDiscardText: {
    color: colors.danger,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
    fontSize: 12,
  },
  resetSave: {
    flex: 1.4,
    minWidth: 110,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
  },
  resetSaveText: {
    color: colors.onPrimary,
    fontWeight: "800",
    letterSpacing: 1,
    textTransform: "uppercase",
    fontSize: 12,
  },
});

// ─────────────────────────────────────────────────────────────────────
// Rev C (Feb 2026) — Web desktop Submit screen
// ─────────────────────────────────────────────────────────────────────
// Pure presentation shell for `Platform.OS === "web" && width >= 1024`.
// Reads the SAME state hooks and calls the SAME handlers as the native
// branch — zero duplicated validation, submit, draft or payload logic.
// This guarantees `POST /api/submissions` body equivalence between
// native + narrow web + the new desktop view.
// ─────────────────────────────────────────────────────────────────────

type WebDesktopProps = {
  state: any;
  setters: any;
  actions: any;
  colors: Palette;
};

const SECTION_KEYS = [
  { id: "sec-01", num: "01", label: "Vehicle details" },
  { id: "sec-02", num: "02", label: "Inspection & condition" },
  { id: "sec-03", num: "03", label: "Service history & plans" },
  { id: "sec-04", num: "04", label: "Photos & damage" },
  { id: "sec-05", num: "05", label: "Reconditioning costs" },
] as const;

function fmtMoneyZarLocal(n: number): string {
  if (!n || n <= 0) return "R 0";
  return `R ${Math.round(n).toLocaleString("en-ZA")}`;
}

function WebDesktopSubmit({ state, setters, actions }: WebDesktopProps) {
  const s = state;
  const sx = setters;
  const ax = actions;
  const [activeAnchor, setActiveAnchor] = useState<string>("sec-01");
  const sectionYs = useMemo<Record<string, number>>(() => ({}), []);
  // Absolute offset of the form column inside the ScrollView content.
  // sectionYs[*] are measured relative to the form column via onLayout,
  // so we add this base when converting to scroll coordinates.
  const columnBaseYRef = useRef(0);
  const [gridY, setGridY] = useState(0);
  const [formColY, setFormColY] = useState(0);
  columnBaseYRef.current = gridY + formColY;
  const scrollRef = useRef<ScrollView | null>(null);
  const onScrollY = (e: any) => {
    const y = e.nativeEvent.contentOffset.y;
    const base = columnBaseYRef.current;
    let active: string = SECTION_KEYS[0].id;
    for (const k of SECTION_KEYS) {
      if (base + (sectionYs[k.id] ?? 0) - 80 <= y) active = k.id;
    }
    if (active !== activeAnchor) setActiveAnchor(active);
  };
  const scrollTo = (id: string) => {
    const y = sectionYs[id] ?? 0;
    const absY = columnBaseYRef.current + y - 24;
    scrollRef.current?.scrollTo({ y: Math.max(0, absY), animated: true });
    setActiveAnchor(id);
  };

  const vehicleSummary = (!s.make || !s.model)
    ? "Not selected"
    : [s.yearOfProduction || s.yearRegistered, s.make, s.model, s.derivative].filter(Boolean).join(" ");
  const odoSummary = s.mileage ? `${s.mileage} km` : "Not entered";
  const filledPhotos = Object.values(s.photos || {}).filter((v) => !!v).length;
  const anyRating = [s.mechanicalRating, s.cosmeticRating, s.interiorRating, s.historyRating].some((v) => v != null);
  const allRated = [s.mechanicalRating, s.cosmeticRating, s.interiorRating, s.historyRating].every((v) => v != null);
  const weighted = allRated
    ? ((s.mechanicalRating ?? 0) * 0.3 + (s.cosmeticRating ?? 0) * 0.25 + (s.interiorRating ?? 0) * 0.25 + (s.historyRating ?? 0) * 0.2)
    : null;
  const conditionSummary = s.unseen ? "Subject to view" : !anyRating ? "Not rated" : weighted != null ? `${weighted.toFixed(1)} / 10` : "Partially rated";
  const reconSummary = s.reconItems.length === 0 ? "Not entered" : fmtMoneyZarLocal(s.reconTotal);
  const visibleSections = s.unseen ? SECTION_KEYS.filter((k) => k.id === "sec-01" || k.id === "sec-02" || k.id === "sec-04") : SECTION_KEYS;

  // Progressive cascade gating. The real dependency chain (derived from
  // the native `fetchOptions` + `setXPick` clear-cascades):
  //   make → fuel_type → year_of_production → transmission → model →
  //   derivative → year_registered. Colour + Odometer are independent.
  // The first unset picker in this chain is marked `next`; everything
  // after it is `locked`; everything set is `enabled`. Picking Make
  // (via scan or picker) auto-advances `next` to Fuel because
  // setMakePick clears all downstream state.
  const cascadeOrder: ReadonlyArray<"make" | "fuel_type" | "year_of_production" | "transmission" | "model" | "derivative" | "year_registered"> =
    ["make", "fuel_type", "year_of_production", "transmission", "model", "derivative", "year_registered"];
  const cascadeSet: Record<string, boolean> = {
    make: !!s.make,
    fuel_type: !!s.fuelType,
    year_of_production: s.yearOfProduction != null,
    transmission: !!s.transmission,
    model: !!s.model,
    derivative: !!s.derivative,
    year_registered: s.yearRegistered != null,
  };
  let firstUnsetIdx = -1;
  for (let i = 0; i < cascadeOrder.length; i++) {
    if (!cascadeSet[cascadeOrder[i]]) { firstUnsetIdx = i; break; }
  }
  const pickerStateOf = (key: string): "enabled" | "next" | "locked" => {
    const idx = cascadeOrder.indexOf(key as any);
    if (idx === -1) return "enabled"; // colour, odometer — always on
    if (cascadeSet[key]) return "enabled";
    if (firstUnsetIdx === idx) return "next";
    return "locked";
  };

  const PickerRow = ({ label, value, placeholder, onPress, testID, state = "enabled" }: any) => {
    const locked = state === "locked";
    const next = state === "next";
    return (
      <View
        style={[webDesktopStyles.field, locked ? webDesktopStyles.fieldLocked : null]}
        {...({ dataSet: { state } } as any)}
      >
        <Text style={[webDesktopStyles.label, locked ? webDesktopStyles.labelLocked : null]}>{label}</Text>
        <TouchableOpacity
          testID={testID}
          onPress={locked ? undefined : onPress}
          activeOpacity={locked ? 1 : 0.85}
          disabled={locked}
          style={[
            webDesktopStyles.input,
            next ? webDesktopStyles.inputNext : null,
            locked ? webDesktopStyles.inputLocked : null,
            locked && Platform.OS === "web" ? ({ cursor: "not-allowed" } as any) : null,
          ]}
          {...({ dataSet: { state } } as any)}
        >
          <Text
            style={[
              value ? webDesktopStyles.inputValue : webDesktopStyles.inputPlaceholder,
              locked ? webDesktopStyles.inputValueLocked : null,
            ]}
          >
            {value || placeholder}
          </Text>
          <Ionicons name="chevron-down" size={14} color={locked ? "#444" : "#B5B5B5"} />
        </TouchableOpacity>
      </View>
    );
  };

  // Build the License Disc Decoded card. Rendered only when
  // `licenseDiskInfo` is non-null AND the parsed payload has at least
  // one disc-identity field — this matches the native `scannedIdentity`
  // gate so we never show an empty header after an OCR-only decode that
  // yielded nothing structured.
  const info = s.licenseDiskInfo as any;
  const infoScanned = !!(
    info?.vin || info?.colour || info?.licenseNumber || info?.licenceNo ||
    info?.registerNumber || info?.vehicleRegisterNo || info?.registration ||
    info?.make || info?.engineNo || info?.expiryDate || info?.dateOfTest
  );
  const InfoRow = ({ label, value, muted }: { label: string; value: string; muted?: boolean }) => (
    <View style={webDesktopStyles.diskRow}>
      <Text style={[webDesktopStyles.diskLabel, muted ? webDesktopStyles.diskLabelMuted : null]}>{label}:</Text>
      <Text style={[webDesktopStyles.diskValue, muted ? webDesktopStyles.diskValueMuted : null]}>{value}</Text>
    </View>
  );

  // Drag-and-drop for the License Disc uploader (web desktop only). The
  // ref hangs off a wrapper View; react-native-web renders View as a
  // <div>, so dropTargetRef.current is a real HTMLElement we can
  // attach native drag listeners to. The ref'd handler is kept
  // up-to-date via a ref so the useEffect below can run with [] deps,
  // avoiding re-attach churn when `ax` changes identity each render.
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dropTargetRef = useRef<any>(null);
  const onDroppedRef = useRef<(f: File) => void>(ax.onDroppedImageFile);
  onDroppedRef.current = ax.onDroppedImageFile;
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el: any = dropTargetRef.current;
    if (!el || typeof el.addEventListener !== "function") return;
    // dragenter / dragleave can fire multiple times when the drag
    // crosses child-node boundaries inside the target. Use a depth
    // counter so the "over" state only flips off on the final leave.
    let depth = 0;
    const onDragEnter = (e: any) => {
      e.preventDefault();
      depth++;
      setIsDraggingOver(true);
    };
    const onDragOver = (e: any) => {
      e.preventDefault();
      // Hint to the browser that this is a copy target so the cursor
      // shows the correct affordance.
      try { e.dataTransfer.dropEffect = "copy"; } catch (e) { console.warn("Ignored error:", e); }
    };
    const onDragLeave = (e: any) => {
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) setIsDraggingOver(false);
    };
    const onDrop = (e: any) => {
      e.preventDefault();
      depth = 0;
      setIsDraggingOver(false);
      const files: FileList | undefined = e.dataTransfer?.files;
      const first = files && files.length > 0 ? files[0] : null;
      if (first) onDroppedRef.current && onDroppedRef.current(first);
    };
    el.addEventListener("dragenter", onDragEnter);
    el.addEventListener("dragover", onDragOver);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("drop", onDrop);
    // Window-level default-prevention so a stray drop outside the
    // target doesn't make the browser navigate to the dropped file.
    const docDragOver = (e: any) => e.preventDefault();
    const docDrop = (e: any) => e.preventDefault();
    window.addEventListener("dragover", docDragOver);
    window.addEventListener("drop", docDrop);
    return () => {
      el.removeEventListener("dragenter", onDragEnter);
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("drop", onDrop);
      window.removeEventListener("dragover", docDragOver);
      window.removeEventListener("drop", docDrop);
    };
  }, []);

  return (
    <ScrollView ref={scrollRef} onScroll={onScrollY} scrollEventThrottle={16} style={webDesktopStyles.safe} contentContainerStyle={webDesktopStyles.scroll}>
      <View style={webDesktopStyles.headerRow} testID="web-submit-header">
        <TouchableOpacity onPress={() => ax.router.back()} style={webDesktopStyles.backBtn} accessibilityRole="button" accessibilityLabel="Back">
          <Ionicons name="chevron-back" size={20} color="#E5E5E5" />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={webDesktopStyles.title}>{s.resubmitFromId ? "Edit & re-submit" : s.loadedDraftId ? "Editing draft" : "Submit vehicle"}</Text>
          <Text style={webDesktopStyles.subtitle}>Enter the vehicle details and send it for pricing.</Text>
        </View>
      </View>
      {s.error ? (
        <View style={webDesktopStyles.errorBanner}>
          <Ionicons name="warning-outline" size={16} color="#F5F5F5" />
          <Text style={webDesktopStyles.errorBannerText}>{s.error}</Text>
        </View>
      ) : null}
      <View onLayout={(e) => setGridY(e.nativeEvent.layout.y)} style={webDesktopStyles.grid}>
        <View onLayout={(e) => setFormColY(e.nativeEvent.layout.y)} style={webDesktopStyles.formCol}>
          <View onLayout={(e) => { sectionYs["sec-01"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-01">
            <Text style={webDesktopStyles.sectionLabel}>01</Text>
            <Text style={webDesktopStyles.sectionTitle}>Vehicle details</Text>
            <View ref={dropTargetRef} collapsable={false}>
              <TouchableOpacity
                testID="web-submit-scan-license"
                onPress={ax.onScanPress}
                activeOpacity={0.85}
                disabled={!!s.webScanning}
                style={[
                  webDesktopStyles.scanBtn,
                  s.webScanning && webDesktopStyles.scanBtnDisabled,
                  isDraggingOver && webDesktopStyles.scanBtnDragOver,
                ]}
              >
                {s.webScanning ? (
                  <ActivityIndicator size="small" color="#E5E5E5" />
                ) : (
                  <Ionicons
                    name={isDraggingOver ? "download-outline" : "scan-outline"}
                    size={18}
                    color="#E5E5E5"
                  />
                )}
                <Text style={webDesktopStyles.scanBtnText}>
                  {s.webScanning
                    ? "Scanning license disc…"
                    : isDraggingOver
                      ? "Drop image to scan"
                      : "Scan License Disc (optional)"}
                </Text>
              </TouchableOpacity>
            </View>
            {s.webScanError ? (
              <View style={webDesktopStyles.scanErrorBanner} testID="web-submit-scan-error">
                <Ionicons name="warning-outline" size={14} color="#F5F5F5" />
                <Text style={webDesktopStyles.scanErrorText}>{s.webScanError}</Text>
              </View>
            ) : null}
            <Text style={webDesktopStyles.helperLine}>VIN & Engine will default to TBC until scanned.</Text>
            {infoScanned && info ? (
              <View style={webDesktopStyles.diskCard} testID="web-submit-license-decoded-card">
                <TouchableOpacity
                  testID="web-submit-license-decoded-rescan"
                  onPress={ax.onScanPress}
                  activeOpacity={0.75}
                  disabled={!!s.webScanning}
                  style={webDesktopStyles.diskHeader}
                >
                  <Ionicons name="barcode-outline" size={18} color="#F5F5F5" />
                  <View style={{ flex: 1 }}>
                    <Text style={webDesktopStyles.diskTitle}>License Disc Decoded</Text>
                    <Text style={webDesktopStyles.diskSubtitle}>Tap to re-scan</Text>
                  </View>
                </TouchableOpacity>
                <View style={webDesktopStyles.diskGrid}>
                  {/* Registration / NUMBER PLATE — parser's `licenseNumber`
                      (physical disc label "Licence no. / Lisensienr.",
                      e.g. JS38YRGP). This is what TransUnion queries on;
                      the Registration input below pre-fills from this. */}
                  {(info.licenseNumber || info.licenceNo) ? (
                    <InfoRow label="Registration" value={info.licenseNumber || info.licenceNo} />
                  ) : null}
                  {info.vin ? <InfoRow label="VIN" value={info.vin} /> : null}
                  {info.engineNo ? <InfoRow label="Engine Number" value={info.engineNo} /> : null}
                  {info.make ? <InfoRow label="Make" value={info.make} /> : null}
                  {info.expiryDate ? <InfoRow label="License Disk Expiry" value={String(info.expiryDate).slice(0, 10)} /> : null}
                  {info.colour ? <InfoRow label="Colour" value={`${info.colour} · editable below`} /> : null}
                  {/* Register / Control No. — parser's `registerNumber`
                      (physical disc label "Veh. register no. /
                      Vrt.registernr.", e.g. CFV481X). eNaTIS admin
                      tracking number, NOT the plate. Shown last and
                      muted so dealers don't confuse it with Registration
                      above. */}
                  {(info.registerNumber || (info as any).vehicleRegisterNo || info.registration) ? (
                    <InfoRow
                      label="Register / Control No."
                      value={info.registerNumber || (info as any).vehicleRegisterNo || info.registration}
                      muted
                    />
                  ) : null}
                </View>
              </View>
            ) : null}
            <View style={webDesktopStyles.pickerGrid}>
              <PickerRow label="Make" value={s.make} placeholder="Choose make" onPress={() => ax.openWheel("make")} testID="web-submit-make" state={pickerStateOf("make")} />
              <PickerRow label="Fuel type" value={s.fuelType} placeholder="Choose fuel type" onPress={() => ax.openWheel("fuel_type")} testID="web-submit-fuel" state={pickerStateOf("fuel_type")} />
              <PickerRow label="Year of production" value={s.yearOfProduction ? String(s.yearOfProduction) : null} placeholder="Choose year" onPress={() => ax.openWheel("year_of_production")} testID="web-submit-year-prod" state={pickerStateOf("year_of_production")} />
              <PickerRow label="Transmission" value={s.transmission} placeholder="Choose transmission" onPress={() => ax.openWheel("transmission")} testID="web-submit-trans" state={pickerStateOf("transmission")} />
              <PickerRow label="Model" value={s.model} placeholder="Choose model" onPress={() => ax.openWheel("model")} testID="web-submit-model" state={pickerStateOf("model")} />
              <PickerRow label="Derivative" value={s.derivative} placeholder="Choose derivative" onPress={() => ax.openWheel("derivative")} testID="web-submit-deriv" state={pickerStateOf("derivative")} />
              {s.derivativeMmCode ? (
                <View style={webDesktopStyles.mmCodeHint} testID="web-submit-derivative-mm-code">
                  <Text style={webDesktopStyles.mmCodeHintLabel}>M&M code</Text>
                  <Text style={webDesktopStyles.mmCodeHintValue}>{s.derivativeMmCode}</Text>
                </View>
              ) : null}
              <PickerRow label="Year registered" value={s.yearRegistered ? String(s.yearRegistered) : null} placeholder="Choose year" onPress={() => ax.openWheel("year_registered")} testID="web-submit-year-reg" state={pickerStateOf("year_registered")} />
              <PickerRow label="Colour" value={s.colour} placeholder="Choose colour" onPress={() => ax.openWheel("colour")} testID="web-submit-colour" />
              <View style={webDesktopStyles.field}>
                <Text style={webDesktopStyles.label}>Odometer (km)</Text>
                <TextInput testID="web-submit-odometer" value={s.mileage} onChangeText={sx.setMileage} keyboardType="numeric" placeholder="Enter odometer" placeholderTextColor="#B5B5B5" style={[webDesktopStyles.input, webDesktopStyles.textInput as any]} />
              </View>
              {/*
                Registration number — optional manual input. Primary
                feeder for the Phase A TU-values / CarTrust lookup
                chain on the backend. Auto-populated by the licence-disc
                scan when it succeeds (see `applyLicenseDiskParsed`),
                but editable in both directions so a dealer who skips
                or fails the scan can still unlock the TU values card
                on the Vehicle Detail page. Uppercase-coerced on
                submit; no format validation.
              */}
              <View style={webDesktopStyles.field}>
                <Text style={webDesktopStyles.label}>Registration (Licence Disc)</Text>
                <TextInput
                  testID="web-submit-license-number"
                  value={s.manualLicenseNumber}
                  onChangeText={sx.setManualLicenseNumber}
                  autoCapitalize="characters"
                  placeholder="e.g. CA 123-456"
                  placeholderTextColor="#B5B5B5"
                  style={[webDesktopStyles.input, webDesktopStyles.textInput as any]}
                />
              </View>
            </View>
            <TouchableOpacity testID="web-submit-manual-toggle" onPress={() => sx.setManualEntry(!s.manualEntry)} style={{ marginTop: 12 }}>
              <Text style={webDesktopStyles.linkText}>{s.manualEntry ? "Switch back to the model picker" : "Can't find your vehicle? Enter manually"}</Text>
            </TouchableOpacity>
          </View>
          <View onLayout={(e) => { sectionYs["sec-02"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-02">
            <Text style={webDesktopStyles.sectionLabel}>02</Text>
            <Text style={webDesktopStyles.sectionTitle}>Inspection & condition</Text>
            <View style={webDesktopStyles.switchRow}>
              <View style={{ flex: 1 }}>
                <Text style={webDesktopStyles.switchTitle}>Vehicle Unseen — Subject to View</Text>
                <Text style={webDesktopStyles.helperLine}>Turn on if you have not physically inspected the vehicle. Inspection sections are skipped for an unseen desktop valuation (Less to Spend).</Text>
              </View>
              <TouchableOpacity testID="web-submit-unseen" onPress={() => sx.setUnseen(!s.unseen)} style={[webDesktopStyles.switchTrack, s.unseen && webDesktopStyles.switchTrackOn]}>
                <View style={[webDesktopStyles.switchThumb, s.unseen && webDesktopStyles.switchThumbOn]} />
              </TouchableOpacity>
            </View>
            {!s.unseen ? (
              <>
                {([
                  { label: "Mechanical Health", get: s.mechanicalRating, set: sx.setMechanicalRating, tid: "mech" },
                  { label: "Cosmetic Appearance", get: s.cosmeticRating, set: sx.setCosmeticRating, tid: "cosm" },
                  { label: "Interior Condition", get: s.interiorRating, set: sx.setInteriorRating, tid: "int" },
                  { label: "General Condition", get: s.historyRating, set: sx.setHistoryRating, tid: "gen" },
                ] as const).map((r) => (
                  <View key={r.label} style={webDesktopStyles.rateRow}>
                    <Text style={webDesktopStyles.rateLabel}>{r.label}</Text>
                    <View style={webDesktopStyles.ratePills}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => {
                        const active = r.get === n;
                        return (
                          <TouchableOpacity key={n} testID={`web-submit-rate-${r.tid}-${n}`} onPress={() => r.set(active ? null : n)} style={[webDesktopStyles.ratePill, active && webDesktopStyles.ratePillActive]}>
                            <Text style={[webDesktopStyles.ratePillText, active && webDesktopStyles.ratePillTextActive]}>{n}</Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <Text style={webDesktopStyles.rateNotSet}>{r.get == null ? "Not rated" : ratingLabelFor(r.get)}</Text>
                  </View>
                ))}
                <Text style={[webDesktopStyles.helperLine, { marginTop: 8 }]}>Weighted score: Mechanical 30% · Cosmetic 25% · Interior 25% · General 20%</Text>
              </>
            ) : null}
          </View>
          {!s.unseen ? (
            <View onLayout={(e) => { sectionYs["sec-03"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-03">
              <Text style={webDesktopStyles.sectionLabel}>03</Text>
              <Text style={webDesktopStyles.sectionTitle}>Service history & plans</Text>
              <View style={webDesktopStyles.row3}>
                <PickerRow label="Service history" value={s.serviceHistory} placeholder="Choose service history" onPress={() => ax.openWheel("service_history")} testID="web-submit-service-history" />
                <View style={webDesktopStyles.field}>
                  <Text style={webDesktopStyles.label}>Last service date</Text>
                  <TouchableOpacity testID="web-submit-service-date" onPress={() => sx.setDatePickerOpen(true)} style={webDesktopStyles.input}>
                    <Text style={s.lastServiceDate ? webDesktopStyles.inputValue : webDesktopStyles.inputPlaceholder}>{s.lastServiceDate ? formatIsoMonthYear(s.lastServiceDate) : "Select date"}</Text>
                    <Ionicons name="calendar-outline" size={14} color="#B5B5B5" />
                  </TouchableOpacity>
                </View>
                <View style={webDesktopStyles.field}>
                  <Text style={webDesktopStyles.label}>Last service mileage</Text>
                  <TextInput testID="web-submit-service-mileage" value={s.lastServiceMileage} onChangeText={sx.setLastServiceMileage} keyboardType="numeric" placeholder="Enter mileage" placeholderTextColor="#B5B5B5" style={[webDesktopStyles.input, webDesktopStyles.textInput as any]} />
                </View>
              </View>
              <View style={webDesktopStyles.divider} />
              <Text style={[webDesktopStyles.sectionTitle, { fontSize: 14, marginTop: 0 }]}>Warranty, maintenance & service plan</Text>
              {([
                { label: "Factory Warranty", v: s.factoryWarrantyStatus, set: sx.setFactoryWarrantyStatus, tid: "fw" },
                { label: "Maintenance Plan", v: s.maintenancePlanStatus, set: sx.setMaintenancePlanStatus, tid: "mp" },
                { label: "Service Plan", v: s.servicePlanStatus, set: sx.setServicePlanStatus, tid: "sp" },
              ] as const).map((row) => (
                <View key={row.label} style={webDesktopStyles.planRow}>
                  <Text style={webDesktopStyles.planLabel}>{row.label}</Text>
                  <View style={webDesktopStyles.planChoices}>
                    {/* Backend Pydantic enum for `factory_warranty_status`,
                        `maintenance_plan_status` and `service_plan_status`
                        is strictly `"active" | "expired"` lowercase. The
                        state type `WarrantyStatus` matches that. Emit
                        lowercase values from this pill and only Title-case
                        the visible label. (Previously emitted title case
                        → 422 on submit.) */}
                    {([
                      { value: "active" as const, label: "Active" },
                      { value: "expired" as const, label: "Expired" },
                    ]).map((opt) => {
                      const sel = row.v === opt.value;
                      return (
                        <TouchableOpacity key={opt.value} testID={`web-submit-plan-${row.tid}-${opt.value}`} onPress={() => row.set(sel ? null : opt.value)} style={[webDesktopStyles.planChoice, sel && webDesktopStyles.planChoiceActive]}>
                          <View style={[webDesktopStyles.radioDot, sel && webDesktopStyles.radioDotActive]} />
                          <Text style={[webDesktopStyles.planChoiceText, sel && webDesktopStyles.planChoiceTextActive]}>{opt.label}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              ))}
            </View>
          ) : null}
          <View onLayout={(e) => { sectionYs["sec-04"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-04">
            <View style={webDesktopStyles.cardHeadRow}>
              <View><Text style={webDesktopStyles.sectionLabel}>04</Text><Text style={webDesktopStyles.sectionTitle}>Photos & damage</Text></View>
              <Text style={webDesktopStyles.photosMeta}>{filledPhotos} / 6 views added</Text>
            </View>
            <View style={webDesktopStyles.photoGrid}>
              {PHOTO_ORDER.map((p) => {
                const uri = s.photos[p.key] || "";
                return (
                  <TouchableOpacity key={p.key} testID={`web-submit-photo-${p.key}`} onPress={() => ax.pickPhoto(p.key)} activeOpacity={0.9} style={webDesktopStyles.photoTile}>
                    {uri ? <Image source={{ uri }} style={webDesktopStyles.photoImg} /> : <View style={webDesktopStyles.photoEmpty}><Ionicons name="camera-outline" size={28} color="#B5B5B5" /></View>}
                    <View style={webDesktopStyles.photoLabelBar}>
                      <Text style={webDesktopStyles.photoLabel}>{p.label}</Text>
                      {uri ? <TouchableOpacity testID={`web-submit-photo-${p.key}-remove`} onPress={(e: any) => { try { e.stopPropagation(); } catch (e) { console.warn("Ignored error:", e); } ax.removePhoto(p.key); }} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={14} color="#E5E5E5" /></TouchableOpacity> : null}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
            {/* Damage declarations — hidden when Subject-to-View is ON
                (dealer hasn't inspected the car, so can't attest to
                paint or accident evidence). Photo grid above stays
                mandatory in every mode. */}
            {!s.unseen ? (
              <View style={{ marginTop: 16, gap: 12 }}>
                <TouchableOpacity testID="web-submit-paint-evidence" onPress={() => sx.setPaintEvidence(!s.paintEvidence)} style={webDesktopStyles.checkRow}>
                  <View style={[webDesktopStyles.checkbox, s.paintEvidence && webDesktopStyles.checkboxOn]}>{s.paintEvidence ? <Ionicons name="checkmark" size={14} color="#0C0C0C" /> : null}</View>
                  <Text style={webDesktopStyles.checkLabel}>Evidence of paint work</Text>
                </TouchableOpacity>
                {s.paintEvidence ? (
                  <View style={webDesktopStyles.inlineChoices}>
                    {PAINT_QUALITY_OPTIONS.map((q) => {
                      const sel = s.paintQuality === q;
                      return (
                        <TouchableOpacity key={q} testID={`web-submit-paint-${q.toLowerCase()}`} onPress={() => sx.setPaintQuality(sel ? null : q)} style={[webDesktopStyles.chip, sel && webDesktopStyles.chipActive]}>
                          <Text style={[webDesktopStyles.chipText, sel && webDesktopStyles.chipTextActive]}>{q}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ) : null}
                <TouchableOpacity testID="web-submit-accident-damage" onPress={() => sx.setAccidentDamage(!s.accidentDamage)} style={webDesktopStyles.checkRow}>
                  <View style={[webDesktopStyles.checkbox, s.accidentDamage && webDesktopStyles.checkboxOn]}>{s.accidentDamage ? <Ionicons name="checkmark" size={14} color="#0C0C0C" /> : null}</View>
                  <Text style={webDesktopStyles.checkLabel}>Evidence of previous accident damage</Text>
                </TouchableOpacity>
                {s.accidentDamage ? (
                  <View style={webDesktopStyles.inlineChoices}>
                    {ACCIDENT_DAMAGE_OPTIONS.map((t) => {
                      const sel = s.accidentTypes.includes(t);
                      return (
                        <TouchableOpacity key={t} testID={`web-submit-accident-${t.replace(/[^a-z]/gi, "-").toLowerCase()}`} onPress={() => sx.setAccidentTypes(sel ? s.accidentTypes.filter((x: string) => x !== t) : [...s.accidentTypes, t])} style={[webDesktopStyles.chip, sel && webDesktopStyles.chipActive]}>
                          <Text style={[webDesktopStyles.chipText, sel && webDesktopStyles.chipTextActive]}>{t}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
          {!s.unseen ? (
            <View onLayout={(e) => { sectionYs["sec-05"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-05">
              <Text style={webDesktopStyles.sectionLabel}>05</Text>
              <Text style={webDesktopStyles.sectionTitle}>Reconditioning costs</Text>
              <Text style={webDesktopStyles.helperLine}>Add a line per area that needs work. Attach up to 5 photos per line.</Text>
              {s.reconItems.map((r: any, idx: number) => (
                <View key={idx} style={webDesktopStyles.reconLine} testID={`web-submit-recon-${idx}`}>
                  <View style={{ flex: 2 }}>
                    <Text style={webDesktopStyles.label}>Choose area</Text>
                    <TouchableOpacity onPress={() => ax.openWheel(`recon_category:${idx}` as any)} style={webDesktopStyles.input}>
                      <Text style={r.category ? webDesktopStyles.inputValue : webDesktopStyles.inputPlaceholder}>{r.category || "Choose area"}</Text>
                      <Ionicons name="chevron-down" size={14} color="#B5B5B5" />
                    </TouchableOpacity>
                  </View>
                  <View style={{ flex: 2 }}>
                    <Text style={webDesktopStyles.label}>Estimate</Text>
                    <View style={webDesktopStyles.moneyInputRow}>
                      <Text style={webDesktopStyles.moneyPrefix}>R</Text>
                      <TextInput value={r.amount} onChangeText={(t) => ax.updateReconItem(idx, { amount: formatMoneyInput(t) })} placeholder="Enter estimate" placeholderTextColor="#B5B5B5" keyboardType="numeric" style={webDesktopStyles.moneyInput as any} testID={`web-submit-recon-${idx}-amount`} />
                    </View>
                  </View>
                  <TouchableOpacity testID={`web-submit-recon-${idx}-remove`} onPress={() => ax.removeReconItem(idx)} style={webDesktopStyles.reconRemove} accessibilityRole="button" accessibilityLabel="Close">
                    <Ionicons name="close" size={16} color="#E5E5E5" />
                  </TouchableOpacity>
                </View>
              ))}
              <TouchableOpacity testID="web-submit-recon-add" onPress={() => ax.addReconItem()} style={webDesktopStyles.addReconBtn}>
                <Ionicons name="add" size={16} color="#0C0C0C" />
                <Text style={webDesktopStyles.addReconText}>Add recon line</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
        <View style={[webDesktopStyles.sideCol, { position: "sticky" as any, top: 24 }]}>
          <View style={webDesktopStyles.card} testID="web-submit-sidebar-anchors">
            <Text style={webDesktopStyles.sidebarTitle}>On this page</Text>
            {visibleSections.map((k) => (
              <TouchableOpacity key={k.id} testID={`web-submit-anchor-${k.id}`} onPress={() => scrollTo(k.id)} style={webDesktopStyles.anchorRow}>
                <Text style={[webDesktopStyles.anchorNum, activeAnchor === k.id && webDesktopStyles.anchorActive]}>{k.num}</Text>
                <Text style={[webDesktopStyles.anchorLabel, activeAnchor === k.id && webDesktopStyles.anchorActive]}>{k.label}</Text>
              </TouchableOpacity>
            ))}
            <Text style={webDesktopStyles.sidebarHelper}>Jump to any section.</Text>
          </View>
          <View style={webDesktopStyles.card} testID="web-submit-summary">
            <Text style={webDesktopStyles.sidebarTitle}>Submission summary</Text>
            <View style={webDesktopStyles.summaryRow}><Text style={webDesktopStyles.summaryLabel}>Vehicle</Text><Text style={webDesktopStyles.summaryValue} numberOfLines={2}>{vehicleSummary}</Text></View>
            <View style={webDesktopStyles.summaryRow}><Text style={webDesktopStyles.summaryLabel}>Odometer</Text><Text style={webDesktopStyles.summaryValue}>{odoSummary}</Text></View>
            <View style={webDesktopStyles.summaryRow}><Text style={webDesktopStyles.summaryLabel}>Photos</Text><Text style={webDesktopStyles.summaryValue}>{filledPhotos}/6</Text></View>
            <View style={webDesktopStyles.summaryRow}><Text style={webDesktopStyles.summaryLabel}>Condition</Text><Text style={webDesktopStyles.summaryValue}>{conditionSummary}</Text></View>
            <View style={webDesktopStyles.summaryRow}><Text style={webDesktopStyles.summaryLabel}>Recon estimate</Text><Text style={webDesktopStyles.summaryValue}>{reconSummary}</Text></View>
            <TouchableOpacity testID="web-submit-submit" onPress={ax.handleSubmit} disabled={s.submitting} style={[webDesktopStyles.primaryBtn, s.submitting && webDesktopStyles.btnDisabled]}>
              {s.submitting ? <ActivityIndicator size="small" color="#0C0C0C" /> : <Text style={webDesktopStyles.primaryBtnText}>Submit for pricing</Text>}
            </TouchableOpacity>
            <TouchableOpacity testID="web-submit-reset" onPress={ax.handleResetPress} style={webDesktopStyles.secondaryBtn}>
              <Text style={webDesktopStyles.secondaryBtnText}>Reset / save draft</Text>
            </TouchableOpacity>
            <Text style={webDesktopStyles.sidebarHelper}>Review your entries before submitting.</Text>
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

const webDesktopStyles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0C0C0C" },
  scroll: { paddingHorizontal: 32, paddingTop: 24, paddingBottom: 64, gap: 20, maxWidth: 1440, width: "100%", marginHorizontal: "auto" },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 16 },
  backBtn: { width: 36, height: 36, borderRadius: 8, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#333333" },
  title: { color: "#F5F5F5", fontSize: 32, fontWeight: "700", letterSpacing: -0.4 },
  subtitle: { color: "#B5B5B5", fontSize: 13, fontWeight: "500", marginTop: 4 },
  errorBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 10, backgroundColor: "#171717", borderWidth: 1, borderColor: "#C0392B" },
  errorBannerText: { color: "#F5F5F5", fontSize: 13, fontWeight: "600", flex: 1 },
  grid: { flexDirection: "row", gap: 24, alignItems: "flex-start", flexWrap: "wrap" },
  formCol: { flex: 74, minWidth: 480, gap: 20 },
  sideCol: { flex: 26, minWidth: 280, gap: 16, alignSelf: "flex-start" },
  card: { backgroundColor: "#171717", borderWidth: 1, borderColor: "#333333", borderRadius: 12, padding: 24, gap: 10 },
  cardHeadRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  sectionLabel: { color: "#B5B5B5", fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  sectionTitle: { color: "#F5F5F5", fontSize: 18, fontWeight: "700", marginBottom: 10 },
  scanBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, paddingVertical: 14, borderRadius: 10, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010", minHeight: 44 },
  scanBtnDisabled: { opacity: 0.6 },
  scanBtnDragOver: { borderColor: "#F5F5F5", backgroundColor: "#1A1A1A", borderStyle: "dashed" },
  scanBtnText: { color: "#F5F5F5", fontSize: 14, fontWeight: "700" },
  scanErrorBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 8, backgroundColor: "#171717", borderWidth: 1, borderColor: "#C0392B", marginTop: 4 },
  scanErrorText: { color: "#F5F5F5", fontSize: 12, fontWeight: "600", flex: 1 },
  helperLine: { color: "#B5B5B5", fontSize: 12, fontWeight: "500" },
  pickerGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 8 },
  row3: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  field: { flexBasis: "calc(33.333% - 8px)" as any, minWidth: 180, flexGrow: 1, gap: 6 },
  fieldLocked: { opacity: 0.4 },
  label: { color: "#B5B5B5", fontSize: 12, fontWeight: "600" },
  labelLocked: { color: "#555555" },
  input: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 14, paddingVertical: 12, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010" },
  inputNext: { borderColor: "#F5F5F5", borderWidth: 1 },
  inputLocked: { backgroundColor: "#0E0E0E", borderColor: "#1F1F1F" },
  inputValue: { color: "#F5F5F5", fontSize: 14, fontWeight: "600", flex: 1 },
  inputValueLocked: { color: "#444444" },
  inputPlaceholder: { color: "#B5B5B5", fontSize: 14, fontWeight: "500", flex: 1 },
  textInput: { color: "#F5F5F5", fontSize: 14, fontWeight: "600", outlineWidth: 0 } as any,
  // M&M catalogue code helper line shown directly under the Derivative
  // picker on web desktop. Takes a full grid row so it sits visually
  // tied to the picker it describes rather than wrapping next to
  // another field.
  mmCodeHint: {
    flexBasis: "100%" as any,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 4,
    marginTop: -4,
  },
  mmCodeHintLabel: {
    color: "#B5B5B5",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  mmCodeHintValue: {
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "600",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  diskCard: { marginTop: 8, borderRadius: 10, borderWidth: 1, borderColor: "#333333", backgroundColor: "#171717", padding: 14, gap: 10 },
  diskHeader: { flexDirection: "row", alignItems: "center", gap: 10, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: "#333333" },
  diskTitle: { color: "#F5F5F5", fontSize: 14, fontWeight: "800", letterSpacing: 0.2 },
  diskSubtitle: { color: "#B5B5B5", fontSize: 11, fontWeight: "500", marginTop: 2 },
  diskGrid: { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 6 },
  diskRow: { flexDirection: "row", alignItems: "baseline", gap: 6, flexBasis: "calc(50% - 12px)" as any, minWidth: 240 },
  diskLabel: { color: "#B5B5B5", fontSize: 12, fontWeight: "600" },
  diskValue: { color: "#F5F5F5", fontSize: 13, fontWeight: "700", fontFamily: Platform.OS === "web" ? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" : undefined, flexShrink: 1 },
  // Muted sibling styles for secondary rows (eNaTIS Register / Control
  // Number — not the plate; see InfoRow usage).
  diskLabelMuted: { color: "#8A8A8A", fontWeight: "500" },
  diskValueMuted: { color: "#8A8A8A", fontWeight: "500" },
  linkText: { color: "#F5F5F5", fontSize: 13, fontWeight: "700", textDecorationLine: "underline" },
  switchRow: { flexDirection: "row", alignItems: "flex-start", gap: 16, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: "#333333", marginBottom: 4 },
  switchTitle: { color: "#F5F5F5", fontSize: 15, fontWeight: "700" },
  switchTrack: { width: 44, height: 26, borderRadius: 999, backgroundColor: "#101010", borderWidth: 1, borderColor: "#333333", padding: 2, justifyContent: "center" },
  switchTrackOn: { backgroundColor: "#F5F5F5" },
  switchThumb: { width: 20, height: 20, borderRadius: 999, backgroundColor: "#B5B5B5" },
  switchThumbOn: { backgroundColor: "#0C0C0C", transform: [{ translateX: 18 }] as any },
  rateRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 10, flexWrap: "wrap" },
  rateLabel: { color: "#F5F5F5", fontSize: 13, fontWeight: "600", width: 160 },
  ratePills: { flexDirection: "row", gap: 4, flex: 1, flexWrap: "wrap" },
  ratePill: { minWidth: 32, height: 32, borderRadius: 6, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010", alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  ratePillActive: { backgroundColor: "#F5F5F5", borderColor: "#F5F5F5" },
  ratePillText: { color: "#B5B5B5", fontSize: 12, fontWeight: "700" },
  ratePillTextActive: { color: "#0C0C0C" },
  rateNotSet: { color: "#B5B5B5", fontSize: 11, fontWeight: "600", width: 76, textAlign: "right" },
  divider: { height: 1, backgroundColor: "#333333", marginVertical: 14 },
  planRow: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: "#333333" },
  planLabel: { color: "#F5F5F5", fontSize: 13, fontWeight: "600", flex: 1 },
  planChoices: { flexDirection: "row", gap: 8 },
  planChoice: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010", minHeight: 36 },
  planChoiceActive: { borderColor: "#F5F5F5" },
  planChoiceText: { color: "#B5B5B5", fontSize: 12, fontWeight: "700" },
  planChoiceTextActive: { color: "#F5F5F5" },
  radioDot: { width: 12, height: 12, borderRadius: 999, borderWidth: 1, borderColor: "#B5B5B5", backgroundColor: "transparent" },
  radioDotActive: { backgroundColor: "#F5F5F5", borderColor: "#F5F5F5" },
  photosMeta: { color: "#B5B5B5", fontSize: 12, fontWeight: "600" },
  photoGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 10 },
  photoTile: { flexBasis: "calc(33.333% - 8px)" as any, aspectRatio: 4/3, borderRadius: 10, overflow: "hidden", backgroundColor: "#101010", borderWidth: 1, borderColor: "#333333", position: "relative" },
  photoImg: { width: "100%", height: "100%" },
  photoEmpty: { flex: 1, alignItems: "center", justifyContent: "center" },
  photoLabelBar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 8, flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: "rgba(12,12,12,0.7)" },
  photoLabel: { color: "#F5F5F5", fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  checkbox: { width: 20, height: 20, borderRadius: 4, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010", alignItems: "center", justifyContent: "center" },
  checkboxOn: { backgroundColor: "#F5F5F5", borderColor: "#F5F5F5" },
  checkLabel: { color: "#F5F5F5", fontSize: 13, fontWeight: "600" },
  inlineChoices: { flexDirection: "row", gap: 8, flexWrap: "wrap", marginLeft: 30 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010", minHeight: 36 },
  chipActive: { backgroundColor: "#F5F5F5", borderColor: "#F5F5F5" },
  chipText: { color: "#B5B5B5", fontSize: 12, fontWeight: "700" },
  chipTextActive: { color: "#0C0C0C" },
  reconLine: { flexDirection: "row", alignItems: "flex-end", gap: 10, marginTop: 10 },
  reconRemove: { width: 44, height: 44, borderRadius: 10, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010", alignItems: "center", justifyContent: "center", marginBottom: 2 },
  moneyInputRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: "#333333", backgroundColor: "#101010" },
  moneyPrefix: { color: "#B5B5B5", fontSize: 14, fontWeight: "700" },
  moneyInput: { flex: 1, color: "#F5F5F5", fontSize: 14, fontWeight: "600", outlineWidth: 0 } as any,
  addReconBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 12, borderRadius: 999, backgroundColor: "#F5F5F5", marginTop: 12, alignSelf: "flex-start", paddingHorizontal: 20 },
  addReconText: { color: "#0C0C0C", fontSize: 13, fontWeight: "800", letterSpacing: 0.3 },
  sidebarTitle: { color: "#F5F5F5", fontSize: 16, fontWeight: "700", marginBottom: 4 },
  anchorRow: { flexDirection: "row", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: "#333333", alignItems: "center" },
  anchorNum: { color: "#B5B5B5", fontSize: 12, fontWeight: "800", width: 20 },
  anchorLabel: { color: "#B5B5B5", fontSize: 13, fontWeight: "600" },
  anchorActive: { color: "#F5F5F5", textDecorationLine: "underline" },
  sidebarHelper: { color: "#B5B5B5", fontSize: 11, fontWeight: "500", marginTop: 8 },
  summaryRow: { flexDirection: "row", justifyContent: "space-between", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: "#333333" },
  summaryLabel: { color: "#B5B5B5", fontSize: 12, fontWeight: "600" },
  summaryValue: { color: "#F5F5F5", fontSize: 12, fontWeight: "700", textAlign: "right", flex: 1, flexWrap: "wrap" },
  primaryBtn: { marginTop: 12, paddingHorizontal: 16, paddingVertical: 13, borderRadius: 12, backgroundColor: "#FFFFFF", alignItems: "center", justifyContent: "center", minHeight: 44 },
  primaryBtnText: { color: "#0C0C0C", fontSize: 13, fontWeight: "800", letterSpacing: 0.3 },
  secondaryBtn: { marginTop: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: "#B5B5B5", backgroundColor: "#101010", alignItems: "center", justifyContent: "center", minHeight: 44 },
  secondaryBtnText: { color: "#F5F5F5", fontSize: 13, fontWeight: "700" },
  btnDisabled: { opacity: 0.5 },
});
