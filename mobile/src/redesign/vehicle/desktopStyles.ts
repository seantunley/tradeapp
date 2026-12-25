/** Sizes for the two desktop car pages (#1530), as drawn in a 1280 window. DetailFrame scales them all together. */
import { StyleSheet } from "react-native";
import { body } from "../fonts";
import { C } from "../tokens";

export const D = { bg: C.void, panel: C.ink, border: C.mist, text: C.white, muted: C.sand, green: C.green, lime: "#B8E07A", amber: C.amber, red: C.red };
export const ds = StyleSheet.create({
  text: { ...body(500), fontSize: 13, lineHeight: 18, color: C.paper },
  small: { ...body(), fontSize: 12, lineHeight: 16, color: D.muted },
  label: { ...body(500), fontSize: 12, lineHeight: 16, color: D.muted },
  value: { ...body(600), fontSize: 13.5, lineHeight: 18, color: D.text },
  figure: { ...body(700), fontSize: 22, lineHeight: 28, color: D.text },
  heading: { ...body(700), fontSize: 16, lineHeight: 22, color: D.text, flexShrink: 1 },
  panel: { backgroundColor: D.panel, borderWidth: 1, borderColor: D.border, borderRadius: 10 },
  rule: { borderTopWidth: 1, borderColor: D.border },
  // A list row: its name on the left and its value on the right.
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36 },
  rowLabel: { ...body(500), fontSize: 13.5, lineHeight: 22, color: C.paper, flexShrink: 1 },
  rowName: { ...body(600), color: D.text },
  rowValue: { ...body(700), fontSize: 13.5, lineHeight: 22, color: D.text, textAlign: "right", flexShrink: 1, marginLeft: "auto" },
  // Flat buttons, one height, on both pages. `tall` is the header's.
  button: { minHeight: 32, borderRadius: 8, gap: 7 },
  buttonText: { fontSize: 13, lineHeight: 17, color: C.white },
  tall: { minHeight: 48, borderRadius: 9, paddingHorizontal: 14 },
  meta: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 10, rowGap: 5 },
  feed: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, borderColor: D.amber, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  feedText: { ...body(700), fontSize: 12, lineHeight: 16, color: D.amber },
  // The covers table: the same shares on its headings and rows.
  cell: { minWidth: 0, paddingRight: 2 },
  dealer: { width: "34%" }, amount: { width: "21%" }, change: { width: "17.4%" }, updated: { width: "14.4%" }, actions: { width: "13.2%" },
  th: { ...body(600), fontSize: 11.5, lineHeight: 16, color: D.muted },
});
