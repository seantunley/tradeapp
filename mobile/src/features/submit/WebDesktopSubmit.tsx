import { useEffect, useRef, useState } from "react";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { View, Text, StyleSheet, ScrollView, TextInput, Image, ActivityIndicator, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { type Palette } from "@/src/theme/ThemeContext";
import { formatIsoMonthYear } from "@/src/components/MonthYearPicker";
import { formatMoneyInput } from "@/src/utils/format";
import { PHOTO_ORDER, PAINT_QUALITY_OPTIONS, ACCIDENT_DAMAGE_OPTIONS, ratingLabelFor } from "@/src/features/submit/options";
import { webDesktopStyles } from "@/src/features/submit/webDesktopStyles";
import { isTouchScreen } from "@/src/features/submit/hooks/usePhotosAndRecon";
import { galleryCorner } from "@/src/features/submit/sections/SubmitCondition";

// ─────────────────────────────────────────────────────────────────────
// Rev C (Feb 2026) — Web desktop Submit screen
// ─────────────────────────────────────────────────────────────────────
// Pure presentation shell for `Platform.OS === "web" && width >= 1024`.
// Reads the SAME state hooks and calls the SAME handlers as the native
// branch — zero duplicated validation, submit, draft or payload logic.
// This guarantees `POST /api/submissions` body equivalence between
// native + narrow web + the new desktop view.
// ─────────────────────────────────────────────────────────────────────

export type WebDesktopProps = {
  state: any;
  setters: any;
  actions: any;
  colors: Palette;
};

export const SECTION_KEYS = [
  { id: "sec-01", num: "01", label: "Vehicle details" },
  { id: "sec-02", num: "02", label: "Inspection & condition" },
  { id: "sec-03", num: "03", label: "Service history & plans" },
  { id: "sec-04", num: "04", label: "Photos & damage" },
  { id: "sec-05", num: "05", label: "Reconditioning costs" },
] as const;

export function fmtMoneyZarLocal(n: number): string {
  if (!n || n <= 0) return "R 0";
  return `R ${Math.round(n).toLocaleString("en-ZA")}`;
}

// Defined at module level, not inside the screen: a component created during render is a new component every
// render, so React would remount it (losing focus and state) each time (react-hooks/static-components).
type PickerRowProps = {
  label: string;
  value?: string | null;
  placeholder: string;
  onPress: () => void;
  testID?: string;
  state?: "enabled" | "next" | "locked";
};

const PickerRow = ({ label, value, placeholder, onPress, testID, state = "enabled" }: PickerRowProps) => {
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

const InfoRow = ({ label, value, muted }: { label: string; value: string; muted?: boolean }) => (
  <View style={webDesktopStyles.diskRow}>
    <Text style={[webDesktopStyles.diskLabel, muted ? webDesktopStyles.diskLabelMuted : null]}>{label}:</Text>
    <Text style={[webDesktopStyles.diskValue, muted ? webDesktopStyles.diskValueMuted : null]}>{value}</Text>
  </View>
);

export function WebDesktopSubmit({ state, setters, actions }: WebDesktopProps) {
  const s = state;
  const sx = setters;
  const ax = actions;
  const touch = isTouchScreen();
  const [activeAnchor, setActiveAnchor] = useState<string>("sec-01");
  // Section offsets, measured on layout and read only in scroll handlers: a ref, not render state.
  const sectionYsRef = useRef<Record<string, number>>({});
  // Absolute offset of the form column inside the ScrollView content.
  // sectionYsRef.current[*] are measured relative to the form column via onLayout,
  // so we add this base when converting to scroll coordinates.
  const [gridY, setGridY] = useState(0);
  const [formColY, setFormColY] = useState(0);
  const columnBaseY = gridY + formColY;
  const scrollRef = useRef<ScrollView | null>(null);
  const onScrollY = (e: any) => {
    const y = e.nativeEvent.contentOffset.y;
    const base = columnBaseY;
    let active: string = SECTION_KEYS[0].id;
    for (const k of SECTION_KEYS) {
      if (base + (sectionYsRef.current[k.id] ?? 0) - 80 <= y) active = k.id;
    }
    if (active !== activeAnchor) setActiveAnchor(active);
  };
  const scrollTo = (id: string) => {
    const y = sectionYsRef.current[id] ?? 0;
    const absY = columnBaseY + y - 24;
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

  // Drag-and-drop for the License Disc uploader (web desktop only). The
  // ref hangs off a wrapper View; react-native-web renders View as a
  // <div>, so dropTargetRef.current is a real HTMLElement we can
  // attach native drag listeners to. The ref'd handler is kept
  // up-to-date via a ref so the useEffect below can run with [] deps,
  // avoiding re-attach churn when `ax` changes identity each render.
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dropTargetRef = useRef<any>(null);
  const onDroppedRef = useRef<(f: File) => void>(ax.onDroppedImageFile);
  useEffect(() => {
    onDroppedRef.current = ax.onDroppedImageFile;
  });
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
          <View onLayout={(e) => { sectionYsRef.current["sec-01"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-01">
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
          <View onLayout={(e) => { sectionYsRef.current["sec-02"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-02">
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
            <View onLayout={(e) => { sectionYsRef.current["sec-03"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-03">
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
          <View onLayout={(e) => { sectionYsRef.current["sec-04"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-04">
            <View style={webDesktopStyles.cardHeadRow}>
              <View><Text style={webDesktopStyles.sectionLabel}>04</Text><Text style={webDesktopStyles.sectionTitle}>Photos & damage</Text></View>
              <Text style={webDesktopStyles.photosMeta}>{filledPhotos} / 6 views added</Text>
            </View>
            <View style={webDesktopStyles.photoGrid}>
              {PHOTO_ORDER.map((p) => {
                const uri = s.photos[p.key] || "";
                return (
                  <View key={p.key} style={webDesktopStyles.photoCell}>
                    <TouchableOpacity testID={`web-submit-photo-${p.key}`} onPress={() => ax.pickPhoto(p.key)} activeOpacity={0.9} style={webDesktopStyles.photoTile}>
                      {uri ? <Image source={{ uri }} style={webDesktopStyles.photoImg} /> : <View style={webDesktopStyles.photoEmpty}><Ionicons name="camera-outline" size={28} color="#B5B5B5" /></View>}
                      <View style={webDesktopStyles.photoLabelBar}>
                        <Text style={webDesktopStyles.photoLabel}>{p.label}</Text>
                        {uri ? <TouchableOpacity testID={`web-submit-photo-${p.key}-remove`} onPress={(e: any) => { try { e.stopPropagation(); } catch (e) { console.warn("Ignored error:", e); } ax.removePhoto(p.key); }} accessibilityRole="button" accessibilityLabel="Close"><Ionicons name="close" size={14} color="#E5E5E5" /></TouchableOpacity> : null}
                      </View>
                    </TouchableOpacity>
                    {/* A wide tablet: the tap opens the camera, so the gallery sits in the corner (#619). */}
                    {touch ? (
                      <TouchableOpacity onPress={() => ax.pickPhoto(p.key, "gallery")} testID={`web-submit-photo-gallery-${p.key}`} hitSlop={8}
                        accessibilityRole="button" accessibilityLabel={`Choose the ${p.label} photo from your gallery`} style={galleryCorner}>
                        <Ionicons name="images-outline" size={14} color="#fff" />
                      </TouchableOpacity>
                    ) : null}
                  </View>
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
            <View onLayout={(e) => { sectionYsRef.current["sec-05"] = e.nativeEvent.layout.y; }} style={webDesktopStyles.card} testID="web-submit-sec-05">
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

