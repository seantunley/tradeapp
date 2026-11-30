import { StyleSheet } from "react-native";
import { type Palette } from "@/src/theme/ThemeContext";
import { makeStylesPart1 } from "./styles.part1";
import { makeStylesPart2 } from "./styles.part2";
import { makeStylesPart3 } from "./styles.part3";

export const makeStyles = (colors: Palette) => ({
  ...makeStylesPart1(colors),
  ...makeStylesPart2(colors),
  ...makeStylesPart3(colors),
});

// ─── Feb 2026 native-only redesign styles (My Submissions) ───────────
// Dedicated palette per Dave's brief — decoupled from the theme so the
// native screen looks the same regardless of global light/dark toggle.
// Used ONLY inside the `Platform.OS !== "web"` branches above.
export const v2Styles = StyleSheet.create({
  // Header (compact single row)
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 12,
    backgroundColor: "#151515",
  },
  headerTitle: { color: "#F6F6F4", fontSize: 24, fontWeight: "700", letterSpacing: -0.3 },
  headerSub: { color: "#B9B9B9", fontSize: 13, marginTop: 2 },
  newBtn: {
    flexDirection: "row", alignItems: "center", gap: 4,
    backgroundColor: "#F4F4F0",
    paddingHorizontal: 12, paddingVertical: 8,
    borderRadius: 20,
  },
  newBtnTxt: { color: "#111111", fontSize: 13, fontWeight: "700" },

  // Slim flat tabs
  tabsRow: {
    flexDirection: "row",
    paddingHorizontal: 16,
    gap: 20,
    backgroundColor: "#151515",
    marginBottom: 8,
  },
  tab: { paddingVertical: 10 },
  tabInner: { flexDirection: "row", alignItems: "center", gap: 6 },
  tabLabel: { color: "#B9B9B9", fontSize: 14, fontWeight: "500" },
  tabLabelActive: { color: "#F6F6F4", fontWeight: "600" },
  tabUnderline: {
    position: "absolute", left: 0, right: 0, bottom: 0,
    height: 1.5, backgroundColor: "#F6F6F4", borderRadius: 1,
  },
  tabBadgeNeutral: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: "#3A3A3A", alignItems: "center",
  },
  tabBadgeNeutralTxt: { color: "#F6F6F4", fontSize: 11, fontWeight: "700" },
  tabBadgeDone: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: "#103E28", alignItems: "center",
  },
  tabBadgeDoneTxt: { color: "#50D890", fontSize: 11, fontWeight: "700" },
  tabBadgeNo: {
    minWidth: 20, paddingHorizontal: 6, paddingVertical: 2,
    borderRadius: 10, backgroundColor: "#412329", alignItems: "center",
  },
  tabBadgeNoTxt: { color: "#FF8DA1", fontSize: 11, fontWeight: "700" },

  // Horizontal vehicle card
  card: {
    backgroundColor: "#242424",
    marginHorizontal: 16,
    marginBottom: 12,
    borderRadius: 12,
    overflow: "hidden",
  },
  cardBody: { padding: 14, gap: 10 },
  refTop: {
    color: "#B9B9B9",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.1,
  },
  topRow: { flexDirection: "row", gap: 12 },
  thumbWrap: { flex: 0.42, aspectRatio: 5 / 4, borderRadius: 8, overflow: "hidden", backgroundColor: "#151515" },
  thumb: { width: "100%", height: "100%" },
  thumbEmpty: { alignItems: "center", justifyContent: "center" },
  topInfo: { flex: 1, gap: 4 },
  titleYm: { color: "#F6F6F4", fontSize: 19, fontWeight: "700", letterSpacing: -0.2 },
  titleDeriv: { color: "#F6F6F4", fontSize: 15, fontWeight: "500" },
  mmCode: { color: "#B9B9B9", fontSize: 13, fontWeight: "500" },
  metaRow: { flexDirection: "row", gap: 16, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  metaTxt: { color: "#B9B9B9", fontSize: 13 },
  divider: { height: 1, backgroundColor: "#3A3A3A", marginTop: 2 },
  submitter: { color: "#B9B9B9", fontSize: 13, lineHeight: 18 },
  dateLine: { color: "#B9B9B9", fontSize: 12 },

  // Off-white MY OFFER strip
  offerStrip: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    flexWrap: "wrap", gap: 8,
    backgroundColor: "#F4F4F0",
    paddingHorizontal: 16, paddingVertical: 12,
  },
  offerLabel: {
    color: "#111111", fontSize: 11, fontWeight: "700", letterSpacing: 1.2,
    textTransform: "uppercase",
  },
  offerAmount: { color: "#111111", fontSize: 26, fontWeight: "700", letterSpacing: -0.5 },
  offerAmountMuted: { color: "#111111", fontSize: 14, fontWeight: "500", opacity: 0.5 },
});
