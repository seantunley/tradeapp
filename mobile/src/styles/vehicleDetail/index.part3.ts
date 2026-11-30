import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart3 = (colors: Palette) => StyleSheet.create({
  dealPnlProfitVal: {
    color: "#1F7A3A",
    fontSize: 22,
    fontWeight: "800",
    fontVariant: ["tabular-nums"],
    letterSpacing: -0.4,
  },
  dealPnlProfitValLoss: {
    color: "#B3261E",
  },
  dealPnlMargin: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
    fontWeight: "600",
  },
  dealPdfBtn: {
    marginTop: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.text,
  },
  dealPdfBtnText: {
    color: colors.onPrimary,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  // Secondary (outlined) style for the Reconditioning Sheet button —
  // sits directly below the primary Profit Analysis PDF button so both
  // downloads share the same footprint without competing for the eye.
  dealReconBtn: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  // Assign Suppliers pill — outlined primary-tinted button that lives
  // directly above the Reconditioning Sheet download so the dealer sees
  // it as the natural pre-flight step (pick who does the work → download
  // the sheet). Compact width so it doesn't compete visually with the
  // full-width PDF buttons below it.
  assignSuppliersPill: {
    marginTop: spacing.sm,
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.primary + "55",
    backgroundColor: colors.primary + "18",
  },
  assignSuppliersPillText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: "800" as const,
    letterSpacing: 0.3,
  },
  // "Update Profit Analysis" save button — replaces the on-blur autosave
  // so the dealer explicitly commits their edits.
  dealSaveBtn: {
    marginTop: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 13,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  // ---- Standalone Dealer Offer card ----
  // Sits above the Deal Tracking section. Visible to every user on
  // the owning dealership + admins. Only managerial users (pricing
  // agents) can edit — everyone else sees the current amount and a
  // read-only helper line.
  dealerOfferCard: {
    marginTop: spacing.md,
    marginBottom: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.primary + "55",
    backgroundColor: colors.card,
    gap: 8,
  },
  dealerOfferHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  dealerOfferTitle: {
    fontSize: 18,
    fontWeight: "900",
    color: colors.text,
    letterSpacing: -0.3,
    flex: 1,
  },
  dealerOfferPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: "#1F7A3A",
  },
  dealerOfferPillText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1,
  },
  dealerOfferBigNumber: {
    fontSize: 34,
    fontWeight: "900",
    color: colors.text,
    marginTop: 6,
    letterSpacing: -0.8,
  },
  dealerOfferMeta: {
    fontSize: 12,
    fontWeight: "600",
    color: colors.textSecondary,
    marginTop: -2,
  },
  dealerOfferHelp: {
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 19,
    marginTop: 8,
  },
  dealerOfferInputRow: {
    flexDirection: "row",
    gap: 10,
    marginTop: 14,
    alignItems: "stretch",
  },
  // Feb 2027: input + button now stack vertically so the amount field
  // gets the full card width (fixes the ≥1,000,000 truncation Dave
  // flagged) and the SAVE button reads as a primary CTA under it.
  dealerOfferInputStack: {
    marginTop: 14,
    gap: 12,
  },
  dealerOfferInput: {
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.bg,
    borderRadius: radius.md,
    paddingHorizontal: 16,
    paddingVertical: Platform.OS === "web" ? 16 : 12,
    color: colors.text,
    fontSize: 30,
    fontWeight: "900",
    letterSpacing: -0.5,
    minHeight: 64,
    width: "100%",
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" as any } as any) : {}),
  },
  dealerOfferSaveBtn: {
    backgroundColor: colors.primary,
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 60,
    width: "100%",
  },
  dealerOfferSaveBtnText: {
    color: colors.onPrimary,
    fontWeight: "900",
    fontSize: 13,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  dealerOfferHistoryToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    paddingVertical: 4,
    alignSelf: "flex-start",
  },
  dealerOfferHistoryToggleText: {
    fontSize: 11,
    fontWeight: "800",
    color: colors.textSecondary,
    letterSpacing: 0.3,
  },
  dealerOfferHistoryList: {
    marginTop: 6,
    gap: 6,
  },
  dealerOfferHistoryRow: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: 10,
    backgroundColor: colors.bg,
  },
  dealerOfferHistoryAmount: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "800",
  },
  dealerOfferHistoryMeta: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  dealSaveBtnPrimary: {
    backgroundColor: "#1F7A3A",
    borderColor: "#1F7A3A",
  },
  dealSaveBtnSaved: {
    backgroundColor: colors.paper,
    borderColor: colors.border,
  },
  dealSaveBtnText: {
    color: "#fff",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  // Cover-placement bottom bar (pricing-agent mode)
  coverPlaceBar: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    padding: spacing.md,
    borderTopWidth: 1,
    backgroundColor: colors.card,
    borderTopColor: colors.border,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: -2 },
    elevation: 8,
  },
  coverPlacedTitle: {
    color: colors.success,
    fontWeight: "800",
    fontSize: 15,
  },
  coverPlacedSub: {
    color: colors.textDisabled,
    fontSize: 11,
    marginTop: 2,
  },
  coverInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 10,
    fontSize: 15,
    fontWeight: "700",
    color: colors.text,
    backgroundColor: colors.bg,
  },
  coverBillNote: {
    color: colors.textDisabled,
    fontSize: 10,
    marginTop: 4,
  },
  coverBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 120,
  },
  coverBtnText: {
    color: colors.onPrimary,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  // Stacked vertically: Decline sits directly above Place Cover so
  // both live in the same right-hand column and the label + colour
  // contrast make the primary/destructive choice obvious.
  coverBtnRow: {
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "center",
    gap: 8,
  },
  coverDeclineBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: radius.sm,
    backgroundColor: "#DC2626",
    minWidth: 120,
  },
  coverDeclineBtnText: {
    color: "#fff",
    fontWeight: "800",
    letterSpacing: 0.3,
  },
  priceHistoryRow: {
    flexDirection: "row",
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  priceHistoryDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.text,
    marginTop: 6,
  },
  priceHistoryHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 6,
  },
  priceHistoryAction: {
    color: colors.textSecondary,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 1.4,
  },
  priceHistoryDate: {
    color: colors.textDisabled,
    fontSize: 10,
    fontFamily: fonts.mono,
  },
  priceHistoryPriceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 4,
  },
  priceHistoryOld: {
    color: colors.textSecondary,
    fontSize: 13,
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    textDecorationLine: "line-through",
  },
  priceHistoryNew: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
  },
  priceHistoryDelta: {
    fontSize: 11,
    fontWeight: "700",
    fontFamily: fonts.number,
    fontVariant: ["tabular-nums"],
    marginLeft: 4,
  },
  priceHistoryComment: {
    color: colors.text,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
});
