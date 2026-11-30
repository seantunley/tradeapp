import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart3 = (colors: Palette) => StyleSheet.create({
  gridUnseenBadge: {
    position: "absolute" as any,
    bottom: 8,
    left: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  gridUnseenBadgeText: {
    color: "#fff",
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  gridBody: {
    padding: 10,
    gap: 3,
    flex: 1,
    justifyContent: "space-between",
  },
  gridTitle: {
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
  gridDeriv: {
    fontSize: 12,
    fontWeight: "600",
  },
  // Dedicated M&M catalogue code line for the compact grid card.
  gridMmLine: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  gridMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    gap: 5,
    marginTop: 4,
  },
  gridMetaChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.10)",
  },
  gridMetaChipText: {
    fontSize: 10,
    fontWeight: "700",
  },
  gridFooter: {
    marginTop: 8,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: 3,
  },
  gridFooterRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 6,
  },
  gridFooterLabel: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.3,
    textTransform: "uppercase",
  },
  gridFooterValue: {
    fontSize: 13,
    fontWeight: "800",
  },
  // -- Grid card My Offer / Dealer Offer highlight --
  // Same "gold chip" as the list card but tuned for the grid's tighter
  // footprint. Sits directly below the neutral TradeAPP + Highest Cover
  // rows so it caps every card with a bold gold band.
  gridFooterHighlight: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 6,
    paddingHorizontal: 7,
    paddingVertical: 5,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  gridFooterHighlightLabel: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  gridFooterHighlightValue: {
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: -0.1,
  },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.lg },
  emptyTitle: { color: colors.text, fontSize: 18, fontWeight: "700", marginTop: spacing.sm },
  emptyText: { color: colors.textSecondary, fontSize: 14, textAlign: "center" },
  emptyBtn: {
    marginTop: spacing.md,
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.xl,
    paddingVertical: 12,
    borderRadius: radius.sm,
  },
  emptyBtnText: { color: colors.onPrimary, fontWeight: "800", letterSpacing: 0.5 },
  // Drafts card (dealer dashboard header)
  draftsCardWrap: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  draftsCard: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    marginBottom: spacing.md,
    overflow: "hidden",
  },
  draftsHeader: {
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.md,
    gap: spacing.sm,
  },
  draftsBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  draftsTitle: {
    color: colors.text,
    fontWeight: "800",
    fontSize: 14,
    letterSpacing: 0.5,
  },
  draftsSub: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  draftsList: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  draftRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  draftLabel: {
    color: colors.text,
    fontWeight: "700",
    fontSize: 13,
  },
  draftMeta: {
    color: colors.textDisabled,
    fontSize: 11,
    marginTop: 2,
    fontFamily: fonts.mono,
  },
  draftDeleteBtn: {
    padding: 6,
  },
});
