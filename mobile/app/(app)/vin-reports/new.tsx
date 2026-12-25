/**
 * VIN Reports — new order flow.
 *
 * Three-step flow rendered as a single scrollable form:
 *   1. Pick a Make (dropdown)
 *   2. Enter or scan a VIN
 *   3. Pick one of the available report types for that make and order it
 *
 * On successful order the caller is redirected back to /vin-reports and
 * their new order appears at the top of the list with its result.
 *
 * The pattern deliberately mirrors the existing /submit scan flow so
 * dealers already familiar with the app feel right at home.
 */
import { confirmAsync } from "@/src/utils/vehicle-detail";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { useLoadOnOpen } from "@/src/hooks/useLoadOnOpen";
import { View, Text, StyleSheet, ScrollView, TextInput, Platform, Modal, RefreshControl } from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { toast } from "@/src/components/feedback/toast";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { TouchableOpacity } from "@/src/components/HapticButtons";
import { useRouter, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useAuth } from "@/src/context/AuthContext";
import { takeScan } from "@/src/features/scan/discScan";

import ScreenBackButton from "@/src/components/ScreenBackButton";
import { LoadFailed } from "@/src/components/admin/LoadFailed";
import { spacing, radius } from "@/src/theme";
import { useThemeColors, type Palette } from "@/src/theme/ThemeContext";
import { apiFetch } from "@/src/api";
import { decodeLicenseDisk } from "@/src/utils/licenseDisk";
import { openVinReportPdf } from "@/src/utils/vinReportPdf";
import { afterDisc, newRequestId, outcomeOf } from "@/src/redesign/vin/model";
import { findAttempt, sendAttempt, type Attempt, type Outcome } from "@/src/redesign/vin/order";
import { VinReportsRedesign } from "@/src/redesign/vin/VinReportsRedesign";
import { withoutSource } from "@/src/utils/dataSources";
import { isVin, typedVin, VIN_RULE } from "@/src/utils/vin";
import { sastLocaleString } from "@/src/utils/sast";
import { reportCaught } from "@/src/utils/reportError";

type ReportEntry = {
  id: string;
  label: string;
  blurb: string;
};

/**
 * Dealers only ever get the Car Feed screen (#623, #622): the list and the order form are one screen, so a dealer coming
 * back from the disc scan lands on it too, and an order (orderId) opens in its report sheet. Admins keep the classic
 * screen below.
 */
export default function VinReportsNewEntry() {
  const { user } = useAuth();
  return user?.role === "admin" ? <VinReportsNewScreen /> : <VinReportsRedesign orderPage />;
}

