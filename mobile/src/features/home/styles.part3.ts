import { StyleSheet } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { TILE_HEIGHT_MOBILE, TILE_HEIGHT_WIDE } from "@/src/features/home/content";

export const makeStylesPart3 = (colors: Palette, isWide: boolean, windowWidth: number = 0) => {
  const TILE_HEIGHT = isWide ? TILE_HEIGHT_WIDE : TILE_HEIGHT_MOBILE;
  return StyleSheet.create({
    // Front page
    pageFront: {
      flex: 1,
      padding: spacing.sm,
      justifyContent: "center",
      alignItems: "flex-start",
      gap: spacing.sm,
    },
    iconChip: {
      width: 44, height: 44, borderRadius: 22,
      backgroundColor: "#fff",
      alignItems: "center", justifyContent: "center",
    },
    frontTitle: { fontFamily: fonts.heading, color: colors.text, fontSize: 22 },
    frontSub: { fontFamily: fonts.body, color: colors.textSecondary, fontSize: 13 },
    // Bullet point page
    pagePoint: { flex: 1, padding: spacing.sm, gap: spacing.md, justifyContent: "space-between" },
    pointNumRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
    pointNumChip: {
      width: 28, height: 28, borderRadius: 14,
      backgroundColor: colors.primary,
      alignItems: "center", justifyContent: "center",
    },
    pointNumText: { color: colors.onPrimary || "#000", fontSize: 13, fontWeight: "800" },
    pointEyebrow: { fontFamily: fonts.heading, color: colors.textSecondary, fontSize: 11, letterSpacing: 1 },
    pointBody: { flex: 1, flexDirection: "row", gap: spacing.md, alignItems: "flex-start", paddingRight: spacing.sm },
    pointIconChip: {
      width: 40, height: 40, borderRadius: 20,
      backgroundColor: "#fff",
      alignItems: "center", justifyContent: "center",
      marginTop: 4,
    },
    pointText: { flex: 1, color: colors.text, fontSize: 15, lineHeight: 21, fontWeight: "500" },
    // Footer page
    pageFooter: { flex: 1, alignItems: "center", justifyContent: "center", gap: spacing.sm, padding: spacing.md },
    footerText: {
      color: colors.text,
      fontSize: 17,
      fontStyle: "italic",
      fontWeight: "600",
      textAlign: "center",
      lineHeight: 24,
    },
    // Full-bleed hero page — used by the "Trade with Confidence" 5-page
    // cinematic cycle. Extends past the tile's inner padding so the
    // image fills the entire card (matching the ad page's bleed logic).
    // Rounded corners are inherited from the parent `tileFace` clip.
    pageHero: {
      position: "absolute",
      top: -spacing.md,
      left: -spacing.md,
      right: -spacing.md,
      bottom: -spacing.md,
      overflow: "hidden",
      backgroundColor: "#000",
      alignItems: "center",
      justifyContent: "center",
    },
    heroImg: { width: "100%", height: "100%" },
    // Ad page — full-bleed image with a small "ADVERTISING" pill top-left.
    // Uses `resizeMode="contain"` (see TilePage) so the advertiser's whole
    // image is always visible, matching the 16:10 upload spec, and centres
    // on a black backdrop when the aspect ratio doesn't perfectly match
    // the tile. Prevents important content (logos, headlines, callouts)
    // from being cropped off the edges on phones.
    pageAd: {
      position: "absolute",
      top: -spacing.md,
      left: -spacing.md,
      right: -spacing.md,
      bottom: -spacing.md,
      overflow: "hidden",
      backgroundColor: "#000",
      alignItems: "center",
      justifyContent: "center",
    },
    adBadge: {
      position: "absolute",
      top: spacing.md + 4,
      left: spacing.md + 4,
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: "rgba(0,0,0,0.55)",
      zIndex: 2,
    },
    adBadgeText: { color: "#fff", fontSize: 9, fontWeight: "800", letterSpacing: 0.6 },
    adImg: { width: "100%", height: "100%" },
    // Lifestyle-image front (Trade with Confidence tile).
    pageFrontImageWrap: {
      position: "absolute",
      top: -spacing.md,
      left: -spacing.md,
      right: -spacing.md,
      bottom: -spacing.md,
      overflow: "hidden",
    },
    frontBgImage: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, width: "100%", height: "100%" },
    pageFrontOverlay: {
      position: "absolute",
      top: spacing.md + spacing.sm,
      left: spacing.md + spacing.sm,
      right: "45%",
      bottom: spacing.lg + 8,
      justifyContent: "flex-end",
      gap: spacing.xs,
    },
    iconChipOnImage: {
      width: 36, height: 36, borderRadius: 18,
      backgroundColor: "#FFFFFF",
      alignItems: "center", justifyContent: "center",
      marginBottom: spacing.xs,
    },
    frontTitleOnImage: {
      fontFamily: fonts.heading,
      color: "#FFFFFF",
      fontSize: 22,
      lineHeight: 26,
      textShadowColor: "rgba(0,0,0,0.55)",
      textShadowRadius: 6,
    },
    frontSubOnImage: {
      fontFamily: fonts.body,
      color: "rgba(255,255,255,0.88)",
      fontSize: 13,
      lineHeight: 18,
      textShadowColor: "rgba(0,0,0,0.55)",
      textShadowRadius: 4,
    },
    // Pagination dots at the bottom-centre of every tile.
    dots: {
      position: "absolute",
      bottom: 10, left: 0, right: 0,
      flexDirection: "row",
      gap: 5,
      justifyContent: "center",
    },
    dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.borderLight },
    dotActive: { backgroundColor: colors.text, width: 14 },
    hintRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: spacing.sm, opacity: 0.85 },
    hintText: { fontFamily: fonts.body, color: colors.textSecondary, fontSize: 12 },
    // 2-column row on wide: Verified Dealer Network (heroes) + Advertising.
    // Both tiles share the same total width as every other section on
    // the page and the SAME vertical height so the row reads as
    // balanced. On mobile the two tiles fall through the flip-tile
    // grid above (stacked full-width) so this row is wide-only.
    heroAdRow: {
      flexDirection: "row" as const,
      gap: spacing.md,
      alignItems: "stretch" as const,
      width: "100%" as const,
    },
    // Heroes column — a hair wider than the ads column because the
    // baked-in 2:1 cinematic images carry marketing copy on the left
    // AND a UI preview mock on the right. A 50/50 split cropped the
    // mock; 58/42 gives the mock enough headroom to render legibly.
    heroAdLeftCol: {
      flex: 0.58,
      minHeight: 360,
    },
    heroAdRightCol: {
      flex: 0.42,
      minHeight: 360,
      gap: spacing.xs,
    },
    // Applied to both FlipTile outer Pressables in the row so they
    // stretch to fill their column height (matching each other) rather
    // than using the default fixed TILE_HEIGHT.
    heroAdTileOuter: {
      height: 360,
      width: "100%" as const,
      flex: 1,
    },
    // Bottom Advertising banner (LEGACY — kept for the section-eyebrow
    // heading typography used in the heroAdRow right column). No
    // longer rendered as a standalone bottom banner now that the ads
    // tile sits beside the trade heroes on wide.
    bottomAdsWrap: {
      marginTop: spacing.xl,
      gap: spacing.sm,
    },
    bottomAdsHead: {
      gap: 2,
      marginBottom: spacing.xs,
    },
    bottomAdsTitle: {
      color: colors.text,
      fontSize: isWide ? 20 : 17,
      fontWeight: "800" as const,
      letterSpacing: -0.3,
    },
    bottomAdsTile: {
      width: "100%" as const,
      height: isWide ? 260 : TILE_HEIGHT,
    },
  });
};
