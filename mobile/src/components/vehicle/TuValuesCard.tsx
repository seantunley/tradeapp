// -----------------------------------------------------------------------------
// TuValuesCard — unified 4-row TransUnion Values card.
//
// Shared between the native (Vehicle Detail body on iOS/Android/narrow-web)
// and the web-desktop (≥1024 px dealer) render paths. Replaces two
// previously-divergent implementations:
//
//   • The native "Kredo Market Values" inline block (vehicle/[id].tsx L5367–5446)
//     which read from `sub.market_values` and had a lock-after-first-ok
//     behaviour baked in.
//   • The web-desktop unified TU block built in the Feb 2026 refresh which
//     read from `tu_values_*` on the submission plus the discriminated
//     `TuValuesState` and had NO lock.
//
// Design decision (Dave Feb 2026): both platforms now show the same 4-row
// layout (M&M Code · New List Price · Trade · Retail) plus a contextual
// status note and a "Last updated" footer. The caller passes a normalised
// `snapshot` + a discriminated `state` so this component stays data-source
// agnostic — native hands in data pulled from `sub.market_values` and the
// `/api/submissions/{id}/market-values/refresh` endpoint; web hands in data
// from `tu_values_*` and `/api/kredo/tu-values`.
//
// Lock rule (unified across both platforms):
//   locked = state === "ok" && Boolean(vin) && Boolean(licenseNumber)
//
// Locked ⇒ Refresh hidden, status-note slot swapped for a "🔒 Locked at
// valuation" pill, values still rendered. Any other state (vin_required,
// catalogued_no_values, not_in_catalogue, error, loading, idle) ⇒ not
// locked, Refresh available, status note explains the state. Rationale:
// once we have VIN+plate and Kredo returned a successful snapshot, the
// valuation is authoritative and freezing prevents post-hoc drift. If
// either identifier is still missing, the record is still being completed
// so we must let the dealer re-fetch.
// -----------------------------------------------------------------------------
import React from "react";
import {
  View,
  Text,
  Pressable,
  Image,
  StyleSheet,
  Platform,
} from "react-native";
import { TradeAppLoading } from "@/src/components/brand/TradeAppLoading";
import { Ionicons } from "@expo/vector-icons";
import { previousLine, type TuPrevious } from "@/src/features/vehicle/tuAnswer";
import { parseTime, sastLocaleDateString, sastLocaleTimeString } from "@/src/utils/sast";

const TU_WORDMARK = require("../../../assets/vendor-logos/transunion-wordmark.png");

const MONO = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "ui-monospace, SFMono-Regular, Menlo, monospace",
}) as string;

export type TuValuesCardState =
  | "idle"
  | "loading"
  | "ok"
  | "catalogued_no_values"
  | "not_in_catalogue"
  | "vin_required"
  | "error";

export type TuValuesCardSnapshot = {
  mmCode: string | null;
  newListPriceZar: number | null;
  tradeZar: number | null;
  retailZar: number | null;
  fetchedAt: string | null;
  resultCode?: string | null;
  resultDescription?: string | null;
};

export type TuValuesCardProps = {
  snapshot: TuValuesCardSnapshot;
  state: TuValuesCardState;
  // Identifier context for the lock rule. Component owns the final
  // decision (`state === "ok" && vin && licenseNumber`) so callers
  // can't accidentally lock in a half-filled submission.
  vin?: string | null;
  licenseNumber?: string | null;
  error?: string | null;
  onRefresh: () => void;
  // Caller-controlled testID prefix. Native and web pass the SAME value
  // so existing test IDs (`mv-new-list`, `mv-mm-code`, …) are preserved
  // across the refactor.
  testIdPrefix?: string;
  // TransUnion's latest answer had no price (src/features/vehicle/tuAnswer.ts, #571): its note replaces the state's,
  // and the older price shows as a labelled line ("Previous details: R 250 000 trade"), never in the value rows.
  note?: string | null;
  previous?: TuPrevious | null;
};

const _fmtZar = (n: number | null): string | null => {
  if (n === null || n === undefined || Number.isNaN(n)) return null;
  // "R 883 995" style with thin spaces for thousands.
  return "R " + Math.round(n).toLocaleString("en-ZA").replace(/,/g, " ");
};

