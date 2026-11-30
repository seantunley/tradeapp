import { StyleSheet } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { COCKPIT } from "@/src/features/admin-dashboard/helpers";

export const makeStylesPart6 = (colors: Palette) => StyleSheet.create({
  dealAdminRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
  },
  dealAdminLbl: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
  },
  dealAdminOutcome: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
    marginBottom: spacing.sm,
  },
  dealAdminOutcomeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
  },
  dealAdminVal: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  dealAdminMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    marginTop: 2,
    marginBottom: 4,
    textAlign: "right",
  },
  dealAdminPnl: {
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: "center",
  },
  dealAdminPnlLbl: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
    marginBottom: 4,
  },
  dealAdminPnlVal: {
    fontSize: 26,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.4,
  },
  dealAdminPnlMargin: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  tyreHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
  },
  tyreSpecBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: "#000",
  },
  tyreSpecText: { color: "#fff", fontFamily: fonts.mono, fontSize: 13, fontWeight: "700", letterSpacing: 0.5 },
  tyreRimText: { color: COCKPIT.textSecondary, fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },
  tyreTotalBox: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
    marginBottom: spacing.md,
    alignItems: "center",
  },
  tyreTotalLabel: { color: COCKPIT.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.5 },
  tyreTotalValue: { color: COCKPIT.textPrimary, fontSize: 28, fontWeight: "800", fontFamily: fonts.number, fontVariant: ["tabular-nums"], letterSpacing: -0.3, marginTop: 4 },
  // ---- Batch B.5: 65/35 right-pane grid (web desktop ≥ 1024 only) ----
  // Pure structural wrappers; no palette or typography changes. Width
  // guard happens at the call site via `isWideGrid` so narrow web + any
  // sub-1024 preview path renders the inherited single-column flow.
  subDetailGrid: {
    flexDirection: "row",
    gap: 20,
    alignItems: "flex-start",
    width: "100%",
  },
  subDetailLeftCol: {
    flexBasis: "65%",
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    gap: spacing.md,
  },
  subDetailRightRail: {
    flexBasis: "35%",
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 300,
    gap: spacing.md,
    // position: "sticky" is a web-only CSS property; RN style passes
    // it through on the web platform via react-native-web. Harmless
    // on native (ignored). `top` is only meaningful under sticky.
    position: "sticky" as any,
    top: 20,
  },
  subDealerIdCompact: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  subDealerIdCompactAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.bg,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  subDealerIdCompactName: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "800",
  },
  subDealerIdCompactMeta: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
});
