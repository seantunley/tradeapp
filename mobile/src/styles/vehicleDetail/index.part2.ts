import { StyleSheet } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart2 = (colors: Palette) => StyleSheet.create({
  pendingBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    marginBottom: spacing.lg,
  },
  pendingText: { color: colors.textSecondary, fontWeight: "700", letterSpacing: 0.5, fontSize: 13 },
  // Price history log
  priceHistoryBox: {
    marginBottom: spacing.md,
  },
  // Cover Offers Received (Pricing Agents)
  coverOffersBox: {
    marginBottom: spacing.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  coverOffersHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  coverOffersTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  coverOffersSub: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
    marginBottom: spacing.sm,
  },
  // Bottom-of-list legal disclaimer for cover offers — reminds the
  // dealer that a cover is contingent on a physical inspection and
  // that they should confirm with the covering dealer before
  // proceeding. Rendered as an icon-led paragraph inside a tinted
  // rounded box so it reads as a formal notice rather than just
  // small print.
  coverOffersDisclaimer: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: spacing.sm,
    padding: spacing.sm + 2,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  coverOffersDisclaimerText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    fontStyle: "italic",
  },
  coverOfferRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  // Round profile photo shown at the head of each cover row.
  coverOfferAvatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  coverOfferAvatarFallback: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primary + "22",
    borderWidth: 1,
    borderColor: colors.primary + "55",
  },
  coverOfferAvatarInitial: {
    color: colors.primary,
    fontSize: 15,
    fontWeight: "800",
  },
  coverOfferPriceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  coverOfferPrice: {
    color: "#16A34A",
    fontSize: 20,
    fontWeight: "900",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.3,
  },
  coverOfferStatusChip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  coverOfferStatusTxt: {
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  coverOfferAgent: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "600",
    marginTop: 2,
  },
  coverOfferDate: {
    color: colors.textDisabled,
    fontSize: 10,
    fontFamily: fonts.mono,
    marginTop: 2,
  },
  coverOfferNote: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 4,
    fontStyle: "italic",
  },
  coverOfferPhone: {
    color: colors.textSecondary,
    fontSize: 11,
    fontFamily: fonts.mono,
  },
  // -------- Deal Tracking & Profit Analysis (dealer + admin only) --------
  dealBox: {
    // Match the width of the sibling Dealer Offer card above — the
    // parent scroll's padding already provides horizontal insets, so
    // no extra `marginHorizontal` is needed here. `marginTop` gives
    // clear vertical separation from the Dealer Offer card.
    marginTop: spacing.md,
    marginBottom: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    gap: spacing.sm,
  },
  dealHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dealTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: -0.1,
  },
  dealSub: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 1,
    lineHeight: 15,
  },
  dealBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  dealBadgeText: {
    color: colors.textSecondary,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.8,
  },
  // Tri-state outcome pill (PENDING · DEAL DONE · NO DEAL DONE)
  dealOutcomePill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
  },
  dealOutcomePillText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
  },
  dealOutcomePending: {
    backgroundColor: "#B67900", // amber — awaiting a decision
  },
  dealOutcomeOk: {
    backgroundColor: "#1F7A3A", // green — deal done
  },
  dealOutcomeNo: {
    backgroundColor: "#5A5A5F", // neutral grey — deal not done
  },
  dealStage: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    gap: 10,
  },
  dealStageHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  dealStagePill: {
    width: 22, height: 22, borderRadius: 11,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  dealStagePillText: {
    color: colors.onPrimary,
    fontSize: 11,
    fontWeight: "800",
  },
  dealStageTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
    letterSpacing: -0.1,
  },
  dealChoiceRow: {
    flexDirection: "row",
    gap: 8,
  },
  dealChoiceBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  dealChoiceBtnYes: {
    borderColor: "#1F7A3A",
    backgroundColor: "#1F7A3A",
  },
  dealChoiceBtnNo: {
    borderColor: "#6B7280",
    backgroundColor: "#6B7280",
  },
  dealChoiceBtnPending: {
    // Amber = "no decision yet" — matches the outcome pill at the top
    // so the two visual signals stay in sync.
    borderColor: "#B67900",
    backgroundColor: "#B67900",
  },
  dealChoiceBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  dealChoiceBtnTextActive: {
    color: "#fff",
  },
  dealField: {
    gap: 4,
  },
  dealFieldLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  dealInputWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.paper,
    paddingHorizontal: 10,
  },
  dealInputPrefix: {
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: "800",
    marginRight: 6,
  },
  dealInput: {
    flex: 1,
    color: colors.text,
    fontSize: 15,
    fontWeight: "700",
    paddingVertical: 10,
    fontVariant: ["tabular-nums"],
  },
  dealMeta: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  dealPnl: {
    marginTop: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    gap: 6,
  },
  dealPnlOk: {
    borderColor: "#1F7A3A" + "66",
    backgroundColor: "#1F7A3A" + "1A",
  },
  dealPnlLoss: {
    borderColor: "#B3261E" + "66",
    backgroundColor: "#B3261E" + "1A",
  },
  dealPnlNeutral: {
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  dealPnlRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  dealPnlDivider: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 6,
    marginTop: 2,
  },
  dealPnlLbl: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  dealPnlVal: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  dealPnlProfitRow: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 8,
    marginTop: 4,
    alignItems: "flex-end",
  },
  dealPnlProfitLbl: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
});
