import { StyleSheet, Platform } from "react-native";
import { type Palette } from "@/src/theme/ThemeContext";
import { makeStylesPart1 } from "./styles.part1";
import { makeStylesPart2 } from "./styles.part2";
import { makeStylesPart3 } from "./styles.part3";

export const makeStyles = (colors: Palette, isWide: boolean, windowWidth: number = 0) => ({
  ...makeStylesPart1(colors, isWide, windowWidth),
  ...makeStylesPart2(colors, isWide, windowWidth),
  ...makeStylesPart3(colors, isWide, windowWidth),
});

// =====================================================================
// Web-only StyleSheet for the dealer Home redesign (Feb 2027).
//
// Rendered ONLY from the `isWebDealerWide` early-return branch inside
// HomeScreen above (Platform.OS === "web" && width >= 1024 && !isAdmin).
// Native iOS / Android code paths never reach these styles.
//
// Colors are pinned to the native dark-theme palette from
// `src/theme/ThemeContext.tsx` so there is zero chromatic drift from
// the rest of the app (Dave called out a "blue tinge" on the earlier
// pass — all #0A0B10 / #11141C / #1F2937 placeholders were replaced
// with #000000 / #0A0A0A / #222222 from the ThemeContext dark palette).
// Accent colors (teal #2BD4BD, blue #3B82F6, pink #EC4899, orange
// #F97316, blue #0EA5E9, green #22C55E) are the same hex values the
// native BASE_TILES palette already uses — kept as-is.
// =====================================================================
export const webHomeStyles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: "#151515", // theme.bg — Feb 2026 charcoal refresh
  },
  scroll: {
    paddingBottom: 48,
  },
  // ---- Top nav bar --------------------------------------------------
  nav: {
    width: "100%",
    height: 72,
    backgroundColor: "#151515", // theme.paper — Feb 2026 charcoal refresh
    borderBottomWidth: 1,
    borderBottomColor: "#3E3E3E", // theme.border
    justifyContent: "center",
    paddingHorizontal: 40,
  },
  navInner: {
    width: "100%",
    maxWidth: 1600,
    marginHorizontal: "auto",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 24,
  },
  navLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    minWidth: 0,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  brandTrade: {
    color: "#FFFFFF",
    fontSize: 18,
    fontWeight: "800",
    letterSpacing: 1,
  },
  brandBadge: {
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  brandBadgeText: {
    color: "#000000",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  portalLabel: {
    color: "#B9B9B9", // theme.textSecondary — charcoal refresh
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.5,
    textTransform: "uppercase",
  },
  // Nav items spread evenly across the right half of the strip.
  navRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    justifyContent: "flex-end",
  },
  // Each nav item mirrors a native Tabs.Screen slot — icon above
  // label, white when active, textSecondary when inactive.
  navTab: {
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 10,
    minWidth: 72,
  },
  navTabHover: {
    backgroundColor: "#111111",
  },
  navTabLabel: {
    fontSize: 11,
    fontWeight: "600",
    marginTop: 2,
  },
  // ---- Page container ----------------------------------------------
  pageMax: {
    width: "100%",
    maxWidth: 1600,
    marginHorizontal: "auto",
    paddingHorizontal: 40,
    paddingTop: 32,
    gap: 32,
  },
  // ---- Welcome row --------------------------------------------------
  welcomeRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 24,
  },
  welcomeTitle: {
    color: "#FFFFFF",
    fontSize: 32,
    fontWeight: "800",
    letterSpacing: -0.5,
  },
  welcomeSubtitle: {
    color: "#B9B9B9", // theme.textSecondary — charcoal refresh
    fontSize: 15,
    fontWeight: "500",
    marginTop: 4,
  },
  // ---- Shared card --------------------------------------------------
  card: {
    backgroundColor: "#202020",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#3E3E3E",
    padding: 28,
  },
  cardHover: {
    borderColor: "#5A5A5A",
    backgroundColor: "#262626",
  },
  // ---- Hero row -----------------------------------------------------
  heroRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 20,
  },
  heroCard: {
    flexGrow: 1,
    flexBasis: 440,
    gap: 16,
    // Content is centred inside the module so the buttons dominate
    // the visual hierarchy. The parent `heroRow` keeps the module in
    // the left column of the hero at desktop widths; no reflow.
    alignItems: "stretch",
    justifyContent: "center",
  },
  heroHeading: {
    color: "#F5F5F5",
    fontSize: 22,
    fontWeight: "600",
    lineHeight: 28,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  heroBody: {
    color: "#B5B8BE",
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
  },
  // Vertical stack: Get Cover on top, Give Cover below, 14 px gap,
  // both full-width inside the card. Replaces the previous `heroCtaRow`
  // which laid them out horizontally.
  heroCtaStack: {
    flexDirection: "column",
    gap: 14,
    marginTop: 8,
  },
  // Shared frame — big, tappable, label visually centred. The leading
  // icon and label flow in-line (so the Give Cover badge can sit
  // between the label and the trailing arrow and the label+badge group
  // still reads as centred). The trailing arrow is absolutely
  // positioned at the right so it never shifts the centre as the
  // badge appears / disappears / changes digit count.
  ctaBtn: {
    position: "relative",
    width: "100%",
    height: 76,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    overflow: "visible",
    paddingHorizontal: 56,
  },
  ctaBtnPrimary: {
    backgroundColor: "#ABFB0A", // the dark palette's `cta` (brand lime, Dec 2026); this page is always dark
  },
  ctaBtnSecondary: {
    backgroundColor: "#E5E5E5",
  },
  ctaBtnLabelDark: {
    color: "#111111",
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: 1.2,
    textTransform: "uppercase",
    textAlign: "center",
  },
  ctaBtnLeadIcon: {
    position: "absolute",
    left: 20,
    top: "50%",
    marginTop: -12,
  },
  ctaBtnTrailIcon: {
    position: "absolute",
    right: 20,
    top: "50%",
    marginTop: -12,
  },
  ctaBtnHover: {
    opacity: 0.92,
  },
  ctaBtnPressed: {
    opacity: 0.82,
  },
  // Legacy aliases kept for callers elsewhere in the file (currently
  // none). Preserved verbatim so a future developer isn't surprised by
  // their disappearance.
  heroCtaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 8,
  },
  ctaBtnTextDark: {
    color: "#151515",
    fontSize: 14,
    fontWeight: "700",
  },
  ctaBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  // Live Give-Cover count. Rendered inline between the label and the
  // trailing arrow via the button's centred flex-row, so the
  // "LABEL  [N]" group reads as one centred unit. The badge is an
  // emerald pill (positive signal — these are covers available to
  // the dealer, not a warning). `pointerEvents: none` guarantees the
  // whole button area forwards clicks to the underlying Pressable.
  ctaBadge: {
    backgroundColor: "#10B981",
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 4,
    minWidth: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaBadgeText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
    letterSpacing: 0.2,
    lineHeight: 16,
  },
  // ---- Shortcut tiles ----------------------------------------------
  tilesRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 16,
  },
  // ---- TransUnion Values Guide tile (web desktop) ------------------
  // Full-width charcoal card below the hero, above the shortcut grid.
  // Matches the Phase 1 TU card aesthetic (same wordmark treatment,
  // 1px border, 16 px radius). Hover state lightens the border so
  // the tile reads as tappable without over-animating.
  tuGuideTile: {
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
    paddingHorizontal: 24,
    paddingVertical: 20,
    marginBottom: 16,
  },
  tuGuideTileHover: {
    borderColor: "#4A4D53",
  },
  tuGuideWordmark: {
    width: 110,
    height: 36,
    flexShrink: 0,
    // Web: repaint black-on-transparent wordmark white directly on
    // the charcoal tile — same filter trick as TuValuesCard.
    ...(Platform.OS === "web"
      ? ({ filter: "brightness(0) invert(1)" } as any)
      : { tintColor: "#F5F5F5" as any }),
  },
  tuGuideCopyBlock: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  tuGuideTitle: {
    color: "#F5F5F5",
    fontSize: 19,
    fontWeight: "700",
    letterSpacing: 0.1,
  },
  tuGuideSubtitle: {
    color: "#8A8D93",
    fontSize: 13,
    lineHeight: 18,
  },
  tileCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    padding: 20,
    flexGrow: 1,
    flexBasis: 240,
  },
  tileIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    backgroundColor: "#2A2A2A",
    borderColor: "#3E3E3E",
    flexShrink: 0,
  },
  tileLabel: {
    color: "#F6F6F4",
    fontSize: 15,
    fontWeight: "700",
  },
  tileBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 999,
    paddingHorizontal: 7,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    flexShrink: 0,
  },
  tileBadgeText: {
    color: "#151515",
    fontSize: 11,
    fontWeight: "800",
  },
  // ---- Footer -------------------------------------------------------
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 20,
    marginTop: 16,
    borderTopWidth: 1,
    borderTopColor: "#3E3E3E",
  },
  footerLeft: {
    color: "#B9B9B9",
    fontSize: 13,
    fontWeight: "500",
  },
  footerLinkWrap: {
    flexDirection: "row",
    alignItems: "center",
  },
  footerRight: {
    color: "#F6F6F4",
    fontSize: 13,
    fontWeight: "600",
  },
});
