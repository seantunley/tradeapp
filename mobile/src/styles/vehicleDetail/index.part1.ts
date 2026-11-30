import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";

export const makeStylesPart1 = (colors: Palette) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  deleteBtn: { padding: 4 },
  backBtn: { padding: 4 },
  headerTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: "700",
    fontFamily: fonts.heading,
    flex: 1,
    textAlign: "center",
    letterSpacing: 0.3,
  },
  // ScrollView content — capped to a readable column width on desktop
  // so label/value pairs (e.g. "Year Registered: 2023") sit close
  // together instead of stretching to opposite edges of a 1440-px
  // viewport. Mobile stays 100% width because it's below the cap.
  scroll: {
    padding: spacing.lg,
    paddingBottom: 120,
    width: "100%",
    maxWidth: 820,
    alignSelf: "center",
  },
  // Red PDF badge — used on the "Download Valuation PDF" button to make
  // the download action obviously document-based (per user request).
  pdfBadge: {
    backgroundColor: "#E31C24",
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  pdfBadgeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1,
  },
  // Wrapper card that ties the TradeAPP Offer banner together with the
  // nested TradeAPP Offer History collapsible below it. Keeps them
  // visually linked as a single "offer" unit.
  fourbuyOfferCard: {
    marginBottom: spacing.md,
    borderRadius: radius.lg,
    overflow: "hidden",
  },
  nestedHistory: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    backgroundColor: colors.paper,
  },
  nestedHistoryToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  nestedHistoryTitle: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  nestedHistoryBody: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.md,
  },
  // Collapsible toggle row on the TradeAPP Offer History card.
  priceHistoryToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 4,
  },
  // Small "peek" caption under the Cover Offers Received header when
  // the panel is collapsed — shows the highest cover as a preview.
  coverOffersPeek: {
    color: colors.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  // Combined advisory shown below the AutoTrader + WeBuyCars deep-link
  // cards. Explains how the two markets differ so the dealer doesn't
  // treat them as apples-to-apples.
  compareAdvisory: {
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
  // Container for the AutoTrader + WeBuyCars comparison cards. Uses
  // flex-wrap so on narrow viewports (< ~640px total row width) the
  // second card wraps under the first — matching the historical
  // mobile-stacked layout. On wider screens both cards share the row
  // 50/50 thanks to their own `flex: 1` inside.
  compareCardsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    alignItems: "stretch",
  },
  compareAdvisoryText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 11,
    lineHeight: 16,
  },
  // ----- "Subject to View" advisory banner (top of detail page) -----
  unseenBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.sm + 2,
    marginBottom: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  unseenBannerTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  unseenBannerHint: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: 2,
    lineHeight: 15,
  },
  // -------- Dealer banner (submitter profile + cover + dealership) --------
  // On desktop the containing column can be extremely wide, which used
  // to stretch the cover banner into a shallow ~11:1 strip. We now
  // constrain the banner to a phone-friendly max width and use a
  // proper aspect ratio so the cover photo keeps its natural shape on
  // every viewport (mobile, tablet, desktop).
  dealerBanner: {
    marginBottom: spacing.md,
    marginHorizontal: spacing.md,
    position: "relative",
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
  },
  dealerBannerCoverClip: {
    width: "100%",
    // 16:9 matches the admin upload crop + the profile banner across
    // every platform so the picture is never partially cropped away.
    aspectRatio: 16 / 9,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    overflow: "hidden",
  },
  dealerBannerCover: {
    width: "100%",
    height: "100%",
  },
  dealerBannerCoverEmpty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.paper,
  },
  dealerBannerAvatarWrap: {
    position: "absolute",
    left: spacing.md,
    bottom: -22,
    padding: 3,
    backgroundColor: colors.bg,
    borderRadius: 40,
    zIndex: 2,
    ...(Platform.OS === "web"
      ? ({ boxShadow: "0 2px 6px rgba(0,0,0,0.15)" } as any)
      : { elevation: 3 }),
  },
  dealerBannerAvatar: {
    width: 64,
    height: 64,
    borderRadius: 32,
  },
  dealerBannerAvatarFallback: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.paper,
    alignItems: "center",
    justifyContent: "center",
  },
  dealerBannerBody: {
    paddingLeft: 88,
    paddingRight: spacing.md,
    paddingTop: 8,
    paddingBottom: 4,
    gap: 2,
    minHeight: 30,
  },
  dealerBannerName: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: -0.2,
  },
  dealerBannerJob: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "500",
  },
  dealerBannerCompany: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  // Reference badge — high-contrast, clean mono readout
  refBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    marginBottom: spacing.md,
  },
  refBadgeLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.5,
  },
  refBadgeValue: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
    fontFamily: fonts.mono,
    letterSpacing: 1,
  },
  // "Submitted by" chip
  submittedByChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.paper,
    marginBottom: spacing.md,
  },
  submittedByText: { color: colors.textSecondary, fontSize: 12, flex: 1 },
  submittedByBold: { color: colors.text, fontWeight: "700" },
  // Hero average rating
  heroBox: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    padding: spacing.lg,
    marginBottom: spacing.lg,
    alignItems: "center",
  },
  heroLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  heroTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    marginBottom: spacing.sm,
  },
  heroInfoBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.paper,
  },
  heroInfoText: { color: colors.textSecondary, fontSize: 11, fontWeight: "700", letterSpacing: 0.4 },
  heroRow: { flexDirection: "row", alignItems: "baseline" },
  heroValue: {
    color: colors.text,
    fontSize: 64,
    fontWeight: "900",
    fontFamily: fonts.mono,
    letterSpacing: -1,
    lineHeight: 68,
  },
  heroOutOf: {
    color: colors.textSecondary,
    fontSize: 20,
    fontWeight: "700",
    fontFamily: fonts.mono,
    marginLeft: 4,
  },
  heroBar: {
    height: 6,
    backgroundColor: colors.border,
    borderRadius: 3,
    marginTop: spacing.md,
    width: "100%",
    overflow: "hidden",
  },
  heroBarFill: { height: "100%", backgroundColor: colors.primary },
  unseenHeroCaption: {
    color: colors.textSecondary,
    fontSize: 11,
    marginTop: spacing.md,
    textAlign: "center",
    lineHeight: 16,
    letterSpacing: 0.2,
  },
  heroBreakdown: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.md,
    width: "100%",
    justifyContent: "space-between",
  },
  heroPill: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.paper,
  },
  heroPillLabel: { color: colors.textSecondary, fontSize: 10, fontWeight: "800", letterSpacing: 1 },
  heroPillValue: { color: colors.text, fontSize: 13, fontWeight: "800", fontFamily: fonts.mono, marginTop: 2 },
  priceBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.borderLight,
    marginBottom: spacing.lg,
  },
  priceLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: "700", letterSpacing: 0.5 },
  priceValue: { color: colors.text, fontSize: 30, fontWeight: "800", fontFamily: fonts.number, fontVariant: ["tabular-nums"], letterSpacing: -0.3, marginTop: 4 },
  priceNotes: { color: colors.textSecondary, fontSize: 13, marginTop: 4 },
});