const _fmtFetchedAt = (iso: string | null): string => {
  if (!iso) return "";
  try {
    const d = parseTime(iso) ?? new Date(NaN); // no zone = UTC (#672)
    const date = sastLocaleDateString(d, "en-ZA", {
      year: "numeric",
      month: "short",
      day: "2-digit",
    });
    const time = sastLocaleTimeString(d, "en-ZA", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    return `Last updated ${date} · ${time}`;
  } catch {
    return "";
  }
};

type NoteSpec = {
  icon: React.ComponentProps<typeof Ionicons>["name"];
  spinner?: boolean;
  text: string;
};

const _noteFor = (state: TuValuesCardState, error?: string | null): NoteSpec | null => {
  switch (state) {
    case "vin_required":
      return {
        icon: "scan-outline",
        text: "Scan the licence disc or enter the plate manually to fetch values.",
      };
    case "loading":
      return { icon: "ellipse-outline", spinner: true, text: "Fetching values…" };
    case "catalogued_no_values":
      return {
        icon: "information-circle-outline",
        text: "TransUnion recognises this vehicle but hasn't published trade/retail values yet. This can happen for newer or low-volume models.",
      };
    case "not_in_catalogue":
      return {
        icon: "document-text-outline",
        text: "TransUnion couldn't match this VIN and registration to a vehicle. Check both against the licence disc, or contact support.",
      };
    case "error":
      return {
        icon: "alert-circle-outline",
        text:
          error && error !== "Market values unavailable"
            ? `Market values couldn't be fetched. ${error}`
            : "Market values couldn't be fetched. Try Refresh.",
      };
    case "idle":
      return {
        icon: "information-circle-outline",
        text: "Press Refresh to fetch TransUnion values.",
      };
    case "ok":
    default:
      return null;
  }
};

export function TuValuesCard({
  snapshot,
  state,
  vin,
  licenseNumber,
  error,
  onRefresh,
  testIdPrefix,
  note: latestNote,
  previous,
}: TuValuesCardProps) {
  const prefix = testIdPrefix || "market-values";

  // Unified lock rule — Dave Feb 2026. Only lock when the Kredo call
  // actually succeeded AND the submission is identified by both VIN
  // and plate. Any other combination keeps Refresh available so the
  // dealer can complete the record.
  const locked = state === "ok" && Boolean(vin) && Boolean(licenseNumber);

  const base = locked ? null : _noteFor(state, error);
  const note = base && latestNote && (state === "not_in_catalogue" || state === "catalogued_no_values")
    ? { ...base, text: latestNote } : base;
  const refreshDisabled = state === "loading";

  const renderRow = (
    label: string,
    value: string | null,
    rowTestID: string,
    mono: boolean = false,
  ) => (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text
        testID={rowTestID}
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

  return (
    <View style={styles.card} testID={`${prefix}-card`}>
      {/* Header: TU wordmark + "Vehicle values" subtitle + Refresh.
          Web and native share the SAME wordmark asset but paint it
          white via two different mechanisms: web uses the CSS filter
          `brightness(0) invert(1)` on the Image (pixel-perfect, no
          backing tile), native uses RN Image `tintColor` (same visual
          result, cross-platform safe). This matches the Phase 1 web
          desktop treatment Dave approved — black-transparent PNG
          rendered as a white wordmark directly on the charcoal card. */}
      <View style={styles.header}>
        <View style={styles.titleBlock}>
          <Image
            source={TU_WORDMARK}
            style={styles.wordmark}
            resizeMode="contain"
            accessibilityLabel="TransUnion"
          />
          <Text style={styles.subtitle}>Vehicle values</Text>
        </View>
        {!locked && state !== "vin_required" ? (
          <Pressable
            onPress={() => onRefresh()}
            disabled={refreshDisabled}
            style={({ pressed }) => [
              styles.refreshBtn,
              refreshDisabled && styles.refreshBtnDisabled,
              pressed && { opacity: 0.85 },
            ]}
            testID={`${prefix}-refresh`}
          >
            {state === "loading" ? (
              <TradeAppLoading size="small" color="#F5F5F5" />
            ) : (
              <>
                <Ionicons name="refresh-outline" size={14} color="#F5F5F5" />
                <Text style={styles.refreshBtnText}>Refresh</Text>
              </>
            )}
          </Pressable>
        ) : null}
      </View>

      {/* Fixed 4 rows */}
      <View style={styles.rowsBlock}>
        {renderRow("M&M CODE", snapshot.mmCode, `${prefix}-mm`, true)}
        {renderRow(
          "NEW LIST PRICE",
          _fmtZar(snapshot.newListPriceZar),
          `${prefix}-new-list`,
        )}
        {renderRow("TRADE VALUE", _fmtZar(snapshot.tradeZar), `${prefix}-trade`)}
        {renderRow("RETAIL VALUE", _fmtZar(snapshot.retailZar), `${prefix}-retail`)}
      </View>

      {/* Status note OR lock pill (mutually exclusive) */}
      {locked ? (
        <View style={styles.lockPill} testID={`${prefix}-locked`}>
          <Ionicons name="lock-closed" size={14} color="#B5B8BE" />
          <Text style={styles.lockPillText}>Locked at valuation</Text>
        </View>
      ) : note ? (
        <View style={styles.statusNote} testID={`${prefix}-status-note`}>
          {note.spinner ? (
            <TradeAppLoading size="small" color="#B5B8BE" />
          ) : (
            <Ionicons
              name={note.icon}
              size={14}
              color="#B5B8BE"
              style={{ marginTop: 2 }}
            />
          )}
          <Text style={styles.statusNoteText}>{note.text}</Text>
        </View>
      ) : null}

      {previous && !locked ? (
        <Text style={[styles.statusNoteText, { marginTop: 6 }]} testID={`${prefix}-previous`}>{previousLine(previous, (n) => _fmtZar(n) ?? "—")}</Text>
      ) : null}

      {/* "Last updated" footer — shown whenever we have a fetchedAt */}
      {snapshot.fetchedAt ? (
        <Text style={styles.timestamp} testID={`${prefix}-fetched-at`}>
          {_fmtFetchedAt(snapshot.fetchedAt)}
        </Text>
      ) : null}
    </View>
  );
}

export default TuValuesCard;

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#171717",
    borderWidth: 1,
    borderColor: "#2A2C30",
    borderRadius: 14,
    padding: 20,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    marginBottom: 18,
    gap: 12,
  },
  titleBlock: {
    gap: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  // Wordmark asset is black-on-transparent. Repaint it white directly
  // onto the charcoal card — no backing tile. Two different mechanisms
  // for two different runtime targets, same visual result:
  //   • Web: `filter: brightness(0) invert(1)` on this Image only. RN
  //     typings reject the property so we cast; it must never live on
  //     a parent that also contains dealer photos or coloured icons.
  //   • Native: RN Image `tintColor` to the same effect, which is a
  //     first-class Image style property on both iOS and Android.
  wordmark: {
    width: 150,
    height: 50,
    ...(Platform.OS === "web"
      ? ({ filter: "brightness(0) invert(1)" } as any)
      : ({ tintColor: "#FFFFFF" } as any)),
  },
  subtitle: {
    color: "#B5B8BE",
    fontSize: 15,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  refreshBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#303236",
    backgroundColor: "#1F2124",
  },
  refreshBtnDisabled: { opacity: 0.5 },
  refreshBtnText: { color: "#F5F5F5", fontSize: 13, fontWeight: "600" },
  rowsBlock: { gap: 10, paddingTop: 2 },
  row: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#1F2124",
    gap: 12,
  },
  rowLabel: {
    color: "#B5B8BE",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.72,
    textTransform: "uppercase",
    flexShrink: 0,
  },
  rowValue: {
    color: "#F5F5F5",
    fontSize: 20,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
    // tabular-nums keeps right-aligned numeric columns aligned across rows.
    fontVariant: ["tabular-nums"],
  },
  // Dimmed em-dash — reads as "no data" without the alarm of an error.
  rowValueMissing: { color: "#4A4D52", fontWeight: "700" },
  statusNote: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: "#1F2124",
  },
  statusNoteText: {
    color: "#B5B8BE",
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
  // Lock pill replaces the status note slot. Same vertical rhythm so
  // the card height doesn't jump between locked / unlocked states.
  lockPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    marginTop: 12,
    paddingTop: 10,
    paddingHorizontal: 0,
    borderTopWidth: 1,
    borderTopColor: "#1F2124",
  },
  lockPillText: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  timestamp: {
    color: "#B5B8BE",
    fontSize: 13,
    fontWeight: "500",
    marginTop: 10,
  },
});
