// -----------------------------------------------------------------------------
// TuValuesGuideModal — standalone "VIN + plate → TU values" lookup.
//
// Launched from the dealer-home "TransUnion Values Guide" tile. Lets a
// dealer check trade/retail/list-price/M&M for ANY vehicle without
// opening a submission. Shares the same backend handler as the Vehicle
// Detail refresh (POST /api/kredo/tu-values) but hits the direct form
// `{ vin, reg }` (no submission_id), which triggers a `tu_lookup_log`
// write on the backend for audit.
//
// Platforms: web desktop, narrow web and native mobile. Web renders a
// centred ≤600 px card over a dim backdrop (backdrop + Esc close);
// native renders a standard RN fullscreen Modal with a close button.
//
// States (reuses the same vocabulary as TuValuesCard):
//   idle    → form only
//   loading → spinner + "Fetching values from TransUnion…"
//   ok      → 4-row display, status note hidden, "Last updated now" line,
//             optional "resolves to Make / Model / Year / Derivative"
//   catalogued_no_values → 4-row display (trade/retail dashed), status note
//   not_in_catalogue (MSG039) → 4-row display (all dashed), status note
//   error → inline error pill + Retry
// -----------------------------------------------------------------------------
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  Modal,
  Pressable,
  TextInput,
  StyleSheet,
  Image,
  ScrollView,
  Platform,
  useWindowDimensions,
} from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { PopupModal } from "@/src/components/PopupModal";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { apiFetch } from "@/src/api";
import { parseTime, sastLocaleDateString, sastLocaleTimeString } from "@/src/utils/sast";

const TU_WORDMARK = require("../../../assets/vendor-logos/transunion-wordmark.png");

// ISO 3779 VIN: 17 chars, excludes I/O/Q.
const VIN_REGEX = /^[A-HJ-NPR-Z0-9]{17}$/;

const MONO = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, monospace",
}) as string;

type LookupState =
  | "idle"
  | "loading"
  | "ok"
  | "catalogued_no_values"
  | "not_in_catalogue"
  | "error";

type LookupResponse = {
  trade: number | null;
  retail: number | null;
  list_price: number | null;
  mm_code: string | null;
  result_code: string | null;
  result_description: string | null;
  make: string | null;
  model: string | null;
  derivative: string | null;
  year: number | null;
  fetched_at: string | null;
};

type Props = {
  visible: boolean;
  onClose: () => void;
};

const _fmtZar = (n: number | null): string | null => {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  return "R " + Math.round(n).toLocaleString("en-ZA").replace(/,/g, " ");
};

