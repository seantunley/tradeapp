import { StyleSheet } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";

export const D = { bg: C.void, panel: C.ink, border: C.mist, text: C.white, muted: C.sand, green: C.green, amber: C.amber, red: C.red };
export const ds = StyleSheet.create({
  page: { flex: 1, backgroundColor: D.bg },
  content: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 10, gap: 12 },
  text: { ...body(), fontSize: 14, lineHeight: 20, color: D.text },
  small: { ...body(), fontSize: 12, lineHeight: 16, color: D.muted },
  heading: { ...body(700), fontSize: 21, lineHeight: 26, color: D.text },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "flex-start" },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 20, flexWrap: "wrap", paddingBottom: 12 },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 14, rowGap: 7 },
  headerMeta: { ...body(500), fontSize: 14, lineHeight: 20, color: C.paper },
  pills: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  feed: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: D.amber, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 2 },
  feedText: { ...body(600), fontSize: 12, lineHeight: 17, color: D.amber },
  columns: { flexDirection: "row", alignItems: "stretch", gap: 14 },
  columnsStack: { flexDirection: "column" },
  left: { minWidth: 0, overflow: "visible" },
  // Photos, the details block and covers (owner, 15 Dec 2026, #1101).
  leftWide: { flex: 1.18, minWidth: 358 },
  // The middle column keeps a slim fixed width and the covers stop at 720, so a wide window grows the photo (owner, 16 Dec 2026, #1228).
  middleWide: { width: 270, flexShrink: 0 },
  coversWide: { flex: 1.5, minWidth: 0, maxWidth: 720, gap: 12 },
  leftMedium: { flex: 0.95, minWidth: 300 },
  coversMedium: { flex: 1.75 },
  middle: { flexGrow: 1, padding: 12, gap: 12 },
  service: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: 9, paddingHorizontal: 14, paddingVertical: 12 },
  serviceValue: { ...body(700), fontSize: 20, lineHeight: 25, color: D.text },
  eyebrow: { ...body(700), fontSize: 11, lineHeight: 14, letterSpacing: 0.9, textTransform: "uppercase", color: D.muted },
  block: { paddingTop: 12, borderTopWidth: 1, borderColor: D.border },
  identifiers: { flexDirection: "row", flexWrap: "wrap", rowGap: 10, marginTop: 8 },
  identifier: { width: "50%", paddingRight: 12, minWidth: 0 },
  identifierWide: { width: "100%" }, // the VIN never wraps mid-code
  identifierLabel: { ...body(500), fontSize: 11, lineHeight: 14, letterSpacing: 0.6, textTransform: "uppercase", color: D.muted },
  panel: { backgroundColor: D.panel, borderWidth: 1, borderColor: D.border, borderRadius: 9, overflow: "hidden" },
  facts: { paddingHorizontal: 12, paddingVertical: 7, gap: 5 },
  // Visible and above the covers: the ⓘ tooltips open past this short block (#726).
  valuation: { paddingHorizontal: 9, paddingVertical: 7, gap: 5, overflow: "visible", zIndex: 4 },
  // A narrow column wraps the logo under the figures rather than cutting them off (#1229).
  references: { flexDirection: "row", flexWrap: "wrap", alignItems: "stretch", paddingHorizontal: 5 },
  referenceLabel: { flexDirection: "row", alignItems: "center", minHeight: 30, gap: 4, zIndex: 1 },
  // `auto` (web only): the columns share one stack, so either label's tooltip opens over both figures and the logo.
  value: { flex: 1, minWidth: 112, zIndex: "auto" as unknown as number },
  retail: { borderLeftWidth: 1, borderColor: D.border, paddingLeft: "6%" },
  sourceLogo: { width: 84, marginLeft: "auto", alignItems: "flex-end", justifyContent: "center" },
  valueAmount: { ...body(700), color: D.text, fontSize: 21, lineHeight: 26 },
  factsHeading: { ...body(700), fontSize: 17, color: D.text },
  quickFacts: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 28, rowGap: 3 },
  spec: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 24 },
  fact: { ...body(500), fontSize: 13, color: D.text },
  detailRow: { flexDirection: "row", gap: 12, alignItems: "stretch" },
  detailPanel: { flex: 1, minWidth: 0, padding: 12, gap: 8 },
  table: { flexGrow: 1, flexBasis: "auto", minWidth: 0, padding: 14, paddingTop: 10 },
  tableFill: { flex: 1, minHeight: 0 },
  tableHead: { flexDirection: "row", minHeight: 40, alignItems: "center", borderBottomWidth: 1, borderColor: D.border },
  tableRow: { flexDirection: "row", minHeight: 42, alignItems: "center", borderBottomWidth: 1, borderColor: D.border },
  cell: { paddingHorizontal: 4, paddingVertical: 4, minWidth: 0 },
  dealer: { flex: 1.8 }, amount: { flex: 1.22 }, versus: { flex: 1.12 }, updated: { flex: 0.87, minWidth: 82 },
  th: { ...body(500), fontSize: 14, lineHeight: 19, color: D.text },
  td: { ...body(), fontSize: 15, lineHeight: 20, color: D.text, fontVariant: ["tabular-nums"] },
});
