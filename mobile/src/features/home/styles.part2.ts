import { StyleSheet, Platform } from "react-native";
import { spacing, radius, fonts } from "@/src/theme";
import { type Palette } from "@/src/theme/ThemeContext";
import { TILE_HEIGHT_MOBILE, TILE_HEIGHT_WIDE } from "@/src/features/home/content";

export const makeStylesPart2 = (colors: Palette, isWide: boolean, windowWidth: number = 0) => {
  const TILE_HEIGHT = isWide ? TILE_HEIGHT_WIDE : TILE_HEIGHT_MOBILE;
  const heroMobileHeight = windowWidth
    ? Math.round((windowWidth - spacing.md * 2) / 2)
    : 180;
  return StyleSheet.create({
    dealStatValue: {
      fontSize: isWide ? 32 : 26,
      fontWeight: "800",
      fontFamily: fonts.number,
      fontVariant: ["tabular-nums"],
      letterSpacing: -0.6,
      lineHeight: isWide ? 36 : 30,
    },
    dealStatLabel: {
      color: colors.text,
      fontSize: 11,
      fontWeight: "800",
      letterSpacing: 0.8,
    },
    dealStatHint: {
      color: colors.textSecondary,
      fontSize: 11,
      marginTop: 1,
    },
    // Section head above tiles (web only) --------------------------------
    sectionHead: {
      marginTop: spacing.sm,
    },
    sectionEyebrow: {
      color: colors.textSecondary,
      fontSize: 11,
      letterSpacing: 2.2,
      fontWeight: "700",
      marginBottom: 4,
    },
    sectionTitle: {
      fontFamily: fonts.heading,
      color: colors.text,
      fontSize: isWide ? 24 : 20,
      letterSpacing: -0.3,
    },
    // Tile grid ----------------------------------------------------------
    // Compact iOS-style app-icon grid for the quick-nav tiles. Sizing
    // follows a strict n-columns × 100% width per row using CSS Grid on
    // web / flex-basis on native. The gap keeps the tiles from touching
    // even at very narrow widths.
    //
    // On wide screens (web) the row spans the SAME full width as every
    // other section on the page (welcome header, hero logo panel,
    // live-covers banner, etc.) so the layout reads as a coherent
    // centred column. Tiles keep their app-icon size (~120 px squares)
    // and use `justifyContent: "space-between"` to spread evenly across
    // the whole row rather than clumping at the left.
    appIconGrid: {
      flexDirection: "row" as const,
      flexWrap: "wrap" as const,
      gap: spacing.md,
      marginBottom: spacing.lg,
      ...(isWide
        ? {
            width: "100%" as const,
            justifyContent: "space-between" as const,
          }
        : null),
    },
    // Phones: 3 tiles per row so each icon is ~30% width (~110px on a
    // 390px viewport), giving them enough presence to read as app icons.
    appIconCell: {
      flexBasis: "30%" as any,
      flexGrow: 0,
      flexShrink: 1,
      maxWidth: "32%" as any,
    },
    // Wide screens: fixed tile width around ~120 px so each squircle
    // reads at a proper app-icon size (not the tiny 80 px we had while
    // constraining to the logo width). With `justifyContent:
    // space-between` on the grid the tiles spread evenly across the
    // full page-column width, matching the rest of the layout.
    appIconCellWide: {
      width: 120,
      flexBasis: 120 as any,
      flexGrow: 0,
      flexShrink: 0,
    },
    // TransUnion Values Guide tile (native + narrow web). Full-width
    // charcoal card between the hero and the app-icon grid, matches
    // the Phase 1 charcoal + 1px border aesthetic used elsewhere.
    tuGuideTile: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: spacing.md,
      backgroundColor: "#191A1C",
      borderWidth: 1,
      borderColor: "#303236",
      borderRadius: 16,
      paddingHorizontal: spacing.md,
      paddingVertical: isWide ? spacing.md : spacing.sm,
      marginBottom: spacing.lg,
    },
    tuGuideCopyBlock: {
      flex: 1,
      minWidth: 0,
    },
    tuGuideTitle: {
      color: "#F5F5F5",
      fontSize: 16,
      fontWeight: "700",
      letterSpacing: 0.2,
    },
    tuGuideSubtitle: {
      color: "#8A8D93",
      fontSize: 12,
      marginTop: 2,
      lineHeight: 16,
    },
    cardsWrap: {
      flexDirection: isWide ? "row" : "column",
      flexWrap: "wrap",
      gap: spacing.md,
    },
    tileCol: isWide
      ? {
          // 3-up on wide screens (each ~1/3 minus gap). `flexGrow: 0`
          // stops the last tile in a row from stretching to fill the
          // whole remaining width — important now that the hero tile
          // occupies its own full-width row and the Advertising tile
          // otherwise ended up spread across ~1200px, dwarfing its
          // partner logo.
          flexBasis: `${(100 - 2 * 2) / 3}%`,
          flexGrow: 0,
          maxWidth: `${(100 - 2 * 2) / 3}%`,
          minWidth: 280,
        }
      : {
          // On phones the wrap is column-oriented — full-width per tile.
          width: "100%",
        },
    // Hero tile override — always full-row-width with a strict 2:1
    // aspect ratio so the cinematic hero images (which have important
    // marketing copy on the left AND a UI-preview mock on the right)
    // render at their intended proportions. On wide screens this
    // pushes any sibling tiles below to a new row; on mobile it
    // behaves like the default full-width column.
    tileColHero: {
      flexBasis: "100%",
      width: "100%",
      minWidth: "100%",
      flexGrow: 0,
    },
    tileOuter: {
      height: TILE_HEIGHT,
      borderRadius: radius.lg,
      backgroundColor: colors.paper,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: "hidden",
      ...Platform.select({
        ios: { shadowColor: "#000", shadowOpacity: 0.14, shadowRadius: 10, shadowOffset: { width: 0, height: 4 } },
        android: { elevation: 3 },
      }),
    },
    // Hero flip-tile — swap the compact fixed height for an explicit
    // large one that matches the 2:1 aspect ratio of the hero images
    // at typical viewport widths. On wide (≤1200px inner column, 3-col
    // grid × 3 = ~1168px wide when spanning full row) we render at
    // ~560px tall — comfortably matches the 2:1 image without
    // dominating the screen. On phones the tile shrinks proportionally
    // to keep the whole image visible above the fold.
    //
    // `aspectRatio: 2` alone doesn't fully control layout on
    // react-native-web when the parent has row constraints, so we
    // provide a min/max height as a safety net.
    tileOuterHero: {
      height: isWide ? 480 : heroMobileHeight,
      backgroundColor: "#000",
      borderColor: "transparent",
    },
    tileFace: {
      position: "absolute",
      top: 0, left: 0, right: 0, bottom: 0,
      backfaceVisibility: "hidden",
      padding: spacing.md,
    },
    // Applied to the "next" face on top of tileFace. Guarantees the back
    // face is invisible on first paint on web (before reanimated has a
    // chance to set the animated opacity), so full-bleed content on the
    // back face doesn't bleed through the current front page.
    tileFaceHiddenInitial: { opacity: 0 },
  });
};