function VinReportsNewScreen() {
  const owner = useAuth().user?.id;
  const colors = useThemeColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ orderId?: string }>();
  const styles = makeStyles(colors);
  const insets = useSafeAreaInsets();

  const [makes, setMakes] = useState<string[]>([]);
  const [selectedMake, setSelectedMake] = useState<string>("");
  // The make as the last disc spells it: after a page reload the disc is read before the list of makes has arrived.
  const [discMake, setDiscMake] = useState("");
  const listedMake = !selectedMake && discMake ? makes.find((m) => m.toUpperCase() === discMake) : undefined;
  if (listedMake) setSelectedMake(listedMake); // adjusted while rendering, as soon as the list can name it (#1499)
  const [vin, setVin] = useState<string>("");
  const [available, setAvailable] = useState<ReportEntry[]>([]);
  const [ordering, setOrdering] = useState<string | null>(null);   // report_type being ordered
  const [makePickerOpen, setMakePickerOpen] = useState(false);
  const [makeQuery, setMakeQuery] = useState("");
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  // CarTrust-only extra inputs. Prompted inline once the user picks
  // the CarTrust row from the reports list.
  const [ctPlate, setCtPlate] = useState<string>("");
  const [ctMileage, setCtMileage] = useState<string>("");
  // Result / view-order mode — if `orderId` was passed we're viewing
  // a previously completed order rather than starting a new one.
  const [viewOrder, setViewOrder] = useState<any | null>(null);
  const [pdfBusy, setPdfBusy] = useState<"view" | "download" | null>(null);

  const openPdf = useCallback(async (mode: "view" | "download") => {
    if (!viewOrder?.id) return;
    setPdfBusy(mode);
    try {
      await openVinReportPdf(viewOrder, mode, { browser: { controlsColor: colors.text, toolbarColor: colors.paper }, hasDownload: true });
    } catch (e: any) {
      toast.error("Couldn't open the report PDF", e);
    } finally {
      setPdfBusy(null);
    }
  }, [viewOrder, colors]);

  // Load makes on mount.
  useEffect(() => {
    (async () => {
      try {
        const r = await apiFetch("/api/vin-reports/makes");
        if (Array.isArray(r?.makes)) setMakes(r.makes);
      } catch (e) {
        console.warn("makes load:", e);
      }
    })();
  }, []);

  // If entered with an orderId, fetch and display that order in read-only mode.
  const viewOrderId = params?.orderId;
  const [viewRound, setViewRound] = useState(0);
  const [viewFailed, setViewFailed] = useState(false); // the read failed: not the same as an order that isn't there
  const viewRequest = useCallback(
    async () => (viewOrderId ? ((await apiFetch(`/api/vin-reports/${viewOrderId}`))?.order || null) : undefined),
    [viewOrderId, viewRound]); // eslint-disable-line react-hooks/exhaustive-deps -- `viewRound` reads again
  const applyView = useCallback((o: any) => { setViewFailed(false); if (o !== undefined) setViewOrder(o); }, []);
  const viewOpening = useLoadOnOpen(viewRequest, { apply: applyView, fail: (e) => {
    console.warn("order fetch failed:", e);
    setViewFailed(e?.status !== 404);
  } });
  const viewLoading = viewOpening && !!viewOrderId;

  // Load available reports whenever make changes (none without a make; a bad answer keeps the last list).
  const availableRequest = useCallback(async () => {
    if (!selectedMake) return [] as any[];
    const r = await apiFetch(`/api/vin-reports/available?make=${encodeURIComponent(selectedMake)}`);
    return Array.isArray(r?.reports) ? (r.reports as any[]) : null;
  }, [selectedMake]);
  const applyAvailable = useCallback((rs: any[] | null) => { if (rs) setAvailable(rs); }, []);
  const availableOpening = useLoadOnOpen(availableRequest, { apply: applyAvailable, fail: (e) => console.warn("available load:", e) });
  const availableLoading = availableOpening && !!selectedMake;

  const form = useRef({ vin, plate: ctPlate, km: ctMileage, make: selectedMake });
  useEffect(() => { form.current = { vin, plate: ctPlate, km: ctMileage, make: selectedMake }; });
  // Consume any scan-buffer left by /scan (returnPath=vinReports).
  useFocusEffect(useCallback(() => {
    (async () => {
      try {
        // Two keys can carry the disk data:
        //   • SCAN_PARSED_KEY  → server-decoded (OCR path) — JSON with
        //     structured fields (vin, make, model, …). Preferred.
        //   • SCAN_BUFFER_KEY  → raw barcode payload (live camera path).
        //     Fed through `decodeLicenseDisk()` client-side. Older callers
        //     with only a VIN string also land here.
        // Taken and removed in one step, for this user only (#240).
        const scan = await takeScan(owner, "vinReports");
        const buf = scan?.raw ?? "";
        let parsed: any = scan?.parsed ?? null;
        if (!parsed && buf) {
          try { parsed = decodeLicenseDisk(buf); } catch { parsed = null; }
        }
        // If we STILL don't have a VIN but the raw looks VIN-shaped (a
        // short 6–25-char string) treat it directly as a VIN.
        let scannedVin = "";
        if ((!parsed || !parsed.vin) && buf && buf.length >= 6 && buf.length <= 25 && !buf.includes("%")) {
          scannedVin = buf.toUpperCase();
          setScanNotice("VIN captured from scan.");
        } else if (parsed?.vin) {
          scannedVin = String(parsed.vin).toUpperCase();
          setScanNotice(`License disc decoded — VIN ${scannedVin}`);
        }
        // Pre-fill the CarTrust "License plate" input from the scan.
        // Mapping (Dave's clarification, 2026-10-07):
        //   • `licenseNumber` = the printed registration
        //     plate on the car (e.g. ML37YVGP). This is what CarTrust
        //     wants for its NaTIS lookup.
        //   • `registerNumber` = the eNaTIS
        //     *internal* register identifier (e.g. FGX388X). NOT a
        //     plate — do NOT fall back to it, a wrong value here would
        //     silently 404 the NaTIS lookup whereas an empty input gets
        //     a loud "Registration required" alert in `orderReport()`.
        // Not `registration` either: the server's legacy alias for the register number (#273).
        const scannedPlate = String(parsed?.licenseNumber ?? "").toUpperCase();
        if (!scannedVin && !scannedPlate) return;
        // One disc is one car: another car's plate, mileage or make never stays with this VIN (afterDisc).
        const next = afterDisc(form.current, { vin: scannedVin, plate: scannedPlate, make: "" });
        setVin(next.vin);
        setCtPlate(next.plate);
        setCtMileage(next.km);
        setSelectedMake(next.make);
        setDiscMake((was) => String(parsed?.make ?? "").trim().toUpperCase() || (next.sameCar ? was : ""));
      } catch (caught) { reportCaught("read the scanned licence disc")(caught); }
    })();
  }, [owner]));

  const filteredMakes = useMemo(() => {
    if (!makeQuery.trim()) return makes;
    const q = makeQuery.toLowerCase();
    return makes.filter((m) => m.toLowerCase().includes(q));
  }, [makes, makeQuery]);

  const openScanner = () => {
    router.push({ pathname: "/(app)/scan", params: { returnPath: "vinReports" } } as any);
  };

  // One order at a time: a ref is set synchronously, so a fast second tap can't start another (APP-3).
  const orderingRef = useRef(false);
  // A press whose answer was lost and whose order hasn't been found yet: kept with its key and payload, and no fresh
  // order until it is settled (#510 review).
  const [unsure, setUnsure] = useState<Attempt | null>(null);

  /** Run one step for an attempt (the caller holds orderingRef) and say where it ended (shared with the redesign). */
  const runAttempt = async (a: Attempt, step: (a: Attempt) => Promise<Outcome>) => {
    setOrdering(String(a.body.report_type));
    try {
      const out = await step(a);
      if ("unsure" in out) {
        setUnsure(a);
        toast.error("We couldn't confirm your last order", "It may still have gone through. Use Check again or Try again below: Try again can't order it twice.");
        return;
      }
      setUnsure(null);
      // Another car's disc may have been scanned while the answer was missing: its form stays, and what is said names
      // the car it is about (#1499).
      const sameCar = typedVin(form.current.vin) === a.body.vin;
      const said = (text: string) => (sameCar ? text : `VIN ${a.body.vin}: ${text}`);
      if ("refused" in out) { toast.error(out.refused[0], said(out.refused[1])); return; }
      const res = outcomeOf(out.order); // failed or expired: the order's own message, never "Report ready"
      if ("failed" in res) { toast.error("Report couldn't be ordered", said(res.failed)); return; }
      if (!sameCar) {
        toast.success(res.done === "pending" ? "Order placed" : "Report ready", said("It is in the list of reports."));
        return;
      }
      // Clear the form so a fresh order can be placed immediately.
      setSelectedMake("");
      setDiscMake("");
      setVin("");
      setAvailable([]);
      setScanNotice(null);
      setCtPlate("");
      setCtMileage("");
      if (res.done === "pending") toast.success("Order placed", "It usually arrives within 1–2 minutes.");
      else toast.success("Report ready");
      const orderId = out.order.id;
      router.replace((orderId ? { pathname: "/(app)/vin-reports/new", params: { orderId } } : "/(app)/vin-reports") as any);
    } finally {
      orderingRef.current = false;
      setOrdering(null);
    }
  };

  /** Check again (look the attempt up) or Try again (resend the same key and payload). */
  const retry = (step: (a: Attempt) => Promise<Outcome>) => {
    if (orderingRef.current || !unsure) return;
    orderingRef.current = true;
    runAttempt(unsure, step);
  };

  const orderReport = async (entry: ReportEntry) => {
    if (orderingRef.current || unsure) return;
    if (!typedVin(vin)) {
      toast.warning("VIN required", "Enter or scan the VIN before ordering a report.");
      return;
    }
    if (!isVin(vin)) { // the one VIN rule (#456)
      toast.warning("Check the VIN", VIN_RULE);
      return;
    }
    // CarTrust needs a plate + mileage — validate before firing.
    const isCartrust = entry.id === "kredo_cartrust";
    const cleanedPlate = ctPlate.trim().toUpperCase().replace(/\s+/g, "");
    const mileageNum = Math.round(Number((ctMileage || "").replace(/[,\s]/g, "")) || 0);
    if (isCartrust) {
      if (cleanedPlate.length < 4) {
        toast.warning("Registration required", "Enter the licence plate (registration number): the ownership report needs it to find the NaTIS record.");
        return;
      }
      if (mileageNum <= 0) {
        toast.warning("Mileage required", "Enter the current odometer reading (km): it is printed on the ownership report.");
        return;
      }
    }
    // Confirm before ordering (APP-3: one tap used to order immediately). The guard is taken before the dialog, so two
    // confirms can't each send an order (#510 review).
    orderingRef.current = true;
    const ok = await confirmAsync(`Order ${entry.label}?`, "TradeApp asks the provider for this report now.", "Order report").catch(() => false);  // silent-ok: a confirm dialog that fails to open means no order, the same as Cancel
    if (!ok) { orderingRef.current = false; return; }
    // One attempt per press: its own key and a payload that never changes, so Try again can't order twice (#244).
    await runAttempt({
      id: newRequestId(),
      body: {
        make: selectedMake,
        vin: typedVin(vin),
        report_type: entry.id,
        ...(isCartrust ? { registration_number: cleanedPlate, mileage: mileageNum, vehicle_condition: "Used" } : {}),
      },
    }, sendAttempt);
  };

  // -------------------------------------------------------------------
  // READ-ONLY view mode for an existing order.
  // -------------------------------------------------------------------
  if (params?.orderId) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["top"]}>
        <ScreenBackButton />
        <ScrollView contentContainerStyle={{ padding: spacing.md, paddingBottom: 96 }} testID="vin-order-scroll"
          refreshControl={<RefreshControl refreshing={viewLoading && !!viewOrder} onRefresh={() => setViewRound((n) => n + 1)} tintColor={colors.primary} />}>
          {viewFailed && viewOrder && !viewLoading ? (
            <LoadFailed stale testID="vin-order-stale" what="this report" onRetry={() => setViewRound((n) => n + 1)} />
          ) : null}
          {viewLoading && !viewOrder ? (
            <TradeAppLoading color={colors.primary} style={{ marginTop: spacing.xl }} />
          ) : !viewOrder && viewFailed ? (
            <LoadFailed testID="vin-order-failed" what="this report" onRetry={() => setViewRound((n) => n + 1)} />
          ) : !viewOrder ? (
            <Text style={{ color: colors.textSecondary, textAlign: "center" }}>Order not found.</Text>
          ) : (
            <View>
              <Text style={styles.title}>{viewOrder.report_label || viewOrder.report_type}</Text>
              <Text style={styles.subtitle}>
                {(viewOrder.make || "").toUpperCase()} · VIN {viewOrder.vin}
              </Text>
              <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.card, marginTop: spacing.md }]}>
                <View style={styles.kvRow}>
                  <Text style={styles.kvLabel}>Status</Text>
                  <Text style={[styles.kvValue, { color:
                    viewOrder.status === "completed" ? colors.success :
                    viewOrder.status === "failed"    ? colors.danger  :
                    colors.warning }]}>
                    {(viewOrder.status || "").toUpperCase()}
                  </Text>
                </View>
                <View style={styles.kvRow}>
                  <Text style={styles.kvLabel}>Ordered</Text>
                  <Text style={styles.kvValue}>
                    {viewOrder.ordered_at ? sastLocaleString(viewOrder.ordered_at, "en-ZA", { dateStyle: "medium", timeStyle: "short" } as any) : "—"}
                  </Text>
                </View>
              </View>

              {viewOrder.status === "failed" ? (
                <View style={[styles.card, { borderColor: colors.danger + "77", backgroundColor: colors.danger + "12", marginTop: spacing.md }]}>
                  <Text style={{ color: colors.danger, fontWeight: "700", marginBottom: 6 }}>Report failed</Text>
                  <Text style={{ color: colors.text, fontSize: 13, lineHeight: 19 }}>
                    {withoutSource(viewOrder.error, "No data came back for this VIN.")}
                  </Text>
                </View>
              ) : viewOrder.status === "completed" ? (
                <>
                  <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.card, marginTop: spacing.md }]}>
                    <Text style={{ color: colors.textSecondary, fontSize: 11, letterSpacing: 1.2, fontWeight: "800", textTransform: "uppercase", marginBottom: 8 }}>
                      Report payload
                    </Text>
                    <ResultBody data={viewOrder.result_data} reportType={viewOrder.report_type} colors={colors} />
                  </View>

                  {/* View / Download PDF actions — every completed order
                      can be re-opened by the caller from here as an
                      inline PDF or downloaded to their device. */}
                  <View style={styles.pdfActionRow}>
                    <TouchableOpacity
                      testID="vin-report-view-pdf"
                      style={[styles.pdfBtn, { backgroundColor: colors.primary }]}
                      onPress={() => openPdf("view")}
                      disabled={pdfBusy !== null}
                      activeOpacity={0.85}
                    >
                      {pdfBusy === "view" ? (
                        <TradeAppLoading color={colors.onPrimary} />
                      ) : (
                        <>
                          <Ionicons name="eye-outline" size={18} color={colors.onPrimary} />
                          <Text style={[styles.pdfBtnTxt, { color: colors.onPrimary }]}>View PDF</Text>
                        </>
                      )}
                    </TouchableOpacity>
                    <TouchableOpacity
                      testID="vin-report-download-pdf"
                      style={[styles.pdfBtn, { borderWidth: 1, borderColor: colors.primary, backgroundColor: "transparent" }]}
                      onPress={() => openPdf("download")}
                      disabled={pdfBusy !== null}
                      activeOpacity={0.85}
                    >
                      {pdfBusy === "download" ? (
                        <TradeAppLoading color={colors.primary} />
                      ) : (
                        <>
                          <Ionicons name="download-outline" size={18} color={colors.primary} />
                          <Text style={[styles.pdfBtnTxt, { color: colors.primary }]}>Download</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  </View>
                </>
              ) : (
                <View style={{ alignItems: "center", marginTop: spacing.md, gap: spacing.sm }}>
                  <Text style={{ color: colors.textSecondary, textAlign: "center" }}>
                    This report is still being prepared.
                  </Text>
                  <TouchableOpacity testID="vin-order-check" accessibilityRole="button" disabled={viewLoading}
                    onPress={() => setViewRound((n) => n + 1)} style={{ paddingVertical: 10, paddingHorizontal: 16 }}>
                    <Text style={{ color: colors.primary, fontSize: 14, fontWeight: "800" }}>{viewLoading ? "Checking…" : "Check again"}</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }

  // -------------------------------------------------------------------
  // NEW ORDER form.
  // -------------------------------------------------------------------
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["top"]}>
      <ScreenBackButton />
      <ScrollView contentContainerStyle={{ padding: spacing.md, paddingBottom: 96 }}>
        <Text style={styles.title}>New Report</Text>
        <Text style={styles.subtitle}>
          Pick a make, scan or type the VIN, then choose the report you want to order.
        </Text>

        {/* STEP 1 — Make */}
        <Text style={styles.stepLabel}>1. MAKE</Text>
        <TouchableOpacity
          testID="vin-reports-make-select"
          style={styles.selectBox}
          onPress={() => { setMakeQuery(""); setMakePickerOpen(true); }}
          activeOpacity={0.85}
        >
          <Text style={[styles.selectVal, { color: selectedMake ? colors.text : colors.textSecondary }]}>
            {selectedMake || "Choose a make"}
          </Text>
          <Ionicons name="chevron-down" size={18} color={colors.textSecondary} />
        </TouchableOpacity>

        {/* STEP 2 — VIN */}
        <Text style={[styles.stepLabel, { marginTop: spacing.md }]}>2. VIN</Text>
        <View style={styles.vinRow}>
          <TextInput
            testID="vin-reports-vin-input"
            style={styles.vinInput}
            value={vin}
            onChangeText={(t) => setVin(t.toUpperCase())}
            placeholder="Enter VIN"
            placeholderTextColor={colors.textDisabled}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={25}
          />
          <TouchableOpacity
            testID="vin-reports-scan"
            style={[styles.scanBtn, { borderColor: colors.border }]}
            onPress={openScanner}
            activeOpacity={0.85}
          >
            <Ionicons name="qr-code-outline" size={18} color={colors.text} />
            <Text style={[styles.scanBtnTxt, { color: colors.text }]}>Scan Disk</Text>
          </TouchableOpacity>
        </View>
        {scanNotice ? (
          <Text style={{ color: colors.success, fontSize: 12, marginTop: 4 }}>{scanNotice}</Text>
        ) : null}

        {unsure ? (
          <View testID="vin-unsure" style={[styles.card, { borderColor: colors.warning + "77", backgroundColor: colors.warning + "12", marginTop: spacing.md }]}>
            <Text style={{ color: colors.text, fontWeight: "700" }}>{"We couldn't confirm your last order"}</Text>
            <Text style={{ color: colors.textSecondary, fontSize: 13, lineHeight: 19 }}>
              {"It may still have gone through. Check again looks for it; Try again sends the same order, so it can't be ordered twice."}
            </Text>
            <View style={styles.pdfActionRow}>
              <TouchableOpacity testID="vin-check-again" style={[styles.pdfBtn, { borderWidth: 1, borderColor: colors.primary }]}
                onPress={() => retry(findAttempt)} disabled={ordering !== null} activeOpacity={0.85}>
                <Text style={[styles.pdfBtnTxt, { color: colors.primary }]}>Check again</Text>
              </TouchableOpacity>
              <TouchableOpacity testID="vin-try-again" style={[styles.pdfBtn, { backgroundColor: colors.primary }]}
                onPress={() => retry(sendAttempt)} disabled={ordering !== null} activeOpacity={0.85}>
                <Text style={[styles.pdfBtnTxt, { color: colors.onPrimary }]}>Try again</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {/* STEP 3 — Report picker */}
        <Text style={[styles.stepLabel, { marginTop: spacing.md }]}>3. AVAILABLE REPORTS</Text>
        {!vin.trim() ? (
          <View style={styles.vinRequiredHint} testID="vin-required-hint">
            <Ionicons name="information-circle-outline" size={16} color={colors.textSecondary} />
            <Text style={[styles.vinRequiredHintText, { color: colors.textSecondary }]}>
              Enter a VIN above to enable report ordering.
            </Text>
          </View>
        ) : null}
        {!selectedMake ? (
          <View style={[styles.emptyBox, { borderColor: colors.border }]}>
            <Ionicons name="alert-circle-outline" size={22} color={colors.textDisabled} />
            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 4 }}>
              Choose a make above to see which reports are available.
            </Text>
          </View>
        ) : availableLoading ? (
          <TradeAppLoading color={colors.primary} style={{ marginTop: spacing.md }} />
        ) : available.length === 0 ? (
          <View style={[styles.emptyBox, { borderColor: colors.border }]}>
            <Ionicons name="alert-circle-outline" size={22} color={colors.textDisabled} />
            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 4 }}>
              No reports available for this make yet.
            </Text>
          </View>
        ) : (
          available.map((r) => (
            <View key={r.id}>
              <TouchableOpacity
                testID={`vin-reports-order-${r.id}`}
                disabled={ordering !== null || !vin.trim() || !!unsure}
                style={[
                  styles.reportRow,
                  { borderColor: colors.border, backgroundColor: colors.card, opacity: (!vin.trim() || unsure || (ordering && ordering !== r.id)) ? 0.35 : 1 },
                ]}
                onPress={() => orderReport(r)}
                activeOpacity={0.85}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.reportLbl}>{r.label}</Text>
                  <Text style={styles.reportSub}>{r.blurb}</Text>
                </View>
                <View style={{ alignItems: "flex-end", gap: 6, marginLeft: 8 }}>
                  {ordering === r.id ? (
                    <TradeAppLoading color={colors.primary} size="small" />
                  ) : (
                    <Ionicons name="arrow-forward-circle" size={22} color={colors.primary} />
                  )}
                </View>
              </TouchableOpacity>

              {/* CarTrust extras — plate + mileage inputs shown inline
                  when this row is the CarTrust report. Both are required
                  before Kredo will accept the order. */}
              {r.id === "kredo_cartrust" ? (
                <View style={[styles.ctExtrasBox, { borderColor: colors.border, backgroundColor: colors.card + "88" }]}>
                  <Text style={[styles.stepLabel, { marginBottom: 6 }]}>Ownership report details (required)</Text>
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.ctExtraLbl}>License plate</Text>
                      <TextInput
                        testID="vin-reports-ct-plate"
                        style={styles.ctExtraInput}
                        value={ctPlate}
                        onChangeText={(t) => setCtPlate(t.toUpperCase())}
                        placeholder="License plate (e.g. ML37YVGP)"
                        placeholderTextColor={colors.textDisabled}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        maxLength={12}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.ctExtraLbl}>Mileage (km)</Text>
                      <TextInput
                        testID="vin-reports-ct-mileage"
                        style={styles.ctExtraInput}
                        value={ctMileage}
                        onChangeText={(t) => setCtMileage(t.replace(/[^0-9]/g, ""))}
                        placeholder="e.g. 45000"
                        placeholderTextColor={colors.textDisabled}
                        keyboardType="number-pad"
                        maxLength={7}
                      />
                    </View>
                  </View>
                  <Text style={{ color: colors.textSecondary, fontSize: 11, marginTop: 6, lineHeight: 15 }}>
                    Delivered asynchronously — the PDF usually lands within 1–2 minutes.
                  </Text>
                </View>
              ) : null}
            </View>
          ))
        )}
      </ScrollView>

      {/* MAKE PICKER — full-screen modal with a search input.

          On iOS the native <PopupModal> presents outside the app-level
          SafeAreaProvider, so the `SafeAreaView` inside it does NOT get
          real insets (top comes back as 0). We instead read the insets
          from the parent context and apply them manually as top padding
          on the header row — this is the recommended pattern from
          `react-native-safe-area-context` for modal contents. */}
      <PopupModal visible={makePickerOpen} transparent={false}>
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: Platform.OS === "ios" ? insets.top : 0 }}>
          <View style={styles.pickerHead}>
            <TouchableOpacity onPress={() => setMakePickerOpen(false)} style={styles.pickerCloseBtn} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.pickerTitle}>Choose a make</Text>
            <View style={{ width: 40 }} />
          </View>
          <View style={{ paddingHorizontal: spacing.md }}>
            <View style={[styles.searchBox, { borderColor: colors.border, backgroundColor: colors.card }]}>
              <Ionicons name="search-outline" size={16} color={colors.textSecondary} />
              <TextInput
                style={{ flex: 1, color: colors.text, fontSize: 15 }}
                placeholder="Search makes…"
                placeholderTextColor={colors.textDisabled}
                value={makeQuery}
                onChangeText={setMakeQuery}
                autoFocus
              />
            </View>
          </View>
          <ScrollView contentContainerStyle={{ padding: spacing.md, paddingBottom: 96 + insets.bottom }}>
            {filteredMakes.map((m) => (
              <TouchableOpacity
                key={m}
                style={[styles.makeItem, { borderColor: colors.border, backgroundColor: colors.card }]}
                onPress={() => { setSelectedMake(m); setMakePickerOpen(false); }}
              >
                <Text style={{ color: colors.text, fontSize: 15, fontWeight: "700" }}>{m}</Text>
                {selectedMake === m ? (
                  <Ionicons name="checkmark-circle" size={20} color={colors.primary} />
                ) : null}
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </PopupModal>
    </SafeAreaView>
  );
}

// ---------------------------------------------------------------------------
// ResultBody — a lightweight preview of the vendor payload. Full PDF /
// pretty rendering will land in Phase 2 — for now we surface the JSON
// keys so the dealer can confirm the data actually arrived.
// ---------------------------------------------------------------------------
function ResultBody({ data, reportType, colors }: { data: any; reportType?: string; colors: Palette }) {
  if (!data) {
    return <Text style={{ color: colors.textSecondary, fontSize: 13 }}>No result payload.</Text>;
  }
  // Type-specific quick summaries so the dealer sees something useful.
  if (reportType === "vin_history") {
    const claims = Array.isArray(data.claims) ? data.claims : [];
    return (
      <View style={{ gap: 6 }}>
        <Text style={{ color: colors.text, fontSize: 15, fontWeight: "800" }}>
          {claims.length} claim{claims.length === 1 ? "" : "s"} on file
        </Text>
        {claims.length === 0 ? (
          <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
            No accident / claim history recorded for this VIN.
          </Text>
        ) : claims.slice(0, 10).map((c: any, i: number) => (
          <View key={i} style={{ paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            <Text style={{ color: colors.text, fontSize: 13, fontWeight: "700" }}>
              {c.accident_date || c.creation_date || "Undated"}
            </Text>
            <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
              {c.manufacturer || ""} {c.model || ""}
              {c.mileage_at_claim ? ` · ${Number(c.mileage_at_claim).toLocaleString()} km` : ""}
            </Text>
            {c.damage_locations?.length ? (
              <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                Damage: {c.damage_locations.join(", ")}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    );
  }
  // Service History: the server's cleaned view (core.cover_view.service_history_view), section by section (#434).
  if (reportType === "kredo_service_history") {
    const sections = ["history", "vehicle"].flatMap((p) => {
      const secs = data?.reports?.[p]?.sections;
      return Array.isArray(secs) ? secs : [];
    });
    // A part that couldn't be retrieved is said, never shown as an empty report (review of #437).
    const PARTS: Record<string, string> = { history: "service records", vehicle: "vehicle details" };
    const unavailable: string[] = (Array.isArray(data?.unavailable) ? data.unavailable : []).filter((p: string) => PARTS[p]);
    return (
      <View style={{ gap: 12 }} testID="service-history-result">
        {unavailable.map((p) => (
          <Text key={p} style={{ color: colors.textSecondary, fontSize: 12 }}>
            {`The ${PARTS[p]} couldn't be retrieved for this VIN. Please contact TradeApp if you need them.`}
          </Text>
        ))}
        {sections.length === 0 && unavailable.length === 0 ? (
          <Text style={{ color: colors.textSecondary, fontSize: 12 }}>No service records came back for this VIN.</Text>
        ) : sections.map((sec: any, i: number) => (
          <View key={i} style={{ gap: 4 }}>
            <Text style={{ color: colors.text, fontSize: 14, fontWeight: "800" }}>{sec.title || "Details"}</Text>
            {(Array.isArray(sec.rows) ? sec.rows : []).map((r: any, j: number) => (
              <View key={j} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8,
                paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Text style={{ color: colors.textSecondary, fontSize: 12, fontWeight: "700", flexShrink: 1 }}>{r.label}</Text>
                <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700", flex: 1, textAlign: "right" }}>{r.value || "—"}</Text>
              </View>
            ))}
          </View>
        ))}
        {data.shortened ? (
          <Text style={{ color: colors.textSecondary, fontSize: 12 }}>Part of this report could not be shown in full. Contact TradeApp if you need it.</Text>
        ) : null}
      </View>
    );
  }
  // Bimmervin, MBTools, Outvin — surface a short summary + option count.
  const options = data?.options || data?.factory_options || data?.equipment || [];
  const summary = data?.summary || data?.header || data?.vehicle || {};
  return (
    <View style={{ gap: 8 }}>
      {Object.entries(summary).slice(0, 8).map(([k, v]) => (
        <View key={k} style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ color: colors.textSecondary, fontSize: 12, fontWeight: "700" }}>{k}</Text>
          <Text style={{ color: colors.text, fontSize: 12, fontWeight: "700", marginLeft: 8, flex: 1, textAlign: "right" }} numberOfLines={2}>
            {String(v ?? "—")}
          </Text>
        </View>
      ))}
      {Array.isArray(options) && options.length ? (
        <Text style={{ color: colors.success, fontSize: 13, fontWeight: "800", marginTop: 4 }}>
          {options.length} factory option{options.length === 1 ? "" : "s"} decoded ✓
        </Text>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  title: {
    color: colors.text,
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: -0.4,
    marginBottom: 4,
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
    marginBottom: spacing.md,
  },
  stepLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    fontWeight: "800",
    marginBottom: 6,
  },
  selectBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  selectVal: {
    fontSize: 15,
    fontWeight: "700",
  },
  vinRow: {
    flexDirection: "row",
    gap: 8,
  },
  vinInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    borderRadius: radius.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: colors.text,
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: 0.5,
  },
  scanBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: radius.md,
  },
  scanBtnTxt: {
    fontSize: 13,
    fontWeight: "700",
  },
  emptyBox: {
    borderWidth: 1,
    borderStyle: "dashed" as const,
    borderRadius: radius.md,
    padding: spacing.md,
    alignItems: "center",
    gap: 4,
  },
  reportRow: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    borderWidth: 1,
    borderRadius: radius.md,
    marginTop: 8,
  },
  reportLbl: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
  reportSub: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
    lineHeight: 17,
  },
  vinRequiredHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 2,
  },
  vinRequiredHintText: {
    fontSize: 13,
    fontStyle: "italic",
  },

  // Modal picker
  pickerHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    minHeight: 52,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  pickerCloseBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  pickerTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: "800",
  },
  ctExtrasBox: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 12,
    marginTop: 8,
  },
  ctExtraLbl: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.4,
    textTransform: "uppercase" as const,
    marginBottom: 4,
  },
  ctExtraInput: {
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: spacing.sm,
  },
  makeItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 14,
    borderWidth: 1,
    borderRadius: radius.md,
    marginBottom: 8,
  },
  card: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 14,
    gap: 8,
  },
  kvRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  kvLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
    textTransform: "uppercase" as const,
  },
  kvValue: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "800",
  },
  pdfActionRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: spacing.md,
  },
  pdfBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: radius.md,
    paddingVertical: 12,
  },
  pdfBtnTxt: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
});
