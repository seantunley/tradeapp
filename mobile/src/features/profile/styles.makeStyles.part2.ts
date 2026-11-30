import { StyleSheet } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart2 = (colors: Palette, isWide: boolean) => StyleSheet.create({
  referralCodeLabel: {
    color: colors.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  referralCodeValue: {
    color: colors.text,
    fontSize: 22,
    fontWeight: "800",
    letterSpacing: 3,
    fontFamily: fonts.mono,
    marginTop: 4,
  },
  shareBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.primary,
  },
  shareBtnText: {
    color: colors.onPrimary,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  // Appearance / theme toggle
  themeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  themeLabel: { color: colors.text, fontSize: 14, fontWeight: "700", letterSpacing: 0.2 },
  themeSub: { color: colors.textSecondary, fontSize: 12, marginTop: 2, lineHeight: 16 },
  themeToggleGroup: {
    flexDirection: "row",
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.pill,
    padding: 3,
    gap: 2,
  },
  themeToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  themeToggleBtnActive: {
    backgroundColor: colors.primary,
  },
  themeToggleText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  themeToggleTextActive: {
    color: colors.onPrimary,
  },
  // Aug 2026: constrains the tail of the profile (Notifications,
  // Sign Out, Danger Zone) to the same 720 px max-width the identity
  // and card blocks above use, so on wide screens the whole page
  // aligns flush instead of the footer stretching edge-to-edge.
  footerStack: {
    ...(isWide
      ? { maxWidth: 720, width: "100%", alignSelf: "center", paddingHorizontal: spacing.lg * 2 }
      : {}),
  },
  logoutBtn: {
    marginHorizontal: spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.danger + "55",
    backgroundColor: colors.danger + "11",
    marginTop: spacing.md,
  },
  logoutText: { color: colors.danger, fontWeight: "700", fontSize: 15 },
  // Danger Zone — a well-separated block below the Sign Out button
  // that guards the Delete My Account action. The visual break
  // (divider + generous top margin + heading + explainer copy) plus
  // the low-emphasis text-link CTA style guarantees the destructive
  // action cannot be reached by a stray thumb aiming for Sign Out.
  dangerZone: {
    marginTop: 56,          // ≥ two Sign-Out button heights of vertical space
    marginHorizontal: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    backgroundColor: "transparent",
  },
  dangerZoneDivider: {
    height: 1,
    backgroundColor: colors.borderLight,
    marginBottom: spacing.md,
  },
  dangerZoneHeader: {
    color: "#B91C1C",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.8,
    marginBottom: 6,
  },
  dangerZoneBody: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginBottom: spacing.sm,
  },
  deleteAccountLink: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  deleteAccountLinkText: {
    color: "#B91C1C",
    fontWeight: "700",
    fontSize: 12,
    textDecorationLine: "underline",
  },
  deleteModalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", alignItems: "center", justifyContent: "center", padding: spacing.md },
  deleteModalCard: { width: "min(460px, 92vw)" as any, backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.md, borderWidth: 1, borderColor: colors.borderLight },
  deleteModalTitle: { color: colors.text, fontSize: 16, fontWeight: "800", marginBottom: 8 },
  deleteModalBody: { color: colors.textSecondary, fontSize: 13, lineHeight: 18, marginBottom: spacing.md },
  deleteInput: { color: colors.text, fontSize: 14, paddingVertical: 10, paddingHorizontal: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderLight, backgroundColor: colors.bg, marginBottom: 10 },
  deleteBtnRow: { flexDirection: "row", gap: 10, marginTop: 4 },
  deleteCancelBtn: { flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: radius.md, borderWidth: 1, borderColor: colors.borderLight, backgroundColor: colors.bg },
  deleteCancelText: { color: colors.text, fontWeight: "700", fontSize: 13 },
  deleteConfirmBtn: { flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: radius.md, backgroundColor: "#B91C1C" },
  deleteConfirmText: { color: "#fff", fontWeight: "800", fontSize: 13 },
});
