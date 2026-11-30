import { StyleSheet } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { COCKPIT } from "@/src/features/admin-dashboard/helpers";

export const makeStylesPart1 = (colors: Palette) => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  topbar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    // Allow the topbar to wrap onto two rows when the viewport can't
    // fit the whole ribbon in one line — prevents the Export CSV /
    // logout controls from being clipped on smaller desktop widths.
    flexWrap: "wrap",
    rowGap: spacing.sm,
    columnGap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  topbarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    // Wrap the module switcher onto a second row when it doesn't fit
    // beside the logo — keeps every module reachable at 1024-1280 widths.
    flexWrap: "wrap",
    rowGap: spacing.sm,
    flexShrink: 1,
  },
  topbarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexWrap: "wrap",
    rowGap: spacing.sm,
  },
  logo: { width: 132, height: 46 },
  divider: { width: 1, height: 26, backgroundColor: colors.border },
  topbarSub: {
    color: colors.textSecondary,
    fontFamily: fonts.heading,
    letterSpacing: 2,
    fontSize: 11,
    textTransform: "uppercase",
    fontWeight: "700",
  },
  viewSwitch: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.card,
    overflow: "hidden",
    flexWrap: "wrap",
  },
  viewBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  // Batch D fix (2026-10-28): nav pill active-state anchored to the
  // COCKPIT ivory token (#F6F6F4) rather than colors.primary which the
  // theme palette resolves to pure white. Keeps the inverted-primary
  // pattern consistent with every retoned admin surface (A/C/D).
  viewBtnActive: { backgroundColor: COCKPIT.textPrimary, borderColor: COCKPIT.textPrimary },
  viewBtnText: { color: colors.text, fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  viewBtnTextActive: { color: "#111111", fontWeight: "800" },
  // ----------------- Cockpit Home landing view -----------------
  // Charcoal palette (Batch A — approved 2026-01-29). All values
  // below are hardcoded to the COCKPIT constants so the Home view
  // renders the new palette regardless of theme mode. Other admin
  // sub-modules remain theme-driven.
  homeWrap: {
    padding: spacing.xl,
    gap: spacing.lg,
    maxWidth: 1400,
    width: "100%",
    alignSelf: "center",
    backgroundColor: COCKPIT.bg,
  },
  homeHeader: { gap: 6 },
  homeTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: -0.4,
  },
  homeSubtitle: {
    color: COCKPIT.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  // --------------------------------------------------------------
  // Batch D — rebuilt Admin Home layout. All new keys below the
  // existing homeWrap / homeHeader / homeTitle / homeSubtitle so the
  // historical identifiers stay unchanged (they're still consumed by
  // the Submissions view and Billing-reserved blocks).
  // --------------------------------------------------------------
  topbarDate: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    marginRight: 4,
  },
  topbarAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: "center",
    justifyContent: "center",
  },
  topbarAvatarText: {
    color: COCKPIT.textPrimary,
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  homeTitleRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.md,
    marginBottom: 4,
  },
  homeTitleRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  homeDateText: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
    fontWeight: "500",
  },
  homeGhostBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    backgroundColor: COCKPIT.card,
  },
  homeGhostBtnText: {
    color: COCKPIT.textPrimary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  homeKpiStrip: {
    flexDirection: "row",
    gap: spacing.md,
    flexWrap: "wrap",
  },
  homeKpiTile: {
    flex: 1,
    minWidth: 220,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: 6,
  },
  homeKpiIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.cardElev,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  homeKpiLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.2,
  },
  homeKpiValue: {
    color: COCKPIT.textPrimary,
    fontSize: 30,
    fontWeight: "800",
    letterSpacing: -0.4,
    marginTop: 2,
  },
  homeKpiSub: {
    color: COCKPIT.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  homeSectionHead: { marginTop: 2, marginBottom: -4 },
  homeSectionTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
  homeTilesGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.md,
  },
  homeQuickTile: {
    flexGrow: 1,
    flexBasis: "22%",
    minWidth: 240,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 14,
    paddingHorizontal: spacing.md,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
  },
  homeQuickIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.cardElev,
    alignItems: "center",
    justifyContent: "center",
  },
  homeQuickLabel: {
    color: COCKPIT.textPrimary,
    fontSize: 14,
    fontWeight: "700",
  },
  homeQuickSub: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
    marginTop: 1,
  },
  homeSplitRow: {
    flexDirection: "row",
    gap: spacing.md,
    flexWrap: "wrap",
  },
  homeSplitLeft: {
    flexGrow: 65,
    flexBasis: 540,
    minWidth: 480,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: 4,
  },
  homeSplitRight: {
    flexGrow: 35,
    flexBasis: 320,
    minWidth: 300,
    backgroundColor: COCKPIT.card,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    borderRadius: radius.lg,
    padding: spacing.md,
  },
  homeCardHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.sm,
  },
  homeCardTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: 0.1,
  },
  homeRecentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COCKPIT.border,
  },
  homeRecentThumb: {
    width: 60,
    height: 44,
    borderRadius: radius.sm,
    backgroundColor: COCKPIT.cardElev,
    borderWidth: 1,
    borderColor: COCKPIT.border,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  homeRecentThumbImg: { width: "100%", height: "100%" },
  homeRecentMain: { flex: 1.6, minWidth: 160 },
  homeRecentTitle: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
  },
  homeRecentSub: {
    color: COCKPIT.textSecondary,
    fontSize: 11,
    marginTop: 1,
  },
  homeRecentSubmitter: {
    flex: 1,
    minWidth: 120,
    color: COCKPIT.textSecondary,
    fontSize: 12,
  },
  homeStatusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  homeStatusPillText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  homeSkelLine: {
    height: 10,
    borderRadius: 4,
    backgroundColor: COCKPIT.cardElev,
  },
  homeEmptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.xl,
    gap: 6,
  },
  homeEmptyText: {
    color: COCKPIT.textSecondary,
    fontSize: 13,
  },
  homeMtdKv: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 7,
  },
  homeMtdKvLabel: {
    color: COCKPIT.textSecondary,
    fontSize: 12,
  },
  homeMtdKvValue: {
    color: COCKPIT.textPrimary,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  homeMtdDivider: {
    height: 1,
    backgroundColor: COCKPIT.border,
    marginVertical: 8,
  },
  homeMtdCta: {
    marginTop: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 11,
    borderRadius: radius.md,
    backgroundColor: COCKPIT.textPrimary,
  },
  homeMtdCtaText: {
    color: "#111111",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
});