const _fmtWhen = (iso: string | null): string => {
  if (!iso) return "Last updated now";
  try {
    const d = parseTime(iso) ?? new Date(NaN); // no zone = UTC (#672)
    return (
      "Last updated " +
      sastLocaleDateString(d, "en-ZA", { year: "numeric", month: "short", day: "2-digit" }) +
      " · " +
      sastLocaleTimeString(d, "en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false })
    );
  } catch {
    return "Last updated now";
  }
};

const _resolveState = (r: LookupResponse): LookupState => {
  // MSG039 — Kredo's "no vehicle code linked to the input provided".
  // Returns a non-empty result_code (string "MSG039") and empty mm_code.
  if (r.result_code && (r.result_code || "").toUpperCase().includes("MSG039")) {
    return "not_in_catalogue";
  }
  if (!r.mm_code) {
    // No MM resolved → treat as not_in_catalogue even if Kredo didn't
    // send MSG039 explicitly. Direct-form lookups return null for
    // every price field in this case so the UX would be a 4-dash
    // card either way — the "please double-check" note is correct.
    return "not_in_catalogue";
  }
  // We have an MM. Trade + retail both null ⇒ catalogued, no values yet.
  if (r.trade === null && r.retail === null) return "catalogued_no_values";
  return "ok";
};

const _noteFor = (state: LookupState): string | null => {
  switch (state) {
    case "catalogued_no_values":
      return (
        "TransUnion recognises this vehicle but hasn't published trade/retail " +
        "values yet. This can happen for newer or low-volume models."
      );
    case "not_in_catalogue":
      return (
        "TransUnion couldn't match this VIN and registration to a vehicle. " +
        "Check both against the licence disc."
      );
    default:
      return null;
  }
};

export default function TuValuesGuideModal({ visible, onClose }: Props) {
  const { width } = useWindowDimensions();
  const isWeb = Platform.OS === "web";
  // iOS/Android safe-area insets. The modal uses `statusBarTranslucent`
  // so the dim backdrop extends behind the system status bar / notch;
  // without this offset the header title + close X overlap the status
  // bar on notched iPhones. Zero on web (centered dialog has no inset).
  const insets = useSafeAreaInsets();

  const [vin, setVin] = useState("");
  const [plate, setPlate] = useState("");
  const [state, setState] = useState<LookupState>("idle");
  const [result, setResult] = useState<LookupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reset everything whenever the modal is dismissed so the next open
  // starts from a clean form.
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (!visible) {
      setVin("");
      setPlate("");
      setState("idle");
      setResult(null);
      setError(null);
    }
  }

  // Esc-to-close on web only. Native handles back-press through the
  // Modal's `onRequestClose` prop below.
  useEffect(() => {
    if (!visible || !isWeb) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [visible, isWeb, onClose]);

  const vinValid = VIN_REGEX.test(vin);
  const plateValid = plate.trim().length >= 4 && plate.trim().length <= 10;
  const canSubmit = vinValid && plateValid && state !== "loading";

  const submit = useCallback(async () => {
    setState("loading");
    setError(null);
    try {
      const json = (await apiFetch("/api/kredo/tu-values", {
        method: "POST",
        body: JSON.stringify({ vin, reg: plate.trim() }),
      })) as LookupResponse;
      setResult(json);
      setState(_resolveState(json));
    } catch (e: any) {
      const upstream = e?.data?.detail;
      let msg: string;
      if (typeof upstream === "string") {
        msg = upstream;
      } else if (upstream?.upstream_message) {
        msg = String(upstream.upstream_message);
      } else if (e?.message) {
        msg = e.message;
      } else {
        msg = "Market values couldn't be fetched. Try again.";
      }
      setError(msg);
      setState("error");
    }
  }, [vin, plate]);

  const reset = useCallback(() => {
    setResult(null);
    setError(null);
    setState("idle");
  }, []);

  // ------- shared sub-renderers -------

  const renderFormBody = () => (
    <View style={styles.formBlock}>
      <View style={styles.fieldBlock}>
        <Text style={styles.fieldLabel}>VIN</Text>
        <TextInput
          testID="tu-guide-vin-input"
          value={vin}
          onChangeText={(t) => setVin(t.toUpperCase().replace(/\s/g, "").slice(0, 17))}
          placeholder="17-character VIN"
          placeholderTextColor="#6B6E74"
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={17}
          style={[
            styles.input,
            vin.length > 0 && !vinValid && styles.inputInvalid,
            { fontFamily: MONO },
          ]}
        />
      </View>
      <View style={styles.fieldBlock}>
        <Text style={styles.fieldLabel}>Licence plate</Text>
        <TextInput
          testID="tu-guide-plate-input"
          value={plate}
          onChangeText={(t) => setPlate(t.toUpperCase().replace(/\s/g, "").slice(0, 10))}
          placeholder="e.g. CA123456"
          placeholderTextColor="#6B6E74"
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={10}
          style={[
            styles.input,
            plate.length > 0 && !plateValid && styles.inputInvalid,
            { fontFamily: MONO },
          ]}
        />
      </View>
      <Pressable
        testID="tu-guide-fetch-btn"
        onPress={submit}
        disabled={!canSubmit}
        style={({ hovered, pressed }: any) => [
          styles.primaryBtn,
          !canSubmit && styles.primaryBtnDisabled,
          hovered && canSubmit && styles.primaryBtnHover,
          pressed && canSubmit && styles.primaryBtnPressed,
        ]}
      >
        {state === "loading" ? (
          <TradeAppLoading size="small" color="#111" />
        ) : (
          <>
            <Ionicons name="search-outline" size={16} color="#111" />
            <Text style={styles.primaryBtnText}>Fetch TransUnion Values</Text>
          </>
        )}
      </Pressable>
      <Text style={styles.auditNote}>Each lookup is logged for audit.</Text>
    </View>
  );

  const renderLoading = () => (
    <View style={styles.loadingBlock} testID="tu-guide-loading">
      <TradeAppLoading size="small" color="#F5F5F5" />
      <Text style={styles.loadingText}>Fetching values from TransUnion…</Text>
    </View>
  );

  const renderError = () => (
    <View style={styles.errorBlock}>
      <View style={styles.errorPill} testID="tu-guide-error">
        <Ionicons name="alert-circle-outline" size={16} color="#F87171" />
        <Text style={styles.errorText}>{error || "Market values couldn't be fetched."}</Text>
      </View>
      <View style={styles.actionRow}>
        <Pressable
          testID="tu-guide-retry-btn"
          onPress={submit}
          style={({ hovered, pressed }: any) => [
            styles.secondaryBtn,
            hovered && styles.secondaryBtnHover,
            pressed && { opacity: 0.85 },
          ]}
        >
          <Ionicons name="refresh-outline" size={14} color="#F5F5F5" />
          <Text style={styles.secondaryBtnText}>Retry</Text>
        </Pressable>
        <Pressable
          onPress={reset}
          style={({ hovered, pressed }: any) => [
            styles.secondaryBtn,
            hovered && styles.secondaryBtnHover,
            pressed && { opacity: 0.85 },
          ]}
          testID="tu-guide-new-lookup-btn-error"
        >
          <Text style={styles.secondaryBtnText}>New lookup</Text>
        </Pressable>
      </View>
    </View>
  );

  const renderRow = (label: string, value: string | null, testID: string, mono = false) => (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text
        testID={testID}
        style={[
          styles.rowValue,
          value === null && styles.rowValueMissing,
          mono && { fontFamily: MONO },
        ]}
      >
        {value === null ? "—" : value}
      </Text>
    </View>
  );

  const renderResult = () => {
    if (!result) return null;
    const resolvedBits = [
      result.year ? String(result.year) : null,
      result.make,
      result.model,
      result.derivative,
    ].filter(Boolean);
    const note = _noteFor(state);
    return (
      <View style={styles.resultBlock}>
        {resolvedBits.length ? (
          <Text style={styles.resolvedLine} testID="tu-guide-resolved-line">
            This VIN resolves to:{" "}
            <Text style={styles.resolvedLineStrong}>{resolvedBits.join(" ")}</Text>
          </Text>
        ) : null}
        <View style={styles.rowsBlock}>
          {renderRow("M&M CODE", result.mm_code, "tu-guide-mm", true)}
          {renderRow("NEW LIST PRICE", _fmtZar(result.list_price), "tu-guide-new-list")}
          {renderRow("TRADE VALUE", _fmtZar(result.trade), "tu-guide-trade")}
          {renderRow("RETAIL VALUE", _fmtZar(result.retail), "tu-guide-retail")}
        </View>
        {note ? (
          <View style={styles.statusNote} testID="tu-guide-status-note">
            <Ionicons
              name={
                state === "not_in_catalogue"
                  ? "document-text-outline"
                  : "information-circle-outline"
              }
              size={14}
              color="#B5B8BE"
              style={{ marginTop: 2 }}
            />
            <Text style={styles.statusNoteText}>{note}</Text>
          </View>
        ) : null}
        <Text style={styles.timestamp} testID="tu-guide-fetched-at">
          {_fmtWhen(result.fetched_at)}
        </Text>
        <View style={styles.actionRow}>
          <Pressable
            testID="tu-guide-new-lookup-btn"
            onPress={reset}
            style={({ hovered, pressed }: any) => [
              styles.secondaryBtn,
              hovered && styles.secondaryBtnHover,
              pressed && { opacity: 0.85 },
            ]}
          >
            <Ionicons name="refresh-outline" size={14} color="#F5F5F5" />
            <Text style={styles.secondaryBtnText}>New lookup</Text>
          </Pressable>
          <Pressable
            testID="tu-guide-close-btn-result"
            onPress={onClose}
            style={({ hovered, pressed }: any) => [
              styles.secondaryBtn,
              hovered && styles.secondaryBtnHover,
              pressed && { opacity: 0.85 },
            ]}
          >
            <Text style={styles.secondaryBtnText}>Close</Text>
          </Pressable>
        </View>
      </View>
    );
  };

  const body = (() => {
    if (state === "loading") return renderLoading();
    if (state === "error") return renderError();
    if (state === "idle") return renderFormBody();
    return renderResult();
  })();

  // ------- outer layout: web (centred) vs native (fullscreen) -------

  const header = (
    <View
      style={[
        styles.header,
        !isWeb && { paddingTop: Math.max(insets.top, 16) },
      ]}
    >
      <Image
        source={TU_WORDMARK}
        style={styles.wordmark}
        resizeMode="contain"
        accessibilityLabel="TransUnion"
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={styles.title}>Vehicle values guide</Text>
        <Text style={styles.subtitle}>Instant trade & retail values</Text>
      </View>
      <Pressable
        testID="tu-guide-close-btn"
        onPress={onClose}
        hitSlop={10}
        style={({ hovered, pressed }: any) => [
          styles.closeBtn,
          hovered && { backgroundColor: "#232529" },
          pressed && { opacity: 0.85 },
        ]}
      >
        <Ionicons name="close" size={20} color="#F5F5F5" />
      </Pressable>
    </View>
  );

  return (
    <PopupModal
      visible={visible}
      transparent
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable
        onPress={isWeb ? onClose : undefined}
        style={[styles.backdrop, !isWeb && styles.backdropNative]}
        testID="tu-guide-backdrop"
      >
        {/* Inner Pressable swallows clicks so the backdrop handler
            only fires when the user clicks OUTSIDE the card. On
            native the backdrop click isn't actionable (there's no
            outside area in a fullscreen modal). */}
        <Pressable
          onPress={() => {}}
          style={[
            styles.card,
            isWeb ? styles.cardWeb : styles.cardNative,
            isWeb && { maxWidth: Math.min(600, width - 32) },
          ]}
          testID="tu-guide-modal"
        >
          {header}
          <ScrollView
            contentContainerStyle={[
              styles.scrollInner,
              !isWeb && { paddingBottom: 20 + insets.bottom },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            {body}
          </ScrollView>
        </Pressable>
      </Pressable>
    </PopupModal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  backdropNative: {
    padding: 0,
  },
  card: {
    backgroundColor: "#191A1C",
    borderWidth: 1,
    borderColor: "#303236",
  },
  cardWeb: {
    width: "100%",
    borderRadius: 16,
    maxHeight: "90%",
    overflow: "hidden",
  },
  cardNative: {
    flex: 1,
    width: "100%",
    borderRadius: 0,
    borderWidth: 0,
  },
  scrollInner: {
    padding: 20,
    gap: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#232529",
  },
  wordmark: {
    width: 100,
    height: 32,
    // Repaint TransUnion wordmark white on charcoal — same pattern
    // as TuValuesCard (web uses CSS filter, native uses tintColor).
    ...(Platform.OS === "web"
      ? ({ filter: "brightness(0) invert(1)" } as any)
      : { tintColor: "#F5F5F5" as any }),
  },
  title: {
    color: "#F5F5F5",
    fontSize: 17,
    fontWeight: "700",
    letterSpacing: 0.1,
  },
  subtitle: {
    color: "#8A8D93",
    fontSize: 12,
    marginTop: 2,
    letterSpacing: 0.4,
    textTransform: "uppercase",
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "transparent",
  },

  // ---- form ----
  formBlock: { gap: 14 },
  fieldBlock: { gap: 6 },
  fieldLabel: {
    color: "#B5B8BE",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  input: {
    backgroundColor: "#101112",
    borderWidth: 1,
    borderColor: "#303236",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: "#F5F5F5",
    fontSize: 15,
    letterSpacing: 0.5,
  },
  inputInvalid: {
    borderColor: "#8B2A2A",
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: "#F5F5F5",
    paddingVertical: 14,
    borderRadius: 12,
    marginTop: 4,
  },
  primaryBtnDisabled: {
    backgroundColor: "#2A2C30",
  },
  primaryBtnHover: {
    backgroundColor: "#FFFFFF",
  },
  primaryBtnPressed: {
    backgroundColor: "#E5E5E5",
  },
  primaryBtnText: {
    color: "#111",
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  auditNote: {
    color: "#6B6E74",
    fontSize: 11,
    textAlign: "center",
    letterSpacing: 0.2,
  },

  // ---- loading / error ----
  loadingBlock: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 24,
    justifyContent: "center",
  },
  loadingText: {
    color: "#B5B8BE",
    fontSize: 13,
  },
  errorBlock: { gap: 12 },
  errorPill: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    backgroundColor: "rgba(248, 113, 113, 0.08)",
    borderWidth: 1,
    borderColor: "rgba(248, 113, 113, 0.3)",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  errorText: {
    color: "#F8A5A5",
    fontSize: 13,
    flex: 1,
    lineHeight: 18,
  },

  // ---- result ----
  resultBlock: { gap: 16 },
  resolvedLine: {
    color: "#8A8D93",
    fontSize: 13,
    lineHeight: 18,
  },
  resolvedLineStrong: {
    color: "#F5F5F5",
    fontWeight: "600",
  },
  rowsBlock: {
    borderWidth: 1,
    borderColor: "#232529",
    borderRadius: 12,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#232529",
    gap: 10,
  },
  rowLabel: {
    color: "#B5B8BE",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  rowValue: {
    color: "#F5F5F5",
    fontSize: 15,
    fontWeight: "600",
    letterSpacing: 0.3,
    textAlign: "right",
    flexShrink: 1,
  },
  rowValueMissing: {
    color: "#4A4D53",
    fontWeight: "400",
  },
  statusNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 2,
  },
  statusNoteText: {
    color: "#B5B8BE",
    fontSize: 12,
    lineHeight: 18,
    flex: 1,
  },
  timestamp: {
    color: "#6B6E74",
    fontSize: 11,
    letterSpacing: 0.4,
  },
  actionRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#1C1D20",
    borderWidth: 1,
    borderColor: "#303236",
    paddingVertical: 11,
    borderRadius: 10,
  },
  secondaryBtnHover: {
    borderColor: "#4A4D53",
    backgroundColor: "#232529",
  },
  secondaryBtnText: {
    color: "#F5F5F5",
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.3,
  },
});
