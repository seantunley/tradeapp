import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { MY_OFFER_ACCENT } from "@/src/features/submissions/model";

export const makeStylesPart2 = (colors: Palette) => StyleSheet.create({
  heroRefBadge: {
    position: "absolute",
    top: 10,
    right: 10,
    backgroundColor: "rgba(0,0,0,0.55)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  heroRefBadgeTxt: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.6,
    fontFamily: fonts.mono,
  },
  cardBody: {
    padding: spacing.md,
    gap: 6,
  },
  cardTitleBig: {
    color: colors.text,
    fontSize: 22,
    fontWeight: "900",
    letterSpacing: -0.3,
    lineHeight: 26,
  },
  cardSubtitleBig: {
    color: colors.textSecondary,
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: 0.05,
    marginTop: 1,
    lineHeight: 20,
  },
  // Dedicated M&M catalogue code line for the hero/big card variant.
  cardMmLine: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    marginTop: 4,
    fontVariant: ["tabular-nums"],
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      default: "ui-monospace, SFMono-Regular, Menlo, monospace",
    }),
  },
  cleanMetaRow: {
    flexDirection: "row",
    gap: spacing.md,
    marginTop: 6,
    alignItems: "center",
    flexWrap: "wrap",
  },
  cleanMetaItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  cleanMetaTxt: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.1,
  },
  // My Offer bar — the headline bottom-of-card affordance in the new
  // design. Full-width, emerald-tinted wash + outline, with the
  // amount or "Not set" on the right.
  myOfferBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: MY_OFFER_ACCENT + "77",
    backgroundColor: MY_OFFER_ACCENT + "18",
  },
  myOfferDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: MY_OFFER_ACCENT,
  },
  myOfferLabel: {
    flex: 1,
    color: MY_OFFER_ACCENT,
    fontSize: 13,
    fontWeight: "900",
    letterSpacing: 1,
  },
  myOfferAmount: {
    color: MY_OFFER_ACCENT,
    fontSize: 20,
    fontWeight: "900",
    letterSpacing: -0.3,
    fontFamily: fonts.number,
  },
  myOfferAmountMuted: {
    color: colors.queuePositive,
    fontSize: 14,
    fontWeight: "700",
    fontStyle: "italic",
    letterSpacing: 0.3,
  },
  // Legacy left-thumbnail layout styles — retained for any lingering
  // references (admin stage silo list / older code paths) but the
  // main list card now uses the hero styles above.
  cardTop: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  thumbWrap: {
    width: 68,
    height: 52,
    borderRadius: radius.sm,
    overflow: "hidden",
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
  },
  thumb: { width: "100%", height: "100%" },
  thumbPlaceholder: { flex: 1, alignItems: "center", justifyContent: "center" },
  cardRef: { color: colors.text, fontSize: 14, fontWeight: "800", letterSpacing: 0.6, fontFamily: fonts.mono, marginBottom: 6 },
  cardTitle: { color: colors.text, fontSize: 17, fontWeight: "700", letterSpacing: 0.1 },
  // Lighter subtitle sitting directly under the bold title. Renders
  // the derivative (or model, when no derivative). Keeps every list
  // card in step with the grid layout's title/subtitle rhythm.
  cardSubtitle: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.05,
    marginTop: 2,
  },
  unseenPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 6,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.paper,
    borderWidth: 1,
    borderColor: colors.border,
  },
  unseenPillText: {
    color: colors.textSecondary,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  badgeText: { fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  metaRow: { flexDirection: "row", gap: spacing.md, marginTop: spacing.sm, flexWrap: "wrap" },
  metaItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  metaText: { color: colors.textSecondary, fontSize: 13, letterSpacing: 0.1 },
  dealerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  dealerText: { color: colors.textSecondary, fontSize: 12 },
  priceRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  priceLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: "600" },
  priceValue: { color: colors.success, fontSize: 18, fontWeight: "800" },
  // ---- Unified offers panel (list card) ----
  // A single grouped container that holds TradeAPP Offer, Cover Offer
  // (highest external cover), and the dealer's own My Offer. Each
  // row is a coloured left-dot + label + right-aligned amount. My
  // Offer sits at the bottom on a subtle emerald wash so it still
  // reads as "the dealer's own number" without shouting like the
  // previous outlined gold pill.
  offersPanel: {
    marginTop: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
    overflow: "hidden",
  },
  offersRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 10,
  },
  offersRowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  offersMyRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 12,
    paddingHorizontal: 12,
    gap: 10,
  },
  offersMyRowWithDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  offersDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  offersRowLabel: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.5,
    textTransform: "uppercase" as const,
  },
  offersRowValue: {
    fontSize: 16,
    fontWeight: "800",
    letterSpacing: -0.2,
    fontVariant: ["tabular-nums"],
  },
  offersRowValueMuted: {
    color: colors.queuePositive,
    fontSize: 12,
    fontWeight: "700",
  },
  // ---- Legacy price row (kept for other callers) ----

  // ---- View toggle toolbar (list ↔ grid, plus 3/6 cols) ----
  viewToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  viewToggle: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: radius.sm,
    padding: 2,
    gap: 2,
  },
  viewToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.sm - 2,
  },
  viewToggleText: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
  // ---- WeBuyCars-style grid (web only) ----
  gridScroll: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  gridContainer: {
    flexDirection: "row",
    flexWrap: "wrap" as const,
    marginHorizontal: -6,
  },
  gridCol: {
    paddingHorizontal: 6,
    paddingBottom: 12,
  },
  gridCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: "hidden",
    // Match sibling card heights within a row.
    height: "100%",
    display: "flex" as any,
    flexDirection: "column",
  },
  gridImgWrap: {
    width: "100%",
    aspectRatio: 4 / 3,
    position: "relative" as any,
    ...(Platform.OS === "web" ? ({ cursor: "pointer" as any } as any) : {}),
  },
  gridImg: {
    width: "100%",
    height: "100%",
  },
  gridImgEmpty: {
    alignItems: "center",
    justifyContent: "center",
  },
  gridRefBadge: {
    position: "absolute" as any,
    top: 8,
    left: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 5,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  gridRefBadgeText: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  gridStatusBadge: {
    position: "absolute" as any,
    top: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  gridStatusBadgeText: {
    color: "#fff",
    fontSize: 10,
    fontWeight: "800",
  },
  // Deal-outcome pill — bottom-right of the photo. Mirrors the shape of
  // the workflow status badge (top-right) but uses outcome colours
  // (emerald / red / amber). Compact so it doesn't fight for space with
  // the "SUBJECT TO VIEW" indicator (bottom-left).
  gridDealBadge: {
    position: "absolute" as any,
    bottom: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  // Deal outcome pill for the LIST card metaRow. Softer than the grid
  // overlay pill — uses translucent background + coloured border so it
  // sits in-flow with the other meta chips without dominating.
  dealPillList: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  dealPillListTxt: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.3,
  },
});
